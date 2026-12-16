-- Landing page (melhoraco.vercel.app): grava o clique no WhatsApp com a origem ANTES de abrir o WhatsApp.
-- O código MZ-XXXXXX (só letras, para o robô não confundir com o número da casa) vai na mensagem;
-- quando o pedido fecha, find_attribution acha o código na conversa e liga a venda a este clique.
create or replace function melhoraco.register_site_click(p jsonb) returns text
language plpgsql security definer set search_path = melhoraco, public as $$
declare
  v_ref text := upper(coalesce(p->>'ref_code', ''));
begin
  if v_ref !~ '^MZ-[A-Z]{6}$' then raise exception 'código inválido'; end if;
  if octet_length(p::text) > 8000 then raise exception 'dados grandes demais'; end if;
  insert into melhoraco.whatsapp_clicks (
    ref_code, whatsapp_number, utm_source, utm_medium, utm_campaign, utm_term, utm_content,
    gclid, gbraid, wbraid, fbclid, referrer, page_path, landing_url, visitor_id, first_seen_at, first_touch, event_id)
  values (
    v_ref, '5585992753337',
    left(p->>'utm_source', 200), left(p->>'utm_medium', 200), left(p->>'utm_campaign', 300), left(p->>'utm_term', 300), left(p->>'utm_content', 300),
    left(p->>'gclid', 300), left(p->>'gbraid', 300), left(p->>'wbraid', 300), left(p->>'fbclid', 300),
    left(p->>'referrer', 500), left(p->>'page_path', 300), left(p->>'landing_url', 1000), left(p->>'visitor_id', 64),
    case when p->>'first_seen_at' ~ '^\d{4}-\d{2}-\d{2}T' then (p->>'first_seen_at')::timestamptz end,
    case when jsonb_typeof(p->'first_touch') = 'object' then p->'first_touch' end,
    left(p->>'event_id', 100))
  on conflict (ref_code) where ref_code is not null do nothing;
  return v_ref;
end $$;
revoke all on function melhoraco.register_site_click(jsonb) from public;
grant execute on function melhoraco.register_site_click(jsonb) to anon, authenticated;
