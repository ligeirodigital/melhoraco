-- Item 2: reenvio automático. Mensagem do robô que o WhatsApp não confirmou (conexão travada) é reenviada
-- uma vez quando a conexão volta, se nada aconteceu na conversa depois dela.
-- Item 3: painel de saúde (system_health) para o administrador.
create table if not exists melhoraco.whatsapp_resends (
  id bigserial primary key,
  message_id uuid not null references melhoraco.whatsapp_messages(id) on delete cascade,
  contact_phone text not null,
  request_id bigint,
  created_at timestamptz not null default now(),
  done_at timestamptz,
  ok boolean,
  error text
);
create index if not exists whatsapp_resends_pending on melhoraco.whatsapp_resends (created_at) where done_at is null;
alter table melhoraco.whatsapp_resends enable row level security;
drop policy if exists "admin lê reenvios" on melhoraco.whatsapp_resends;
create policy "admin lê reenvios" on melhoraco.whatsapp_resends for select to authenticated using (melhoraco.is_admin());

create or replace function melhoraco.whatsapp_resend_unconfirmed()
returns jsonb
language plpgsql
security definer
set search_path to 'melhoraco', 'public', 'extensions'
as $$
declare
  v_base text; v_key text; v_inst text;
  v_local timestamp := now() at time zone 'America/Fortaleza';
  v_rx timestamptz;
  m record;
  r record;
  v_req bigint;
  v_sent int := 0;
  v_done int := 0;
begin
  select value into v_base from melhoraco.app_secrets where key = 'evolution_url';
  select value into v_key from melhoraco.app_secrets where key = 'evolution_api_key';
  select value into v_inst from melhoraco.app_secrets where key = 'evolution_instance';
  if v_base is null or v_key is null or v_inst is null then return jsonb_build_object('skipped', 'sem evolution'); end if;
  v_base := rtrim(v_base, '/');

  -- 1) Respostas dos reenvios anteriores: grava a mensagem nova (com o id do WhatsApp) e fecha o reenvio.
  for r in
    select s.id, s.message_id, s.contact_phone, h.status_code, h.content, h.error_msg
    from melhoraco.whatsapp_resends s join net._http_response h on h.id = s.request_id
    where s.done_at is null
  loop
    if r.status_code between 200 and 299 then
      insert into melhoraco.whatsapp_messages (wa_message_id, direction, contact_phone, message_type, body, status, status_updated_at, sent_at, raw)
      select r.content::jsonb->'key'->>'id', 'out', o.contact_phone, o.message_type, o.body, 'sent', now(), now(),
             (o.raw - 'response') || jsonb_build_object('response', r.content::jsonb, 'resend_of', o.id)
      from melhoraco.whatsapp_messages o where o.id = r.message_id
      on conflict (wa_message_id) do nothing;
      update melhoraco.whatsapp_resends set done_at = now(), ok = true where id = r.id;
    else
      update melhoraco.whatsapp_resends set done_at = now(), ok = false,
        error = coalesce(r.error_msg, left(r.content, 300), 'erro ' || r.status_code) where id = r.id;
    end if;
    v_done := v_done + 1;
  end loop;
  update melhoraco.whatsapp_resends set done_at = now(), ok = false, error = 'sem resposta'
  where done_at is null and created_at < now() - interval '15 minutes';

  -- 2) Só reenvia com a conexão recebendo de novo e no horário de envio (seg–sáb 8h–20h).
  if (select status from melhoraco.whatsapp_watchdog where id = 1) is distinct from 'ok'
     or extract(isodow from v_local) = 7 or extract(hour from v_local) not between 8 and 19 then
    return jsonb_build_object('resent', 0, 'responses', v_done, 'skipped', 'conexão ou horário');
  end if;
  select max(created_at) into v_rx from melhoraco.whatsapp_webhook_events
  where created_at > now() - interval '1 day' and payload->>'event' in ('messages.upsert', 'messages.update');

  for m in
    select o.* from melhoraco.whatsapp_messages o
    where o.direction = 'out' and o.raw->>'provider' = 'evolution' and o.raw->>'automation' is not null
      and o.raw->>'resend_of' is null and o.raw->>'resent_at' is null
      and o.sent_at between now() - interval '3 hours' and now() - interval '10 minutes'
      and o.status = 'sent' and o.status_updated_at < o.sent_at + interval '3 seconds'
      and v_rx > o.sent_at   -- a conexão já voltou a receber depois desse envio
      and not exists (select 1 from melhoraco.whatsapp_messages n where n.contact_phone = o.contact_phone and n.sent_at > o.sent_at)
      and not exists (select 1 from melhoraco.whatsapp_leads l where l.contact_phone = o.contact_phone and l.stopped_at is not null)
    order by o.sent_at
    limit 5
  loop
    update melhoraco.whatsapp_messages set raw = raw || jsonb_build_object('resent_at', now()) where id = m.id;
    if m.message_type in ('image', 'video') and m.raw ? 'media' then
      v_req := net.http_post(
        url := v_base || '/message/sendMedia/' || v_inst,
        headers := jsonb_build_object('apikey', v_key, 'Content-Type', 'application/json'),
        body := jsonb_build_object('number', m.contact_phone, 'mediatype', m.message_type, 'media', m.raw->>'media',
                  'caption', case when m.body like '[%]' then '' else coalesce(m.body, '') end, 'delay', 1500),
        timeout_milliseconds := 30000);
    else
      v_req := net.http_post(
        url := v_base || '/message/sendText/' || v_inst,
        headers := jsonb_build_object('apikey', v_key, 'Content-Type', 'application/json'),
        body := jsonb_build_object('number', m.contact_phone, 'text', m.body, 'delay', 2500),
        timeout_milliseconds := 30000);
    end if;
    insert into melhoraco.whatsapp_resends (message_id, contact_phone, request_id) values (m.id, m.contact_phone, v_req);
    v_sent := v_sent + 1;
  end loop;
  return jsonb_build_object('resent', v_sent, 'responses', v_done);
