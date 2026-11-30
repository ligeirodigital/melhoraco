-- CRM: quadro Kanban sobre as etapas do sistema (pipeline_stages) + "Perdido", cartões que andam
-- sozinhos conforme o atendimento, e fila de eventos para a API de Conversões do Meta
-- (Lead do anúncio, Lead qualificado e Compra com valor).

insert into melhoraco.pipeline_stages (name, color, sort_order)
select 'Perdido', '#64748b', 6
where not exists (select 1 from melhoraco.pipeline_stages where name = 'Perdido');

alter table melhoraco.whatsapp_leads add column if not exists ctwa_clid text;

-- Move o orçamento para a etapa pelo nome, só para a frente (ou sempre, com p_force).
create or replace function melhoraco.move_quote_stage(p_quote_id uuid, p_stage text, p_force boolean default false)
returns void
language plpgsql
security definer
set search_path to 'melhoraco', 'public'
as $$
declare
  v_target uuid;
  v_target_order int;
  v_current_order int;
begin
  if p_quote_id is null then return; end if;
  select id, sort_order into v_target, v_target_order from melhoraco.pipeline_stages where name = p_stage limit 1;
  if v_target is null then return; end if;
  select s.sort_order into v_current_order
  from melhoraco.quotes q left join melhoraco.pipeline_stages s on s.id = q.pipeline_stage_id
  where q.id = p_quote_id;
  if p_force or v_current_order is null or v_current_order < v_target_order then
    update melhoraco.quotes set pipeline_stage_id = v_target where id = p_quote_id and pipeline_stage_id is distinct from v_target;
  end if;
end;
$$;
revoke all on function melhoraco.move_quote_stage(uuid, text, boolean) from public, anon, authenticated;

