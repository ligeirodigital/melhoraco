-- Itens 1-5 dos cards de lucro aprovados por Thiago em 21/12/2026
-- ("Aprovo todos"). Esta migration é só o item 3 (RPC); os itens 1, 2, 4
-- e 5 são código do front no mesmo PR. NÃO aplicar sem aprovação de merge.
--
-- Problema: order_profit estimava a taxa de cartão sobre o TOTAL do pedido
-- sempre que payment_installments estava preenchido, mesmo com pagamento
-- 100% Pix confirmado (dez/2026: R$ 23,22 de taxa fantasma — Pix de
-- R$ 246 e R$ 207 taxados, e cartão de R$ 210 + Pix de R$ 100 taxado
-- sobre R$ 310). Agora a estimativa incide só sobre a parte em cartão:
--   * taxa real registrada (fee_amount) continua prevalecendo;
--   * parte em cartão sem taxa registrada (quote_payments) é estimada;
--   * sem ledger, transação de crédito paga (payment_transactions)
--     define a parte em cartão, limitada ao total do pedido;
--   * pedido antigo sem ledger e sem transação, com forma/parcelas de
--     cartão, mantém a estimativa sobre o total (comportamento anterior);
--   * Pix confirmado não gera taxa, mesmo com parcelas preenchidas.
-- Esperado em dez/2026 (dados de 21/12): taxas R$ 63,50 -> R$ 40,28 e
-- lucro por pedido R$ 54,03 -> R$ 77,25.
-- Rollback: reaplicar a função de
-- 20261220140000_maquininha_taxa_parcelas.sql.

