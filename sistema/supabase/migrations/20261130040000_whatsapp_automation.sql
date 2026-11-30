-- Automação do WhatsApp: resposta automática a leads novos, orçamento automático,
-- follow-up para quem sumiu e lista diária de ações.
-- Tudo começa DESLIGADO; o Thiago liga na tela depois de aprovar os textos.

create table if not exists melhoraco.whatsapp_automation (
  id integer primary key default 1 check (id = 1),
  auto_reply_enabled boolean not null default false,
  auto_quote_enabled boolean not null default false,
  followup_enabled boolean not null default false,
  auto_reply_text text not null default
'Oi{nome}! 👋 Aqui é da *Melhoraço*: números residenciais em *aço inox*, feitos sob medida aqui em Fortaleza.

📏 Tamanhos:
• 15 cm — R$ 59 (promoção)
• 20 cm — R$ 120
• 30 cm — R$ 180

Pra eu montar seu orçamento, me manda:
1️⃣ O número da sua casa
2️⃣ O tamanho que você prefere
3️⃣ Seu bairro

Já te respondo! 😊',
  followup1_text text not null default
'Oi{nome}, tudo bem? Passando pra saber se ficou alguma dúvida sobre os números de inox. Me manda o número da sua casa que eu já te passo o valor certinho. 😉',
  followup2_text text not null default
'Oi{nome}! Última mensagem pra não te incomodar 🙂 A promoção do 15 cm por R$ 59 continua essa semana. Se quiser garantir, é só responder aqui. Se não for o momento, sem problema!',
  followup1_hours integer not null default 24 check (followup1_hours between 1 and 168),
  followup2_hours integer not null default 48 check (followup2_hours between 1 and 336),
  lead_keywords text not null default 'interesse, informação, informações, informacao, preço, preco, valor, quanto, número, numero, inox, placa, orçamento, orcamento, anúncio, anuncio, promoção, promocao, 15 cm, 15cm, 20cm, 30cm',
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into melhoraco.whatsapp_automation (id) values (1) on conflict (id) do nothing;

create table if not exists melhoraco.whatsapp_leads (
  contact_phone text primary key,
  contact_name text,
  first_text text,
  from_ad boolean not null default false,
  ad_info jsonb,
  created_at timestamptz not null default now(),
  auto_reply_at timestamptz,
  client_id uuid references melhoraco.clients(id) on delete set null,
  quote_id uuid references melhoraco.quotes(id) on delete set null,
  followup1_at timestamptz,
  followup2_at timestamptz,
  stopped_at timestamptz,
  stop_reason text
);
create index if not exists whatsapp_leads_open_idx on melhoraco.whatsapp_leads (created_at) where stopped_at is null;

alter table melhoraco.whatsapp_automation enable row level security;
alter table melhoraco.whatsapp_leads enable row level security;

drop policy if exists "automation read" on melhoraco.whatsapp_automation;
create policy "automation read" on melhoraco.whatsapp_automation for select to authenticated
  using (melhoraco.is_admin() or melhoraco.is_order_editor());
drop policy if exists "automation admin update" on melhoraco.whatsapp_automation;
create policy "automation admin update" on melhoraco.whatsapp_automation for update to authenticated
  using (melhoraco.is_admin()) with check (melhoraco.is_admin());

drop policy if exists "leads read" on melhoraco.whatsapp_leads;
create policy "leads read" on melhoraco.whatsapp_leads for select to authenticated
  using (melhoraco.is_admin() or melhoraco.is_order_editor());
drop policy if exists "leads update" on melhoraco.whatsapp_leads;
create policy "leads update" on melhoraco.whatsapp_leads for update to authenticated
  using (melhoraco.is_admin() or melhoraco.is_order_editor())
  with check (melhoraco.is_admin() or melhoraco.is_order_editor());

grant select, update on melhoraco.whatsapp_automation to authenticated;
grant select, update on melhoraco.whatsapp_leads to authenticated;

-- Lista diária: quem espera resposta, leads que esfriaram e pedidos aprovados sem pagamento.
create or replace function melhoraco.whatsapp_action_list()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'melhoraco', 'public'
as $$
declare
  v jsonb;
begin
  if not (melhoraco.is_admin() or melhoraco.is_order_editor()) then
    raise exception 'sem permissão';
  end if;

  with last_msg as (
    select distinct on (contact_phone) contact_phone, direction, body, sent_at
    from melhoraco.whatsapp_messages
    where sent_at is not null and contact_phone is not null and contact_phone not like 'lid:%'
    order by contact_phone, sent_at desc
  ),
  names as (
    select distinct on (contact_phone) contact_phone, contact_name
    from melhoraco.whatsapp_messages
    where direction = 'in' and contact_name is not null
    order by contact_phone, sent_at desc
  ),
  awaiting as (
    select l.contact_phone as phone, n.contact_name as name, l.body, l.sent_at
    from last_msg l left join names n using (contact_phone)
    where l.direction = 'in' and l.sent_at > now() - interval '7 days'
    order by l.sent_at
    limit 50
  ),
  cold as (
    select l.contact_phone as phone, coalesce(wl.contact_name, n.contact_name) as name, l.body, l.sent_at,
           wl.followup1_at, wl.followup2_at, wl.quote_id
    from melhoraco.whatsapp_leads wl
    join last_msg l on l.contact_phone = wl.contact_phone
    left join names n on n.contact_phone = wl.contact_phone
    left join melhoraco.quotes q on q.id = wl.quote_id
    where wl.stopped_at is null
      and l.direction = 'out'
      and l.sent_at < now() - interval '24 hours'
      and l.sent_at > now() - interval '14 days'
      and coalesce(q.status, 'pendente') = 'pendente'
    order by l.sent_at
    limit 50
  ),
  unpaid as (
    select q.id as quote_id, c.name, c.phone, q.approved_at, q.created_at,
           coalesce(q.remaining_balance,
             (select sum(coalesce(qi.quantity, 1) * coalesce(qi.unit_price, 0)) from melhoraco.quote_items qi where qi.quote_id = q.id)
             + case when coalesce(q.installation_required, false) then coalesce(q.installation_value, q.installation_fee, 0) else 0 end
             + case when coalesce(q.delivery_required, false) then coalesce(q.delivery_value, q.delivery_fee, 0) else 0 end
             - coalesce(q.discount_amount, 0)) as amount
    from melhoraco.quotes q
    join melhoraco.clients c on c.id = q.client_id
    where q.status = 'aprovado'
      and coalesce(q.payment_status, 'pending') <> 'paid'
      and not exists (select 1 from melhoraco.quote_payments p where p.quote_id = q.id)
      and q.created_at > now() - interval '90 days'
    order by coalesce(q.approved_at, q.created_at)
    limit 50
  )
  select jsonb_build_object(
    'awaiting', coalesce((select jsonb_agg(to_jsonb(a)) from awaiting a), '[]'::jsonb),
    'cold', coalesce((select jsonb_agg(to_jsonb(c)) from cold c), '[]'::jsonb),
    'unpaid', coalesce((select jsonb_agg(to_jsonb(u)) from unpaid u), '[]'::jsonb)
  ) into v;
  return v;
end;
$$;

revoke all on function melhoraco.whatsapp_action_list() from public, anon;
grant execute on function melhoraco.whatsapp_action_list() to authenticated;
