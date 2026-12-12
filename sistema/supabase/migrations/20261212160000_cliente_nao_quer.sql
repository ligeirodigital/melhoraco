-- "Cliente não vai querer": move o pedido para Perdido no CRM, para o robô e devolve a mensagem de
-- despedida (com o convite para digitar QUERO). Quem responder QUERO depois volta ao começo do atendimento.

alter table melhoraco.whatsapp_automation add column if not exists lost_text text not null default
  E'Tudo bem{nome}, obrigado pelo retorno! 😊\nSe precisar de números para a sua casa, é só digitar *QUERO* que eu te atendo do início.';

create or replace function melhoraco.mark_quote_lost(p_quote uuid, p_phone text)
returns text language plpgsql security definer set search_path = melhoraco, public as $$
declare
  v_client uuid;
  v_name text;
  v_first text;
  v_phone text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_text text;
begin
  if not (melhoraco.is_admin() or melhoraco.is_order_editor()) then raise exception 'sem permissão'; end if;
  select q.client_id, c.name into v_client, v_name
    from melhoraco.quotes q left join melhoraco.clients c on c.id = q.client_id where q.id = p_quote;
  if not found then raise exception 'pedido não encontrado'; end if;

  -- Status "recusado" leva o card para "Perdido" (gatilho tg_quote_crm).
  update melhoraco.quotes set status = 'recusado',
    lost_reason = coalesce(nullif(lost_reason, ''), 'Cliente disse que não vai querer'), updated_at = now()
  where id = p_quote and coalesce(payment_status, '') <> 'paid';
  perform melhoraco.move_quote_stage(p_quote, 'Perdido', true);

  -- Robô para de mandar follow-up; "QUERO" depois recomeça o atendimento.
  if length(v_phone) >= 12 then
    insert into melhoraco.whatsapp_leads (contact_phone, contact_name, first_text, client_id, quote_id, auto_reply_at, stopped_at, stop_reason)
    values (v_phone, v_name, '[marcado como perdido]', v_client, p_quote, now(), now(), 'cliente não quer')
    on conflict (contact_phone) do update set stopped_at = now(), stop_reason = 'cliente não quer',
      quote_id = excluded.quote_id, client_id = coalesce(melhoraco.whatsapp_leads.client_id, excluded.client_id);
  end if;

  v_first := split_part(trim(coalesce(v_name, '')), ' ', 1);
  if v_first !~ '^[A-Za-zÀ-ÖØ-öø-ÿ]{2,20}$' then v_first := ''; end if;
  if v_first <> '' then v_first := ' ' || upper(left(v_first, 1)) || lower(substr(v_first, 2)); end if;
  select replace(lost_text, '{nome}', v_first) into v_text from melhoraco.whatsapp_automation where id = 1;
  return coalesce(v_text, 'Tudo bem, obrigado pelo retorno! Se precisar, é só digitar QUERO.');
end $$;
revoke all on function melhoraco.mark_quote_lost(uuid, text) from public, anon;
grant execute on function melhoraco.mark_quote_lost(uuid, text) to authenticated;