-- ---------- Fila de eventos do Meta ----------
create table if not exists melhoraco.meta_events (
  id uuid primary key default gen_random_uuid(),
  event_name text not null check (event_name in ('LeadSubmitted', 'QualifiedLead', 'Purchase')),
  event_id text not null unique,
  event_time timestamptz not null default now(),
  quote_id uuid references melhoraco.quotes(id) on delete set null,
  contact_phone text,
  ctwa_clid text,
  value numeric,
  status text not null default 'fila' check (status in ('fila', 'enviado', 'erro', 'ignorado')),
  attempts integer not null default 0,
  action_source text,
  response jsonb,
  error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists meta_events_queue_idx on melhoraco.meta_events (created_at) where status = 'fila';
alter table melhoraco.meta_events enable row level security;
drop policy if exists "meta events read" on melhoraco.meta_events;
create policy "meta events read" on melhoraco.meta_events for select to authenticated using (melhoraco.is_admin());
grant select on melhoraco.meta_events to authenticated;

create or replace function melhoraco.enqueue_meta_event(
  p_name text, p_event_id text, p_quote_id uuid, p_phone text, p_ctwa text, p_value numeric
) returns void
language sql
security definer
set search_path to 'melhoraco', 'public'
as $$
  insert into melhoraco.meta_events (event_name, event_id, quote_id, contact_phone, ctwa_clid, value)
  values (p_name, p_event_id, p_quote_id, p_phone, p_ctwa, p_value)
  on conflict (event_id) do nothing;
$$;
revoke all on function melhoraco.enqueue_meta_event(text, text, uuid, text, text, numeric) from public, anon, authenticated;

/** Telefone só com dígitos e DDI 55, para casar cliente e conversa. */
create or replace function melhoraco.wa_digits(p text) returns text
language sql immutable as $$
  select case when d = '' then null when d like '55%' and length(d) >= 12 then d else '55' || d end
  from (select regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g') d) x;
$$;

-- Lead novo: guarda o ctwa_clid do anúncio e, se veio de anúncio, enfileira LeadSubmitted.
create or replace function melhoraco.tg_whatsapp_lead_events() returns trigger
language plpgsql security definer set search_path to 'melhoraco', 'public' as $$
begin
  if tg_op = 'INSERT' then
    if new.ctwa_clid is null then
      select jsonb_path_query_first(m.raw, '$.**.ctwaClid') #>> '{}' into new.ctwa_clid
      from melhoraco.whatsapp_messages m
      where m.contact_phone = new.contact_phone and m.direction = 'in' and m.raw::text like '%ctwaClid%'
      order by m.sent_at limit 1;
    end if;
    return new;
  end if;
  return new;
end;
$$;
drop trigger if exists whatsapp_lead_events_before on melhoraco.whatsapp_leads;
create trigger whatsapp_lead_events_before before insert on melhoraco.whatsapp_leads
  for each row execute function melhoraco.tg_whatsapp_lead_events();

create or replace function melhoraco.tg_whatsapp_lead_after() returns trigger
language plpgsql security definer set search_path to 'melhoraco', 'public' as $$
begin
  if tg_op = 'INSERT' and new.from_ad then
    perform melhoraco.enqueue_meta_event('LeadSubmitted', 'lead:' || new.contact_phone, new.quote_id, new.contact_phone, new.ctwa_clid, null);
  end if;
  -- Orçamento criado para o lead: cartão entra em "Em contato".
  if new.quote_id is not null and (tg_op = 'INSERT' or old.quote_id is distinct from new.quote_id) then
    perform melhoraco.move_quote_stage(new.quote_id, 'Em contato');
    update melhoraco.meta_events set quote_id = new.quote_id where event_id = 'lead:' || new.contact_phone and quote_id is null;
  end if;
  return new;
end;
$$;
drop trigger if exists whatsapp_lead_events_after on melhoraco.whatsapp_leads;
create trigger whatsapp_lead_events_after after insert or update of quote_id on melhoraco.whatsapp_leads
  for each row execute function melhoraco.tg_whatsapp_lead_after();

-- Mensagem de orçamento enviada (robô ou atendente): cartão vai para "Orçamento enviado" e o lead vira qualificado.
create or replace function melhoraco.tg_whatsapp_quote_message() returns trigger
language plpgsql security definer set search_path to 'melhoraco', 'public' as $$
declare
  v_quote uuid;
  v_ctwa text;
  v_from_ad boolean;
begin
  if new.direction <> 'out' or translate(lower(coalesce(new.body, '')), 'çã', 'ca') not like '%seu orcamento melhoraco%' then
    return new;
  end if;
  select l.quote_id, l.ctwa_clid, l.from_ad into v_quote, v_ctwa, v_from_ad
  from melhoraco.whatsapp_leads l where l.contact_phone = new.contact_phone;
  if v_quote is null then
    -- conversa sem lead do robô: orçamento pendente mais recente do cliente com esse telefone
    select q.id into v_quote from melhoraco.quotes q join melhoraco.clients c on c.id = q.client_id
    where melhoraco.wa_digits(c.phone) = new.contact_phone and q.status = 'pendente'
    order by q.created_at desc limit 1;
  end if;
  perform melhoraco.move_quote_stage(v_quote, 'Orçamento enviado');
  if v_from_ad then
    perform melhoraco.enqueue_meta_event('QualifiedLead', 'ql:' || new.contact_phone, v_quote, new.contact_phone, v_ctwa, null);
  end if;
  return new;
end;
$$;
drop trigger if exists whatsapp_quote_message on melhoraco.whatsapp_messages;
create trigger whatsapp_quote_message after insert or update of body on melhoraco.whatsapp_messages
  for each row execute function melhoraco.tg_whatsapp_quote_message();

-- Pedido pago, recusado ou entregue: move o cartão; pago também enfileira a Compra com valor.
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
      perform melhoraco.enqueue_meta_event('Purchase', 'purchase:' || new.id, new.id, v_phone, v_ctwa, v_value);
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
