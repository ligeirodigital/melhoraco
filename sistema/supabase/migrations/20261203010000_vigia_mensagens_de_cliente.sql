-- Vigia do WhatsApp: "recebendo" passa a olhar só mensagens reais de cliente.
--
-- Em 02/12 as mensagens novas (messages.upsert) pararam às 14h59, mas as confirmações
-- de entrega (messages.update/edited) continuaram chegando. Como o vigia contava qualquer
-- evento como "recebido", ficou marcando "ok" e ninguém foi avisado.
--
-- Agora a regra do horário comercial usa a última mensagem de cliente (messages.upsert
-- com fromMe = false): mais de 90 min sem nenhuma, de seg a sáb a partir das 9h30, conta
-- como travado. O resto do vigia (desconectado, envio sem confirmação, reinício e aviso)
-- continua igual. Aplicado em produção em 03/12 pelo SQL Editor; a versão anterior ficou
-- em melhoraco.whatsapp_watchdog_check_bkp_20261203().

create or replace function melhoraco.whatsapp_watchdog_check()
returns jsonb
language plpgsql
security definer
set search_path to 'melhoraco', 'public', 'extensions'
as $$
declare
  w melhoraco.whatsapp_watchdog;
  v_rx timestamptz;          -- último evento recebido do WhatsApp (mensagem, confirmação de entrega, grupo...)
  v_sent timestamptz; v_rx_msg timestamptz; -- última mensagem real de cliente        -- último envio pelo sistema entre 4 e 30 min atrás
  v_conn text;               -- último estado da conexão
  v_conn_at timestamptz;
  v_local timestamp := now() at time zone 'America/Fortaleza';
  v_business boolean := extract(isodow from v_local) between 1 and 6 and extract(hour from v_local) between 8 and 19;
  v_reason text;
  v_base text; v_key text; v_inst text;
begin
  select * into w from melhoraco.whatsapp_watchdog where id = 1 for update;
  if (select value from melhoraco.app_secrets where key = 'whatsapp_provider') is distinct from 'evolution' then
    return jsonb_build_object('skipped', 'provider');
  end if;

  select max(created_at) into v_rx from melhoraco.whatsapp_webhook_events
  where created_at > now() - interval '1 day'
    and payload->>'event' in ('messages.upsert', 'messages.update', 'messages.edited', 'messages.delete',
                              'group-participants.update', 'call', 'presence.update', 'contacts.update', 'chats.update');
  select max(created_at) into v_rx_msg from melhoraco.whatsapp_webhook_events
where created_at > now() - interval '1 day' and payload->>'event' = 'messages.upsert'
and coalesce(payload#>>'{data,key,fromMe}', 'false') <> 'true';
select max(sent_at) into v_sent from melhoraco.whatsapp_messages
  where direction = 'out' and raw->>'provider' = 'evolution'
    and sent_at between now() - interval '30 minutes' and now() - interval '4 minutes';
  select payload->'data'->>'state', created_at into v_conn, v_conn_at from melhoraco.whatsapp_webhook_events
  where payload->>'event' = 'connection.update' order by created_at desc limit 1;

  if v_conn is not null and v_conn <> 'open' and v_conn_at < now() - interval '10 minutes' then
    v_reason := 'desconectado';
  elsif v_sent is not null and (v_rx is null or v_rx < v_sent) then
    v_reason := 'mensagens enviadas sem confirmação de entrega';   -- sinal forte de conexão "zumbi"
  elsif v_business and (v_rx_msg is null or v_rx_msg < now() - interval '90 minutes') and v_local::time >= time '09:30' then
    v_reason := 'nenhuma mensagem de cliente há mais de 90 min no horário comercial';
  end if;

  if v_reason is null then
    if w.status = 'travado' then
      perform melhoraco.notify_push('whatsapp_status', jsonb_build_object('down', false));
    end if;
    update melhoraco.whatsapp_watchdog set status = 'ok', reason = null, since = null, alerted_at = null,
      checked_at = now(), last_rx_at = v_rx where id = 1;
    return jsonb_build_object('status', 'ok');
  end if;

  select value into v_base from melhoraco.app_secrets where key = 'evolution_url';
  select value into v_key from melhoraco.app_secrets where key = 'evolution_api_key';
  select value into v_inst from melhoraco.app_secrets where key = 'evolution_instance';

  if v_reason = 'desconectado' and w.status <> 'travado' then
    -- Sem sessão (ou esperando o QR/código): reiniciar não resolve e invalidaria um código em uso. Só avisa.
    update melhoraco.whatsapp_watchdog set status = 'travado', reason = v_reason, since = coalesce(since, now()),
      alerted_at = now(), checked_at = now(), last_rx_at = v_rx where id = 1;
    perform melhoraco.notify_push('whatsapp_status', jsonb_build_object('down', true, 'reason', v_reason));
    return jsonb_build_object('status', 'travado', 'reason', v_reason, 'alerted', true);
  end if;

  if w.status = 'ok' then
    -- 1ª vez: reinicia a conexão (resolve quando a sessão ainda é válida).
    perform net.http_post(
      url := rtrim(v_base, '/') || '/instance/restart/' || v_inst,
      headers := jsonb_build_object('apikey', v_key, 'Content-Type', 'application/json'),
      body := '{}'::jsonb, timeout_milliseconds := 30000);
    update melhoraco.whatsapp_watchdog set status = 'suspeito', reason = v_reason, since = now(),
      last_restart_at = now(), checked_at = now(), last_rx_at = v_rx where id = 1;
    return jsonb_build_object('status', 'suspeito', 'reason', v_reason, 'restarted', true);
  end if;

  if w.status = 'suspeito' and w.last_restart_at < now() - interval '10 minutes' then
    update melhoraco.whatsapp_watchdog set status = 'travado', reason = v_reason, alerted_at = now(),
      checked_at = now(), last_rx_at = v_rx where id = 1;
    perform melhoraco.notify_push('whatsapp_status', jsonb_build_object('down', true, 'reason', v_reason));
    return jsonb_build_object('status', 'travado', 'reason', v_reason, 'alerted', true);
  end if;

  if w.status = 'travado' and v_business and (w.alerted_at is null or w.alerted_at < now() - interval '2 hours') then
    update melhoraco.whatsapp_watchdog set alerted_at = now() where id = 1;
    perform melhoraco.notify_push('whatsapp_status', jsonb_build_object('down', true, 'reason', v_reason));
  end if;
  update melhoraco.whatsapp_watchdog set reason = v_reason, checked_at = now(), last_rx_at = v_rx where id = 1;
  return jsonb_build_object('status', w.status, 'reason', v_reason);
end;
$$;
