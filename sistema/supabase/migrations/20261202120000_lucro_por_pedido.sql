-- Lucro real por pedido: venda − material − taxa do cartão − parte do anúncio do mês.
-- Gasto com anúncio por mês (preenchido pelo Claude a partir do Meta Ads ou à mão na tela) e taxas do cartão
-- (InfinitePay, editáveis). Só administradores leem e mudam.
create table if not exists melhoraco.ad_spend (
  month date not null,
  channel text not null default 'meta',
  amount numeric(12,2) not null default 0,
  updated_at timestamptz not null default now(),
  primary key (month, channel)
);
alter table melhoraco.ad_spend enable row level security;
drop policy if exists "admin gerencia gasto com anúncio" on melhoraco.ad_spend;
create policy "admin gerencia gasto com anúncio" on melhoraco.ad_spend for all to authenticated
  using (melhoraco.is_admin()) with check (melhoraco.is_admin());

create table if not exists melhoraco.profit_settings (
  id int primary key default 1 check (id = 1),
  card_fee_1x numeric(5,2) not null default 4.20,   -- InfinitePay link, crédito à vista (confira no app)
  card_fee_2x numeric(5,2) not null default 6.09,
  card_fee_3x numeric(5,2) not null default 6.09,
  updated_at timestamptz not null default now()
);
insert into melhoraco.profit_settings (id) values (1) on conflict do nothing;
alter table melhoraco.profit_settings enable row level security;
drop policy if exists "admin gerencia taxas" on melhoraco.profit_settings;
create policy "admin gerencia taxas" on melhoraco.profit_settings for all to authenticated
  using (melhoraco.is_admin()) with check (melhoraco.is_admin());

insert into melhoraco.ad_spend (month, channel, amount) values
  ('2026-10-01', 'meta', 892.08), ('2026-11-01', 'meta', 1304.24), ('2026-12-01', 'meta', 47.89)
on conflict (month, channel) do update set amount = excluded.amount, updated_at = now();

-- Pedidos aprovados do mês com o lucro de cada um. Anúncio do mês dividido igualmente entre as vendas.
create or replace function melhoraco.order_profit(p_month date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'melhoraco', 'public'
as $$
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
      'revenue', revenue, 'material', round(material, 2), 'fee', fee,
      'payment', case when installments = 0 then 'Pix/dinheiro' else 'Cartão ' || installments || 'x' end,
      'ads', round(v_ads / n, 2),
      'profit', round(revenue - material - fee - v_ads / n, 2)
    ) order by sold_on desc), '[]'::jsonb)
  into v_count, v_orders from counted;

  return jsonb_build_object(
    'month', v_month, 'ad_spend', v_ads, 'sales', v_count,
    'revenue', (select coalesce(sum((o->>'revenue')::numeric), 0) from jsonb_array_elements(v_orders) o),
    'material', (select coalesce(sum((o->>'material')::numeric), 0) from jsonb_array_elements(v_orders) o),
    'fees', (select coalesce(sum((o->>'fee')::numeric), 0) from jsonb_array_elements(v_orders) o),
    'profit', (select coalesce(sum((o->>'revenue')::numeric - (o->>'material')::numeric - (o->>'fee')::numeric), 0) from jsonb_array_elements(v_orders) o) - v_ads,
    'settings', jsonb_build_object('card_fee_1x', s.card_fee_1x, 'card_fee_2x', s.card_fee_2x, 'card_fee_3x', s.card_fee_3x),
    'orders', v_orders);
end;
$$;
revoke all on function melhoraco.order_profit(date) from public, anon;
grant execute on function melhoraco.order_profit(date) to authenticated;
