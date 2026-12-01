-- Melhorias de vendas 2: pedido do site respondido no WhatsApp, aviso de cliente esperando,
-- reativação de clientes antigos, código de indicação no WhatsApp e fotos dos clientes.

alter table melhoraco.whatsapp_automation
  add column if not exists site_followup_enabled boolean not null default true,
  add column if not exists site_followup_text text not null default
    E'Oi{nome}! Aqui é a Melhoraço 👋 Recebi seu pedido pelo site 🙌\n\n*Seu orçamento Melhoraço*\nNúmero: *{numero}* em inox\nTotal: por *{total}*, em até 3x sem juros\n\nPra garantir, é só pagar por aqui (Pix na hora ou cartão): {link}\n\nFicou alguma dúvida? É só me chamar aqui 😉',
  add column if not exists waiting_alert_enabled boolean not null default true,
  add column if not exists waiting_alert_minutes integer not null default 10,
  add column if not exists reactivation_text text not null default
    E'Oi{nome}! Aqui é a Melhoraço 👋 Faz um tempo que seu número em inox foi instalado, ficou bonito aí? 🙌\n\nSe puder, manda uma foto dele pra gente ver 📸\n\nE se algum vizinho ou amigo quiser também: com o código *{cupom}* ele ganha 10% de desconto na primeira compra 🎁',
  add column if not exists referral_reply_text text not null default
    E'Código *{cupom}* aplicado ✅ 10% de desconto!\n\n*Seu orçamento Melhoraço* fica por *{total}*, em até 3x sem juros.\nQuer fechar? Responde *pix* ou *cartão* 😉',
  add column if not exists photo_thanks_text text not null default
    'Ficou show! 😍 Obrigado por mandar a foto, ajuda muito a gente 🙌';

-- O pós-venda também pede autorização para postar a foto.
update melhoraco.whatsapp_automation
set postsale_text = replace(postsale_text, 'pra gente ver como ficou 📸', 'pra gente ver como ficou 📸 (se deixar, a gente posta 😉)')
where id = 1 and postsale_text not like '%a gente posta%';

-- Pedido do site já chamado no WhatsApp (uma vez só).
alter table melhoraco.quotes add column if not exists site_followup_at timestamptz;

-- Indicação usada numa conversa do WhatsApp.
alter table melhoraco.whatsapp_leads add column if not exists referral_code text;
alter table melhoraco.quotes add column if not exists referral_code text;

-- Reativação de clientes antigos entra na mesma fila da recuperação.
alter table melhoraco.whatsapp_outreach drop constraint if exists whatsapp_outreach_kind_check;
alter table melhoraco.whatsapp_outreach add constraint whatsapp_outreach_kind_check
  check (kind in ('recuperacao', 'cobranca', 'reativacao'));

insert into melhoraco.whatsapp_outreach (kind, quote_id, contact_phone, contact_name, total, status, priority)
select 'reativacao', x.id, x.phone, x.name, null, 'fila', 0
from (
  select distinct on (c.id) q.id, c.name,
    case when length(regexp_replace(c.phone, '[^0-9]', '', 'g')) in (10, 11) then '55' || regexp_replace(c.phone, '[^0-9]', '', 'g')
         else regexp_replace(c.phone, '[^0-9]', '', 'g') end as phone,
    coalesce(q.payment_date, q.final_payment_paid_at, q.created_at) as paid_at
  from melhoraco.quotes q join melhoraco.clients c on c.id = q.client_id
  where q.payment_status = 'paid' and c.phone is not null
  order by c.id, coalesce(q.payment_date, q.final_payment_paid_at, q.created_at) desc
) x
where x.paid_at < now() - interval '90 days'
  and x.phone ~ '^55[0-9]{10,11}$'
  and not exists (select 1 from melhoraco.whatsapp_outreach o where o.kind = 'reativacao' and o.contact_phone = x.phone);

-- Aviso de cliente esperando: guarda a última mensagem já avisada de cada conversa.
create table if not exists melhoraco.whatsapp_wait_alerts (
  contact_phone text primary key,
  last_in_at timestamptz not null,
  alerted_at timestamptz not null default now()
);
alter table melhoraco.whatsapp_wait_alerts enable row level security;

-- Fotos que os clientes mandam depois do pós-venda / reativação.
create table if not exists melhoraco.customer_photos (
  id uuid primary key default gen_random_uuid(),
  quote_id uuid references melhoraco.quotes(id) on delete set null,
  client_id uuid references melhoraco.clients(id) on delete set null,
  contact_phone text not null,
  wa_message_id text unique,
  storage_path text not null,
  caption text,
  created_at timestamptz not null default now()
);
alter table melhoraco.customer_photos enable row level security;
drop policy if exists "admins veem fotos" on melhoraco.customer_photos;
create policy "admins veem fotos" on melhoraco.customer_photos for select to authenticated
  using (melhoraco.is_admin() or melhoraco.is_order_editor());

insert into storage.buckets (id, name, public) values ('fotos-clientes', 'fotos-clientes', false)
on conflict (id) do nothing;
drop policy if exists "melhoraco admins leem fotos de clientes" on storage.objects;
create policy "melhoraco admins leem fotos de clientes" on storage.objects for select to authenticated
  using (bucket_id = 'fotos-clientes' and (melhoraco.is_admin() or melhoraco.is_order_editor()));

-- Código de indicação ativo (para o robô reconhecer no WhatsApp).
create or replace function melhoraco.find_referral(p_code text) returns text
language sql stable security definer set search_path = melhoraco, public as $$
  select referral_code from melhoraco.referrals
  where upper(referral_code) = upper(trim(p_code)) and status = 'ativo'
    and (expires_at is null or expires_at > now())
  limit 1;
$$;
revoke all on function melhoraco.find_referral(text) from public, anon, authenticated;
