-- Mensagem de encerramento do robô ("Vou encerrar seu atendimento por aqui...", abertura3): o card vai
-- para "Perdido". O lead continua ativo esperando o número da casa: quando o robô (ou o atendente)
-- manda o orçamento, o card volta para "Orçamento enviado".
create or replace function melhoraco.tg_whatsapp_quote_message()
 returns trigger language plpgsql security definer set search_path to 'melhoraco', 'public'
as $function$
declare
  v_quote uuid;
  v_ctwa text;
  v_from_ad boolean;
  v_lost boolean;
begin
  if new.direction <> 'out' then return new; end if;

  -- Encerramento da sequência de abertura (cliente não mandou o número): card para Perdido.
  if tg_op = 'INSERT' and new.raw->>'automation' = 'abertura3' then
    select l.quote_id into v_quote from melhoraco.whatsapp_leads l where l.contact_phone = new.contact_phone;
    if v_quote is not null and exists (
      select 1 from melhoraco.quotes q where q.id = v_quote and q.status = 'pendente' and coalesce(q.payment_status, '') <> 'paid'
    ) then
      perform melhoraco.move_quote_stage(v_quote, 'Perdido', true);
    end if;
    return new;
  end if;

  if translate(lower(coalesce(new.body, '')), 'çã', 'ca') not like '%seu orcamento melhoraco%' then
    return new;
  end if;
  select l.quote_id, l.ctwa_clid, l.from_ad into v_quote, v_ctwa, v_from_ad
  from melhoraco.whatsapp_leads l where l.contact_phone = new.contact_phone;
  if v_quote is null then
    select q.id into v_quote from melhoraco.quotes q join melhoraco.clients c on c.id = q.client_id
    where melhoraco.wa_digits(c.phone) = new.contact_phone and q.status = 'pendente'
    order by q.created_at desc limit 1;
  end if;
  -- Card em "Perdido" pelo encerramento e o cliente voltou com o número: o atendimento recomeça.
  select s.name = 'Perdido' and q.status = 'pendente' into v_lost
    from melhoraco.quotes q left join melhoraco.pipeline_stages s on s.id = q.pipeline_stage_id where q.id = v_quote;
  perform melhoraco.move_quote_stage(v_quote, 'Orçamento enviado', coalesce(v_lost, false));
  if v_from_ad then
    perform melhoraco.enqueue_meta_event('QualifiedLead', 'ql:' || new.contact_phone, v_quote, new.contact_phone, v_ctwa, null);
  end if;
  return new;
end;
$function$;

-- Quem já recebeu o encerramento e não respondeu depois: card para Perdido agora.
do $$
declare r record;
begin
  for r in
    select distinct l.quote_id
    from melhoraco.whatsapp_messages m
    join melhoraco.whatsapp_leads l on l.contact_phone = m.contact_phone
    join melhoraco.quotes q on q.id = l.quote_id
    where m.raw->>'automation' = 'abertura3' and m.direction = 'out'
      and q.status = 'pendente' and coalesce(q.payment_status, '') <> 'paid'
      and not exists (select 1 from melhoraco.whatsapp_messages i
                      where i.contact_phone = m.contact_phone and i.direction = 'in' and i.sent_at > m.sent_at)
  loop
    perform melhoraco.move_quote_stage(r.quote_id, 'Perdido', true);
  end loop;
end $$;