end;
$$;
revoke all on function melhoraco.whatsapp_resend_unconfirmed() from public, anon, authenticated;

select cron.unschedule('melhoraco-whatsapp-resend') where exists (select 1 from cron.job where jobname = 'melhoraco-whatsapp-resend');
select cron.schedule('melhoraco-whatsapp-resend', '*/5 * * * *', $$select melhoraco.whatsapp_resend_unconfirmed()$$);

-- Painel de saúde: uma linha por verificação, com status ok | atencao | erro.
create or replace function melhoraco.system_health()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'melhoraco', 'public', 'cron'
as $$
declare
  w melhoraco.whatsapp_watchdog;
  v jsonb := '[]'::jsonb;
  n int; n2 int; n3 int;
  v_jobs text;
begin
  if not melhoraco.is_admin() then raise exception 'sem permissão'; end if;

  select * into w from melhoraco.whatsapp_watchdog where id = 1;
  v := v || jsonb_build_object('key', 'whatsapp', 'label', 'WhatsApp recebendo mensagens',
    'status', case coalesce(w.status, 'ok') when 'ok' then 'ok' when 'suspeito' then 'atencao' else 'erro' end,
    'detail', case coalesce(w.status, 'ok') when 'ok' then 'Último evento do WhatsApp ' || coalesce(to_char(w.last_rx_at at time zone 'America/Fortaleza', 'DD/MM HH24:MI'), '—')
      else coalesce(w.reason, 'travado') || ' desde ' || to_char(w.since at time zone 'America/Fortaleza', 'DD/MM HH24:MI') end,
    'action', case when coalesce(w.status, 'ok') <> 'ok' then 'conexao' end);

  select count(*) into n from melhoraco.whatsapp_messages
  where direction = 'out' and raw->>'automation' is not null and raw->>'provider' = 'evolution'
    and sent_at between now() - interval '24 hours' and now() - interval '10 minutes'
    and status = 'sent' and status_updated_at < sent_at + interval '3 seconds' and raw->>'resent_at' is null;
  select count(*) filter (where ok), count(*) filter (where ok is false) into n2, n3 from melhoraco.whatsapp_resends where created_at > now() - interval '24 hours';
  v := v || jsonb_build_object('key', 'entrega', 'label', 'Mensagens do robô entregues',
    'status', case when n = 0 then 'ok' when n <= 3 then 'atencao' else 'erro' end,
    'detail', case when n = 0 then 'Todas confirmadas nas últimas 24h' else n || ' sem confirmação de entrega nas últimas 24h' end
      || case when n2 > 0 then ' · ' || n2 || ' reenviada(s)' else '' end);

  select count(*) into n from melhoraco.whatsapp_messages
  where direction = 'in' and message_type = 'audio' and body = '[áudio]' and sent_at > now() - interval '24 hours';
  v := v || jsonb_build_object('key', 'audio', 'label', 'Áudios transcritos',
    'status', case when n = 0 then 'ok' when n <= 2 then 'atencao' else 'erro' end,
    'detail', case when n = 0 then 'Todos os áudios das últimas 24h viraram texto' else n || ' áudio(s) sem transcrição nas últimas 24h' end);

  select count(*) into n from melhoraco.payment_events where event = 'checkout_failed' and created_at > now() - interval '24 hours';
  v := v || jsonb_build_object('key', 'links', 'label', 'Links de pagamento',
    'status', case when n = 0 then 'ok' else 'erro' end,
    'detail', case when n = 0 then 'Nenhuma falha ao gerar link nas últimas 24h' else n || ' falha(s) ao gerar link nas últimas 24h' end);

  select count(*) into n from melhoraco.whatsapp_outreach where status = 'falhou' and coalesce(sent_at, created_at) > now() - interval '24 hours';
  select count(*) into n2 from melhoraco.whatsapp_status_queue where status = 'falhou' and created_at > now() - interval '24 hours';
  v := v || jsonb_build_object('key', 'automacoes', 'label', 'Cobranças, recuperação e avisos do pedido',
    'status', case when n + n2 = 0 then 'ok' else 'atencao' end,
    'detail', case when n + n2 = 0 then 'Nenhum envio com falha nas últimas 24h' else (n + n2) || ' envio(s) com falha nas últimas 24h' end);

  select count(*) into n from melhoraco.meta_events where status not in ('enviado', 'ignorado') and created_at < now() - interval '30 minutes';
  v := v || jsonb_build_object('key', 'meta', 'label', 'Conversões para o Meta (CAPI)',
    'status', case when n = 0 then 'ok' else 'atencao' end,
    'detail', case when n = 0 then 'Tudo enviado' else n || ' evento(s) parados na fila' end);

  select string_agg(j.jobname, ', ') into v_jobs from cron.job j
  where j.jobname in ('melhoraco-whatsapp-automation', 'melhoraco-whatsapp-watchdog', 'melhoraco-meta-events', 'melhoraco-whatsapp-resend')
    and (not j.active or not exists (select 1 from cron.job_run_details d where d.jobid = j.jobid and d.status = 'succeeded'
                                      and d.start_time > now() - interval '30 minutes'));
  select count(*) into n from cron.job_run_details d join cron.job j on j.jobid = d.jobid
  where j.jobname like 'melhoraco%' and d.status = 'failed' and d.start_time > now() - interval '24 hours';
  v := v || jsonb_build_object('key', 'rotinas', 'label', 'Rotinas automáticas',
    'status', case when v_jobs is not null then 'erro' when n > 0 then 'atencao' else 'ok' end,
    'detail', case when v_jobs is not null then 'Paradas: ' || v_jobs when n > 0 then n || ' execução(ões) com erro nas últimas 24h'
      else 'Robô, vigia, reenvio e conversões rodando' end);

  return jsonb_build_object('checked_at', now(), 'checks', v);
end;
$$;
revoke all on function melhoraco.system_health() from public, anon;
grant execute on function melhoraco.system_health() to authenticated;
