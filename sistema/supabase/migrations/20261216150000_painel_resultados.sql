-- Painel Resultados: funil, vendas, investimento, CAC e margem por canal e por anúncio.
-- Regras (as mesmas que a tela mostra):
--   • Pedido = orçamento aprovado, na data coalesce(approved_at, payment_date, created_at) (horário de Fortaleza).
--   • Pago = payment_status 'paid'. Cancelados/recusados ficam fora das vendas.
--   • Canal do pedido = attr_channel (atribuição automática/manual); sem prova → "Desconhecido". Nada é rateado.
--   • Unidade = cada número de inox (itens da categoria "Números de inox" ou nome começando com "Número").
--   • Custo variável = custo do produto (ou o custo padrão da configuração) + entrega + taxa de pagamento por número;
--     outros itens usam o custo do item/produto.
--   • Investimento = gasto da plataforma × (1 + imposto da plataforma).
--   • CAC = investimento ÷ clientes que compraram pela 1ª vez no período; custo por pedido = investimento ÷ pedidos.

create or replace function melhoraco.mkt_channel_label(p_spend_channel text) returns text
language sql immutable as $$
  select case when p_spend_channel = 'meta' then 'Meta Ads' when p_spend_channel like 'google%' then 'Google Ads' else 'Outro' end;
$$;

create or replace function melhoraco.marketing_results(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = melhoraco, public as $$
declare
  s melhoraco.marketing_settings;
  v jsonb;
  v_days numeric := (p_to - p_from) + 1;
  t0 timestamptz := (p_from::timestamp at time zone 'America/Fortaleza');
  t1 timestamptz := ((p_to + 1)::timestamp at time zone 'America/Fortaleza');
begin
  if not melhoraco.is_admin() then raise exception 'sem permissão'; end if;
  select * into s from melhoraco.marketing_settings where id = 1;

  with
  orders as (
    select q.id, q.client_id, q.payment_status = 'paid' as paid,
           coalesce(q.attr_channel, 'Desconhecido') as channel, q.attr_method, q.attr_ad_id,
           coalesce(q.approved_at, q.payment_date, q.created_at) as at,
           melhoraco.quote_total(q.id) as total,
           (select coalesce(sum(i.quantity), 0) from melhoraco.quote_items i left join melhoraco.products p on p.id = i.product_id
             where i.quote_id = q.id and (p.category = 'Números de inox' or coalesce(p.name, i.product_name) ~* '^n[uú]mero')) as units,
           (select coalesce(sum(i.quantity * case
               when (p.category = 'Números de inox' or coalesce(p.name, i.product_name) ~* '^n[uú]mero')
                 then coalesce(nullif(i.fixed_cost, 0), nullif(p.cost, 0), s.unit_cost) + s.unit_delivery + s.unit_card_fee
               else coalesce(nullif(i.fixed_cost, 0), p.cost, 0) end), 0)
             from melhoraco.quote_items i left join melhoraco.products p on p.id = i.product_id where i.quote_id = q.id) as var_cost,
           not exists (select 1 from melhoraco.quotes o where o.client_id = q.client_id and o.status = 'aprovado'
                        and o.id <> q.id and coalesce(o.approved_at, o.payment_date, o.created_at) < coalesce(q.approved_at, q.payment_date, q.created_at)) as new_buyer
      from melhoraco.quotes q
     where q.status = 'aprovado'
       and coalesce(q.approved_at, q.payment_date, q.created_at) >= t0 and coalesce(q.approved_at, q.payment_date, q.created_at) < t1
  ),
  spend as (
    select melhoraco.mkt_channel_label(d.channel) as channel, d.channel as raw_channel,
           sum(d.spend) as platform, sum(d.spend * (1 + case when d.channel = 'meta' then s.meta_tax_pct else s.google_tax_pct end / 100.0)) as with_tax,
           sum(coalesce(d.conversations, 0)) as conversations, sum(coalesce(d.clicks, 0)) as clicks
      from melhoraco.ad_spend_daily d where d.day between p_from and p_to group by 1, 2
  ),
  leads as (
    select case when l.from_ad then 'Meta Ads' else 'WhatsApp direto' end as channel, count(*) as n
      from melhoraco.whatsapp_leads l where l.created_at >= t0 and l.created_at < t1 group by 1
  ),
  clicks as (
    select melhoraco.channel_from_click(k.utm_source, k.utm_medium, k.gclid, k.gbraid, k.wbraid, k.fbclid) as channel,
           count(*) as n,
           count(*) filter (where k.ref_code is not null and exists (
             select 1 from melhoraco.whatsapp_messages m where m.direction = 'in' and m.sent_at >= k.created_at
               and m.body ilike '%' || k.ref_code || '%')) as conversas
      from melhoraco.whatsapp_clicks k where k.created_at >= t0 and k.created_at < t1 group by 1
  ),
  quotes_new as (
    select coalesce(q.attr_channel, q.lead_origin, 'Desconhecido') as channel, count(*) as n
      from melhoraco.quotes q where q.created_at >= t0 and q.created_at < t1 group by 1
  ),
  channels as (
    select channel from orders union select channel from spend union select channel from leads
    union select channel from clicks union select channel from quotes_new
  ),
  by_channel as (
    select c.channel,
      coalesce((select sum(platform) from spend x where x.channel = c.channel), 0) as spend_platform,
      coalesce((select sum(with_tax) from spend x where x.channel = c.channel), 0) as spend,
      coalesce((select sum(conversations) from spend x where x.channel = c.channel), 0) as platform_conversations,
      coalesce((select n from leads x where x.channel = c.channel), 0) as whatsapp_leads,
      coalesce((select sum(n) from clicks x where x.channel = c.channel), 0) as site_clicks,
      coalesce((select sum(conversas) from clicks x where x.channel = c.channel), 0) as site_conversations,
      coalesce((select n from quotes_new x where x.channel = c.channel), 0) as quotes,
      (select count(*) from orders o where o.channel = c.channel) as orders,
      (select count(*) from orders o where o.channel = c.channel and o.paid) as paid_orders,
      (select count(*) from orders o where o.channel = c.channel and o.new_buyer) as new_buyers,
      (select coalesce(sum(units), 0) from orders o where o.channel = c.channel) as units,
      (select coalesce(sum(total), 0) from orders o where o.channel = c.channel) as revenue,
      (select coalesce(sum(total), 0) from orders o where o.channel = c.channel and o.paid) as revenue_paid,
      (select coalesce(sum(var_cost), 0) from orders o where o.channel = c.channel) as variable_cost,
      (select count(*) from orders o where o.channel = c.channel and o.attr_method in ('manual', 'origem_registrada')) as orders_unproven
    from channels c
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to, 'days', v_days,
    'settings', to_jsonb(s),
    'fixed_costs', round(s.fixed_costs_month * v_days / 30.4, 2),
    'spend_detail', coalesce((select jsonb_agg(jsonb_build_object('channel', raw_channel, 'platform', round(platform, 2), 'with_tax', round(with_tax, 2))) from spend), '[]'),
    'channels', coalesce((select jsonb_agg(to_jsonb(b) order by b.revenue desc, b.spend desc) from by_channel b), '[]'),
    'ads', coalesce((
      select jsonb_agg(a order by (a->>'spend')::numeric desc) from (
        select jsonb_build_object(
          'ad_id', d.ad_id, 'ad_name', max(d.ad_name), 'campaign_name', max(d.campaign_name),
          'spend', round(sum(d.spend * (1 + s.meta_tax_pct / 100.0)), 2),
          'platform_conversations', sum(coalesce(d.conversations, 0)),
          'whatsapp_leads', (select count(*) from melhoraco.whatsapp_leads l where l.ad_info->>'sourceId' = d.ad_id and l.created_at >= t0 and l.created_at < t1),
          'orders', (select count(*) from orders o where o.attr_ad_id = d.ad_id),
          'units', (select coalesce(sum(units), 0) from orders o where o.attr_ad_id = d.ad_id),
          'revenue', (select coalesce(sum(total), 0) from orders o where o.attr_ad_id = d.ad_id)) a
        from melhoraco.ad_spend_daily d where d.channel = 'meta' and d.day between p_from and p_to and d.ad_id <> ''
        group by d.ad_id) x), '[]'),
    'orders', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'client', c.name, 'at', o.at, 'total', o.total, 'units', o.units, 'paid', o.paid,
               'channel', o.channel, 'method', o.attr_method, 'ad_id', o.attr_ad_id, 'new_buyer', o.new_buyer,
               'ad_name', (select max(d.ad_name) from melhoraco.ad_spend_daily d where d.ad_id = o.attr_ad_id)) order by o.at desc)
        from orders o left join melhoraco.clients c on c.id = o.client_id), '[]')
  ) into v;
  return v;
