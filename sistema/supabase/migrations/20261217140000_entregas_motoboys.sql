-- Aplicada em produção em 2026-12-17 (entregas_motoboys). Fica no repositório para o histórico bater com o banco:
-- cria melhoraco.couriers, delivery_method/courier_id em cash_flow_transactions e pending_deliveries.
-- A versão de order_profit daqui já foi substituída por migrations posteriores (20261217181000 e 20261221150000).

-- 1) Motoboys (marcados na conversa do WhatsApp).
create table if not exists melhoraco.couriers (
  id uuid primary key default gen_random_uuid(),
  phone text not null unique check (phone ~ '^\d{10,15}$'),
  name text not null check (length(trim(name)) > 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid()
);
comment on table melhoraco.couriers is
  'Motoboys da Melhoraço: marcados na conversa do WhatsApp; escolhidos na despesa de logística e para receber as entregas com rota.';
alter table melhoraco.couriers enable row level security;
drop policy if exists "couriers equipe" on melhoraco.couriers;
create policy "couriers equipe" on melhoraco.couriers for all to authenticated
  using (melhoraco.is_admin() or melhoraco.is_order_editor())
  with check (melhoraco.is_admin() or melhoraco.is_order_editor());
grant select, insert, update on melhoraco.couriers to authenticated;
grant all on melhoraco.couriers to service_role;

-- 2) Despesa de logística: forma de entrega e motoboy (o pedido já vai em quote_id).
alter table melhoraco.cash_flow_transactions
  add column if not exists delivery_method text,
  add column if not exists courier_id uuid references melhoraco.couriers(id) on delete restrict;
alter table melhoraco.cash_flow_transactions drop constraint if exists cash_flow_delivery_method_check;
alter table melhoraco.cash_flow_transactions add constraint cash_flow_delivery_method_check
  check (delivery_method is null or delivery_method in ('motoboy', 'uber_flash', '99_entrega', 'correios'));
alter table melhoraco.cash_flow_transactions drop constraint if exists cash_flow_courier_check;
alter table melhoraco.cash_flow_transactions add constraint cash_flow_courier_check
  check ((coalesce(delivery_method, '') = 'motoboy') = (courier_id is not null));
comment on column melhoraco.cash_flow_transactions.delivery_method is
  'Despesa de logística: motoboy, uber_flash, 99_entrega ou correios. Com motoboy, courier_id diz qual.';
create index if not exists cash_flow_quote_logistics_idx on melhoraco.cash_flow_transactions (quote_id)
  where quote_id is not null and type = 'expense';

-- 3) Lucro real: coluna "Entrega" = despesas de logística lançadas no pedido, descontadas do lucro.
create or replace function melhoraco.order_profit(p_month date default null::date)
 returns jsonb language plpgsql stable security definer set search_path to 'melhoraco', 'public'
as $function$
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
      -- Entrega: despesas de logística lançadas neste pedido (motoboy, Uber Flash, 99, Correios).
      (select coalesce(sum(t.amount), 0) from melhoraco.cash_flow_transactions t
        where t.quote_id = q.id and t.type = 'expense'
          and (t.delivery_method is not null or t.category ilike 'log_stica%')) as delivery,
      -- Cartão: pelo tipo de pagamento ("cartao_pedido:3x"), parcelas gravadas ou pagamento lançado como cartão.
      case
        when coalesce(q.payment_method_type, '') ilike 'cartao%' or q.payment_installments is not null
          or exists (select 1 from melhoraco.quote_payments p where p.quote_id = q.id and p.method ilike 'cart%')
          or exists (select 1 from melhoraco.payment_transactions t where t.quote_id = q.id and t.status = 'paid'
                       and coalesce(t.capture_method, '') ilike '%credit%')
        then greatest(1, coalesce(q.payment_installments, nullif(substring(coalesce(q.payment_method_type, '') from ':(\d+)x')::int, 0), 1))
        else 0
      end as installments
    from melhoraco.quotes q
    left join melhoraco.clients c on c.id = q.client_id
    where q.status = 'aprovado'
      and (coalesce(q.payment_date, q.final_payment_paid_at, q.approved_at, q.created_at) at time zone 'America/Fortaleza')::date >= v_month
      and (coalesce(q.payment_date, q.final_payment_paid_at, q.approved_at, q.created_at) at time zone 'America/Fortaleza')::date < v_next
  ), counted as (
    select *, count(*) over () as n,
      round(revenue * case installments when 0 then 0 when 1 then s.card_fee_1x when 2 then s.card_fee_2x else s.card_fee_3x end / 100, 2) as fee
    from sales
  )
  select count(*)::int,
    coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'client', client, 'origin', lead_origin, 'sold_on', sold_on,
      'revenue', revenue, 'material', round(material, 2), 'fee', fee, 'delivery', round(delivery, 2),
      'payment', case when installments = 0 then 'Pix/dinheiro' else 'Cartão ' || installments || 'x' end,
      'ads', round(v_ads / n, 2),
      'profit', round(revenue - material - fee - delivery - v_ads / n, 2)
    ) order by sold_on desc), '[]'::jsonb)
  into v_count, v_orders from counted;

  return jsonb_build_object(
    'month', v_month, 'ad_spend', v_ads, 'sales', v_count,
    'revenue', (select coalesce(sum((o->>'revenue')::numeric), 0) from jsonb_array_elements(v_orders) o),
    'material', (select coalesce(sum((o->>'material')::numeric), 0) from jsonb_array_elements(v_orders) o),
    'fees', (select coalesce(sum((o->>'fee')::numeric), 0) from jsonb_array_elements(v_orders) o),
    'delivery', (select coalesce(sum((o->>'delivery')::numeric), 0) from jsonb_array_elements(v_orders) o),
    'profit', (select coalesce(sum((o->>'revenue')::numeric - (o->>'material')::numeric - (o->>'fee')::numeric
                                   - (o->>'delivery')::numeric), 0) from jsonb_array_elements(v_orders) o) - v_ads,
    'settings', jsonb_build_object('card_fee_1x', s.card_fee_1x, 'card_fee_2x', s.card_fee_2x, 'card_fee_3x', s.card_fee_3x),
    'orders', v_orders);
end;
$function$;

-- 4) Entregas em aberto para mandar ao motoboy: pedidos aprovados com entrega, endereço e sem entrega confirmada.
create or replace function melhoraco.pending_deliveries()
returns table (quote_id uuid, client_name text, address text, balance numeric, approved_on date)
language sql stable security invoker set search_path = melhoraco, public as $$
  select q.id, c.name, q.delivery_address,
         greatest(round(melhoraco.quote_total(q.id) - melhoraco.quote_received(q.id), 2), 0),
         (coalesce(q.approved_at, q.created_at) at time zone 'America/Fortaleza')::date
  from melhoraco.quotes q
  left join melhoraco.clients c on c.id = q.client_id
  where q.status = 'aprovado'
    and coalesce(q.delivery_type, 'entrega') = 'entrega'
    and q.delivery_confirmed_at is null
    and nullif(trim(q.delivery_address), '') is not null
    and coalesce(q.approved_at, q.created_at) > now() - interval '90 days'
  order by coalesce(q.approved_at, q.created_at) desc
  limit 50;
$$;
revoke all on function melhoraco.pending_deliveries() from public, anon;
grant execute on function melhoraco.pending_deliveries() to authenticated;
