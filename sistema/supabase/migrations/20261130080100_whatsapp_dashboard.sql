-- Painel de resultados do robô do WhatsApp (aba Resultados): funil dos leads, mensagens automáticas
-- e recuperação, nos últimos N dias (dias de Fortaleza).
create or replace function melhoraco.whatsapp_dashboard(p_days integer default 14)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'melhoraco', 'public'
as $$
declare
  v_since timestamptz := ((now() at time zone 'America/Fortaleza')::date - (greatest(p_days, 1) - 1)) at time zone 'America/Fortaleza';
  v jsonb;
begin
  if not (melhoraco.is_admin() or melhoraco.is_order_editor()) then
    raise exception 'sem permissão';
  end if;

  with q_total as (
    select q.id, q.client_id, q.status, q.approved_at, q.created_at,
      coalesce((select sum(coalesce(qi.quantity, 1) * coalesce(qi.unit_price, 0)) from melhoraco.quote_items qi where qi.quote_id = q.id), 0)
      + case when coalesce(q.installation_required, false) then coalesce(q.installation_value, q.installation_fee, 0) else 0 end
      + case when coalesce(q.delivery_required, false) and not coalesce(q.free_shipping, false) then coalesce(q.delivery_value, q.delivery_fee, 0) else 0 end
      - case when coalesce(q.discount_type, 'fixed') = 'fixed' then coalesce(q.discount_amount, 0) else 0 end as total
    from melhoraco.quotes q
  ),
  leads as (
    select l.*,
      (l.created_at at time zone 'America/Fortaleza')::date as day,
      exists (select 1 from melhoraco.whatsapp_messages m where m.contact_phone = l.contact_phone and m.direction = 'in'
              and m.sent_at > coalesce(l.auto_reply_at, l.created_at) + interval '5 seconds') as replied,
      (cardinality(l.houses) > 0 or exists (select 1 from melhoraco.whatsapp_messages m where m.contact_phone = l.contact_phone
              and m.direction = 'out' and translate(lower(coalesce(m.body, '')), 'çã', 'ca') like '%seu orcamento melhoraco%')) as priced,
      (select coalesce(sum(t.total), 0) from q_total t where t.client_id = l.client_id and t.status = 'aprovado'
              and coalesce(t.approved_at, t.created_at) >= l.created_at) as won_value,
      exists (select 1 from q_total t where t.client_id = l.client_id and t.status = 'aprovado'
              and coalesce(t.approved_at, t.created_at) >= l.created_at) as won
    from melhoraco.whatsapp_leads l
    where l.created_at >= v_since
  ),
  days as (
    select d::date as day from generate_series((v_since at time zone 'America/Fortaleza')::date, (now() at time zone 'America/Fortaleza')::date, interval '1 day') d
  ),
  auto_msgs as (
    select case
             when raw->>'automation' in ('opening_media', 'auto_reply') then 'abertura'
             when raw->>'automation' = 'auto_price' then 'orcamento'
             when raw->>'automation' ~ '^(abertura|orcamento)[123]$' then 'followup'
             when raw->>'automation' like 'faq_%' or raw->>'automation' = 'audio_reply' then 'duvidas'
             when raw->>'automation' like 'closing_%' then 'fechamento'
             when raw->>'automation' = 'outreach' then 'recuperacao'
             else 'outros' end as kind,
           count(*) as n
    from melhoraco.whatsapp_messages
    where direction = 'out' and raw->>'automation' is not null and sent_at >= v_since
    group by 1
  ),
  rec as (
    select o.*,
      exists (select 1 from melhoraco.whatsapp_messages m where m.contact_phone = o.contact_phone and m.direction = 'in' and m.sent_at > o.sent_at) as replied,
      t.status = 'aprovado' and coalesce(t.approved_at, t.created_at) >= coalesce(o.sent_at, o.created_at) as won,
      t.total as quote_total
    from melhoraco.whatsapp_outreach o join q_total t on t.id = o.quote_id
  )
  select jsonb_build_object(
    'since', (v_since at time zone 'America/Fortaleza')::date,
    'funnel', jsonb_build_object(
      'leads', (select count(*) from leads),
      'from_ad', (select count(*) from leads where from_ad),
      'opening', (select count(*) from leads where auto_reply_at is not null),
      'replied', (select count(*) from leads where replied),
      'priced', (select count(*) from leads where priced),
      'closing', (select count(*) from leads where closing_sent_at is not null),
      'won', (select count(*) from leads where won),
      'revenue', (select coalesce(sum(won_value), 0) from leads)
    ),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object(
        'day', d.day,
        'leads', (select count(*) from leads l where l.day = d.day),
        'priced', (select count(*) from leads l where l.day = d.day and l.priced),
        'won', (select count(*) from leads l where l.day = d.day and l.won),
        'revenue', (select coalesce(sum(l.won_value), 0) from leads l where l.day = d.day)
      ) order by d.day), '[]'::jsonb) from days d),
    'messages', (select coalesce(jsonb_object_agg(kind, n), '{}'::jsonb) from auto_msgs),
    'recovery', jsonb_build_object(
      'queued', (select count(*) from rec where status = 'fila'),
      'sent', (select count(*) from rec where status = 'enviada'),
      'replied', (select count(*) from rec where status = 'enviada' and replied),
      'won', (select count(*) from rec where status = 'enviada' and won),
      'revenue', (select coalesce(sum(quote_total), 0) from rec where status = 'enviada' and won),
      'skipped', (select count(*) from rec where status in ('pulada', 'falhou'))
    )
  ) into v;
  return v;
end;
$$;

revoke all on function melhoraco.whatsapp_dashboard(integer) from public, anon;
grant execute on function melhoraco.whatsapp_dashboard(integer) to authenticated;