end $$;
revoke all on function melhoraco.marketing_results(date, date) from public;
grant execute on function melhoraco.marketing_results(date, date) to authenticated;

-- Fechamento semanal (domingo a sábado). Devolve as últimas p_weeks semanas, a mais recente primeiro.
create or replace function melhoraco.marketing_weeks(p_weeks int default 8) returns jsonb
language plpgsql stable security definer set search_path = melhoraco, public as $$
declare
  v_today date := (now() at time zone 'America/Fortaleza')::date;
  v_sat date := v_today + ((6 - extract(dow from v_today)::int + 7) % 7);  -- sábado desta semana
  out jsonb := '[]'; r jsonb; i int;
begin
  if not melhoraco.is_admin() then raise exception 'sem permissão'; end if;
  for i in 0 .. least(greatest(p_weeks, 1), 26) - 1 loop
    r := melhoraco.marketing_results(v_sat - 6 - 7 * i, v_sat - 7 * i);
    out := out || jsonb_build_array(jsonb_build_object(
      'from', r->'from', 'to', r->'to', 'fixed_costs', r->'fixed_costs', 'settings', r->'settings', 'channels', r->'channels',
      'open', (v_sat - 7 * i) >= v_today));
  end loop;
  return out;
end $$;
revoke all on function melhoraco.marketing_weeks(int) from public;
grant execute on function melhoraco.marketing_weeks(int) to authenticated;
