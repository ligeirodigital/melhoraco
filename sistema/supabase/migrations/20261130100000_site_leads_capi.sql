-- Leads do site (quiz) também pela API de Conversões, com o mesmo event_id do Pixel
-- para o Meta juntar os dois envios (desduplicação) em vez de contar em dobro.
alter table melhoraco.quiz_leads add column if not exists fbp text, add column if not exists client_user_agent text;

alter table melhoraco.meta_events drop constraint if exists meta_events_event_name_check;
alter table melhoraco.meta_events add constraint meta_events_event_name_check
  check (event_name in ('LeadSubmitted', 'QualifiedLead', 'Purchase', 'Lead'));
alter table melhoraco.meta_events add column if not exists user_data jsonb, add column if not exists event_source_url text;

create or replace function melhoraco.quiz_lead_meta_event() returns trigger
language plpgsql security definer set search_path = melhoraco, public as $$
begin
  if new.event_id is null then return new; end if;
  insert into melhoraco.meta_events (event_name, event_id, event_time, contact_phone, value, user_data, event_source_url)
  values ('Lead', new.event_id, coalesce(new.created_at, now()), melhoraco.wa_digits(new.whatsapp), new.total_value,
    jsonb_strip_nulls(jsonb_build_object(
      'fn', nullif(trim(new.first_name), ''), 'ln', nullif(trim(new.last_name), ''),
      'ct', nullif(regexp_replace(lower(coalesce(new.city, '')), '[^a-zà-ú]', '', 'g'), ''),
      'zp', nullif(regexp_replace(coalesce(new.cep, ''), '[^0-9]', '', 'g'), ''),
      'fbc', case when nullif(new.fbclid, '') is not null
                  then 'fb.1.' || (extract(epoch from coalesce(new.created_at, now())) * 1000)::bigint || '.' || new.fbclid end,
      'fbp', nullif(new.fbp, ''), 'client_user_agent', nullif(new.client_user_agent, ''),
      'external_id', new.id::text)),
    'https://melhoraco.vercel.app' || coalesce(new.page_path, ''))
  on conflict (event_id) do nothing;
  return new;
end $$;
drop trigger if exists quiz_lead_meta_event on melhoraco.quiz_leads;
create trigger quiz_lead_meta_event after insert on melhoraco.quiz_leads
  for each row execute function melhoraco.quiz_lead_meta_event();

-- Compra com o mesmo event_id que o Pixel usa na página de sucesso (purchase-<id>), para desduplicar.
create or replace function melhoraco.tg_quote_crm() returns trigger
language plpgsql security definer set search_path to 'melhoraco', 'public' as $$
declare
  v_phone text;
  v_ctwa text;
  v_value numeric;
begin
  if new.payment_status = 'paid' and old.payment_status is distinct from 'paid' then
    perform melhoraco.move_quote_stage(new.id, 'Pagou, aguardando envio');
    select melhoraco.wa_digits(c.phone) into v_phone from melhoraco.clients c where c.id = new.client_id;
    select l.ctwa_clid into v_ctwa from melhoraco.whatsapp_leads l
      where l.quote_id = new.id or l.client_id = new.client_id or l.contact_phone = v_phone
      order by l.created_at desc limit 1;
    select coalesce(sum(coalesce(qi.quantity, 1) * coalesce(qi.unit_price, 0)), 0)
      + case when coalesce(new.installation_required, false) then coalesce(new.installation_value, new.installation_fee, 0) else 0 end
      + case when coalesce(new.delivery_required, false) and not coalesce(new.free_shipping, false) then coalesce(new.delivery_value, new.delivery_fee, 0) else 0 end
      - case when coalesce(new.discount_type, 'fixed') = 'fixed' then coalesce(new.discount_amount, 0) else 0 end
      into v_value from melhoraco.quote_items qi where qi.quote_id = new.id;
    if v_phone is not null and coalesce(v_value, 0) > 0 then
      perform melhoraco.enqueue_meta_event('Purchase', 'purchase-' || new.id, new.id, v_phone, v_ctwa, v_value);
    end if;
  end if;
  if new.status = 'recusado' and old.status is distinct from 'recusado' then
    perform melhoraco.move_quote_stage(new.id, 'Perdido', true);
  end if;
  if new.stage in ('entregue', 'finalizado') and old.stage is distinct from new.stage then
    perform melhoraco.move_quote_stage(new.id, 'Pós venda');
  end if;
  return new;
end;
$$;
drop trigger if exists quote_crm on melhoraco.quotes;
create trigger quote_crm after update of payment_status, status, stage on melhoraco.quotes
  for each row execute function melhoraco.tg_quote_crm();
