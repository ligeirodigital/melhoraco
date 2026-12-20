-- Renomeada de 20261220110000 para 20261220140000 na resolução de
-- conflito do PR #103: 120000 (trava, #104) e 130000 (a receber, #105)
-- já estavam aplicadas, então esta entra depois delas.
-- Item 1 da maquininha (aprovado por Thiago em 2026-12-20): campo de taxa
-- real e parcelas no registro manual de pagamento.
--
-- quote_payments ganha fee_amount (taxa real da maquininha, R$) e
-- installments. O valor do pagamento (amount) continua sendo o BRUTO: o
-- pedido quita pelo bruto e o "Falta"/a receber baixa pelo bruto. A taxa
-- sai do saldo de caixa pela fórmula do front (cashBalance.ts, com trava
-- contra a despesa manual "Taxa de cartão" duplicada) e do lucro real
-- aqui em order_profit, substituindo a estimativa percentual quando há
-- taxa registrada. Sem taxa registrada, nada muda (estimativa atual).
--
-- Pagamentos existentes ficam intactos (colunas novas nascem nulas).
-- Snapshot antes de aplicar (conferido em 2026-12-20): quote_payments com
-- 56 linhas, sem as colunas fee_amount/installments.
-- Rollback: reaplicar a função de 20261217181000_lucro_real_taxa_entrega.sql
-- e rodar:
--   alter table melhoraco.quote_payments
--     drop constraint if exists quote_payments_fee_amount_check,
--     drop constraint if exists quote_payments_installments_check,
--     drop column if exists fee_amount,
--     drop column if exists installments;
-- (o rollback apaga as taxas já registradas; exportar antes se houver.)
-- Aplicar junto ao merge do PR: a tela só manda as colunas novas quando a
-- forma é Maquininha com taxa/parcelas, então pagamento comum não quebra
-- se o código subir antes da migration.

alter table melhoraco.quote_payments
  add column if not exists fee_amount numeric,
  add column if not exists installments int;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'quote_payments_fee_amount_check') then
    alter table melhoraco.quote_payments
      add constraint quote_payments_fee_amount_check
      check (fee_amount is null or (fee_amount >= 0 and fee_amount <= amount));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'quote_payments_installments_check') then
    alter table melhoraco.quote_payments
      add constraint quote_payments_installments_check
      check (installments is null or (installments >= 1 and installments <= 12));
  end if;
end $$;

comment on column melhoraco.quote_payments.fee_amount is
  'Taxa real da maquininha (R$). amount continua bruto; a taxa sai do caixa e do lucro real.';
comment on column melhoraco.quote_payments.installments is
  'Parcelas da venda na maquininha/cartão, quando informado.';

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
      case
        when coalesce(q.payment_method_type, '') ilike 'cartao%' or q.payment_installments is not null
          or exists (select 1 from melhoraco.quote_payments p where p.quote_id = q.id
                       and (p.method ilike 'cart%' or p.method ilike 'maquin%'))
          or exists (select 1 from melhoraco.payment_transactions t where t.quote_id = q.id and t.status = 'paid'
                       and coalesce(t.capture_method, '') ilike '%credit%')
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
      -- Taxa real da maquininha registrada no pagamento substitui a estimativa;
      -- só a parte em cartão sem taxa registrada continua estimada.
      case when fee_count > 0
        then round(real_fee + card_amount_no_fee
               * case installments when 0 then 0 when 1 then s.card_fee_1x when 2 then s.card_fee_2x else s.card_fee_3x end / 100, 2)
        else round(revenue
               * case installments when 0 then 0 when 1 then s.card_fee_1x when 2 then s.card_fee_2x else s.card_fee_3x end / 100, 2)
      end as fee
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
