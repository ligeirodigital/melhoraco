-- Orçamento manual novo: o próprio banco pede o envio para o WhatsApp do cliente assim que os itens são salvos
-- (não depende da tela estar com a versão nova). A função marca manual_quote_sent_at: manda uma vez só.
alter table melhoraco.quotes add column if not exists manual_quote_sent_at timestamptz;

-- Orçamentos manuais antigos não são enviados.
update melhoraco.quotes set manual_quote_sent_at = coalesce(manual_quote_sent_at, created_at)
 where source = 'manual' and created_at < now() - interval '30 minutes';

create or replace function melhoraco.tg_quote_items_send_manual()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'melhoraco', 'public', 'extensions'
as $function$
declare
  r record;
  v_secret text;
begin
  for r in
    select distinct q.id from new_rows n join melhoraco.quotes q on q.id = n.quote_id
     where q.source = 'manual' and q.manual_quote_sent_at is null
       and coalesce(q.status, 'pendente') = 'pendente' and coalesce(q.payment_status, '') <> 'paid'
       and q.created_at > now() - interval '30 minutes'
  loop
    v_secret := coalesce(v_secret, (select value from melhoraco.app_secrets where key = 'automation_cron_secret'));
    perform net.http_post(
      url := 'https://nlvacnewiqpdzvzdatsu.supabase.co/functions/v1/melhoraco-whatsapp-send',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
      body := jsonb_build_object('quote_id', r.id),
      timeout_milliseconds := 30000);
  end loop;
  return null;
end $function$;

drop trigger if exists quote_items_send_manual on melhoraco.quote_items;
create trigger quote_items_send_manual after insert on melhoraco.quote_items
  referencing new table as new_rows
  for each statement execute function melhoraco.tg_quote_items_send_manual();
