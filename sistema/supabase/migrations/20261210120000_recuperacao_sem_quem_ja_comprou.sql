-- Recuperação automática: não manda para quem disse que já comprou em outro lugar.
create or replace function melhoraco.whatsapp_outreach_refill()
returns int
language plpgsql
security definer
set search_path = melhoraco, public
as $$
declare v int;
begin
  insert into melhoraco.whatsapp_outreach (kind, quote_id, contact_phone, contact_name, total, priority)
  select 'recuperacao', x.id, x.phone, x.name, nullif(x.total, 0), 0
  from (
    select q.id, c.name, melhoraco.quote_total(q.id) as total,
      -- Lead do WhatsApp: o número como o WhatsApp usa; senão o do cadastro com 55.
      coalesce(
        (select l.contact_phone from melhoraco.whatsapp_leads l where l.quote_id = q.id and l.contact_phone not like 'lid:%' limit 1),
        case when length(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g')) in (10, 11)
               then '55' || regexp_replace(c.phone, '[^0-9]', '', 'g')
             else regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g') end
      ) as phone
    from melhoraco.quotes q join melhoraco.clients c on c.id = q.client_id
    where q.status = 'pendente'
      and q.created_at < now() - interval '5 days' and q.created_at > now() - interval '30 days'
      and q.payment_status is distinct from 'paid'
      and not exists (select 1 from melhoraco.whatsapp_leads l
                      where l.quote_id = q.id and l.stop_reason = 'cliente pediu para parar')
      -- Quem disse que já comprou (em outro lugar) não recebe recuperação.
      and not exists (select 1 from melhoraco.whatsapp_messages m
                      where right(m.contact_phone, 8) = right(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g'), 8)
                        and m.direction = 'in' and m.sent_at > q.created_at
                        and translate(lower(coalesce(m.body, '')), 'áàâãéêíóôõúç', 'aaaaeeiooouc') ~ '(ja comprei|comprei em outr|ja fiz|ja mandei fazer|ja instalei)')
  ) x
  where x.phone ~ '^55[0-9]{10,11}$'
  on conflict (quote_id, kind) do nothing;
  get diagnostics v = row_count;
  return v;
end $$;


revoke all on function melhoraco.whatsapp_outreach_refill() from public, anon, authenticated;
