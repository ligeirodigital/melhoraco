-- Aviso "Pagamento confirmado" sai na hora: quando o pagamento entra na fila, o banco chama o envio
-- (melhoraco-whatsapp-send com status_id). Se o WhatsApp estiver fora do ar ou o envio falhar, o item
-- volta para a fila e a rotina de 10 em 10 minutos tenta de novo, como antes.
create or replace function melhoraco.tg_status_queue_send_now()
returns trigger language plpgsql security definer set search_path = melhoraco, public, extensions as $$
begin
  if new.event = 'paid' and new.status = 'fila' then
    perform net.http_post(
      url := 'https://nlvacnewiqpdzvzdatsu.supabase.co/functions/v1/melhoraco-whatsapp-send',
      headers := jsonb_build_object('Content-Type', 'application/json',
        'x-cron-secret', (select value from melhoraco.app_secrets where key = 'automation_cron_secret')),
      body := jsonb_build_object('status_id', new.id),
      timeout_milliseconds := 30000);
  end if;
  return null;
end $$;

drop trigger if exists status_queue_send_now on melhoraco.whatsapp_status_queue;
create trigger status_queue_send_now after insert on melhoraco.whatsapp_status_queue
  for each row execute function melhoraco.tg_status_queue_send_now();