CREATE OR REPLACE FUNCTION melhoraco.order_profit(p_month date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'melhoraco', 'public'
AS $function$
declare
  v_month date := date_trunc('month', coalesce(p_month, (now() at time zone 'America/Fortaleza')::date))::date;
  v_next date := (v_month + interval '1 month')::date;
  s melhoraco.profit_settings;
  v_ads numeric;
  v_orders jsonb;
  v_count int;
begin
  if not melhoraco.is_admin() then raise exception 'sem permissão'; end if;
  select * into s from melhoraco.profit_settings where id = 1;
  select coalesce(sum(amount), 0) into v_ads from melhoraco.ad_spend where month = v_month;

  with sales as (
    select q.id, c.name as client, q.lead_origin,
      (coalesce(q.payment_date, q.final_payment_paid_at, q.approved_at, q.created_at) at time zone 'America/Fortaleza')::date as sold_on,
      melhoraco.quote_total(q.id) as revenue,
      (select coalesce(sum(coalesce(i.quantity, 1) * coalesce(nullif(i.fixed_cost, 0), p.cost, 0)), 0)
         from melhoraco.quote_items i left join melhoraco.products p on p.id = i.product_id where i.quote_id = q.id) as material,
      (select coalesce(sum(t.amount), 0) from melhoraco.cash_flow_transactions t
        where t.quote_id = q.id and t.type = 'expense'
          and (t.delivery_method is not null or t.category ilike 'log_stica%')) as delivery,
      (select coalesce(sum(e.amount), 0) from melhoraco.direct_expenses e
        where e.quote_id = q.id and e.category = 'Logistica') as delivery_cost,
      (select coalesce(sum(p.fee_amount), 0) from melhoraco.quote_payments p
        where p.quote_id = q.id and p.fee_amount is not null) as real_fee,
      (select count(*) from melhoraco.quote_payments p
        where p.quote_id = q.id and p.fee_amount is not null) as fee_count,
      (select coalesce(sum(p.amount), 0) from melhoraco.quote_payments p
        where p.quote_id = q.id and p.fee_amount is null
          and (p.method ilike 'cart%' or p.method ilike 'maquin%')) as card_amount_no_fee,
      (select count(*) from melhoraco.quote_payments p
        where p.quote_id = q.id) as ledger_count,
      (select coalesce(sum(t.amount), 0) from melhoraco.payment_transactions t
        where t.quote_id = q.id and t.status = 'paid'
          and coalesce(t.capture_method, '') ilike '%credit%') as ptx_card_amount,
      -- Parcelas só contam com evidência de cartão: pagamento em cartão no
      -- ledger, transação de crédito paga, ou pedido antigo sem ledger com
      -- forma/parcelas de cartão. payment_installments preenchido num pedido
      -- pago 100% Pix NÃO gera taxa (era a taxa fantasma de dez/2026).
      case
        when exists (select 1 from melhoraco.quote_payments p where p.quote_id = q.id
                       and (p.method ilike 'cart%' or p.method ilike 'maquin%'))
          or exists (select 1 from melhoraco.payment_transactions t where t.quote_id = q.id and t.status = 'paid'
                       and coalesce(t.capture_method, '') ilike '%credit%')
          or (not exists (select 1 from melhoraco.quote_payments p where p.quote_id = q.id)
              and (coalesce(q.payment_method_type, '') ilike 'cartao%' or q.payment_installments is not null))
        then greatest(1, coalesce(
          (select max(p.installments) from melhoraco.quote_payments p where p.quote_id = q.id),
          q.payment_installments,
          nullif(substring(coalesce(q.payment_method_type, '') from ':(\d+)x')::int, 0), 1))
        else 0
      end as installments
    from melhoraco.quotes q
    left join melhoraco.clients c on c.id = q.client_id
    where q.status = 'aprovado'
      and (coalesce(q.payment_date, q.final_payment_paid_at, q.approved_at, q.created_at) at time zone 'America/Fortaleza')::date >= v_month
      and (coalesce(q.payment_date, q.final_payment_paid_at, q.approved_at, q.created_at) at time zone 'America/Fortaleza')::date < v_next
  ), counted as (
    select *, count(*) over () as n,
      -- Taxa real registrada substitui a estimativa na parte dela. A
      -- estimativa incide SÓ sobre a parte em cartão sem taxa registrada:
      -- ledger em cartão, ou transação de crédito paga (limitada ao total),
      -- ou — pedido antigo sem ledger e sem transação — o total, como antes.
      -- Parte em Pix confirmado nunca entra na base.
      round(real_fee
        + (case
             when card_amount_no_fee > 0 then card_amount_no_fee
             when fee_count > 0 then 0
             when ptx_card_amount > 0 then least(ptx_card_amount, revenue)
             when ledger_count = 0 and installments > 0 then revenue
             else 0
           end)
        * case installments when 0 then 0 when 1 then s.card_fee_1x when 2 then s.card_fee_2x else s.card_fee_3x end / 100, 2) as fee
    from sales
  )
  select count(*)::int,
    coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'client', client, 'origin', lead_origin, 'sold_on', sold_on,
      'revenue', revenue, 'material', round(material, 2), 'fee', fee, 'delivery', round(delivery, 2), 'delivery_cost', round(delivery_cost, 2),
      'payment', case when installments = 0 then 'Pix/dinheiro' else 'Cartão ' || installments || 'x' end,
      'ads', round(v_ads / n, 2),
      'profit', round(revenue - material - fee - delivery - delivery_cost - v_ads / n, 2)
    ) order by sold_on desc), '[]'::jsonb)
  into v_count, v_orders from counted;

  return jsonb_build_object(
    'month', v_month, 'ad_spend', v_ads, 'sales', v_count,
    'revenue', (select coalesce(sum((o->>'revenue')::numeric), 0) from jsonb_array_elements(v_orders) o),
    'material', (select coalesce(sum((o->>'material')::numeric), 0) from jsonb_array_elements(v_orders) o),
    'fees', (select coalesce(sum((o->>'fee')::numeric), 0) from jsonb_array_elements(v_orders) o),
    'delivery', (select coalesce(sum((o->>'delivery')::numeric), 0) from jsonb_array_elements(v_orders) o),
    'delivery_cost', (select coalesce(sum((o->>'delivery_cost')::numeric), 0) from jsonb_array_elements(v_orders) o),
    'delivery_unlinked', (select coalesce(sum(amount), 0) from melhoraco.direct_expenses
                            where category = 'Logistica' and quote_id is null
                              and expense_date >= v_month and expense_date < v_next),
    'profit', (select coalesce(sum((o->>'revenue')::numeric - (o->>'material')::numeric - (o->>'fee')::numeric
                                   - (o->>'delivery')::numeric - (o->>'delivery_cost')::numeric), 0) from jsonb_array_elements(v_orders) o) - v_ads,
    'settings', jsonb_build_object('card_fee_1x', s.card_fee_1x, 'card_fee_2x', s.card_fee_2x, 'card_fee_3x', s.card_fee_3x),
    'orders', v_orders);
end;
$function$;

revoke all on function melhoraco.order_profit(date) from public, anon;
grant execute on function melhoraco.order_profit(date) to authenticated;
