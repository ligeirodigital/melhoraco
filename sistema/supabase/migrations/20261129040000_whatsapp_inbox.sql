-- Caixa de entrada do WhatsApp (Cloud API). Aplicada no projeto "Pessoal" em 29/11/2026.

create table if not exists melhoraco.whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  wa_message_id text unique,
  direction text not null check (direction in ('in','out')),
  contact_phone text,
  contact_name text,
  business_phone_number_id text,
  business_phone text,
  message_type text,
  body text,
  referral jsonb,
  status text,
  status_updated_at timestamptz,
  sent_at timestamptz,
  raw jsonb,
  created_at timestamptz not null default now()
);
create index if not exists whatsapp_messages_contact_idx on melhoraco.whatsapp_messages (contact_phone, sent_at desc);
create index if not exists whatsapp_messages_sent_idx on melhoraco.whatsapp_messages (sent_at desc);
alter table melhoraco.whatsapp_messages enable row level security;
comment on table melhoraco.whatsapp_messages is 'Mensagens do WhatsApp Cloud API recebidas pelo webhook whatsapp-webhook. Escrita só pelo webhook (service/postgres).';

create table if not exists melhoraco.whatsapp_webhook_events (
  id uuid primary key default gen_random_uuid(),
  payload jsonb,
  signature_ok boolean,
  error text,
  created_at timestamptz not null default now()
);
alter table melhoraco.whatsapp_webhook_events enable row level security;

-- Leitura das conversas só para quem opera o sistema (admin ou editor de pedidos).
drop policy if exists "Operators read whatsapp messages" on melhoraco.whatsapp_messages;
create policy "Operators read whatsapp messages" on melhoraco.whatsapp_messages
  for select to authenticated
  using (melhoraco.is_admin() or melhoraco.is_order_editor());
grant select on melhoraco.whatsapp_messages to authenticated;

-- Configuração em melhoraco.app_secrets (valores gravados fora do repositório):
--   whatsapp_verify_token     token de verificação do webhook (gerado no banco)
--   whatsapp_phone_number_id  ID do número que envia
--   whatsapp_access_token     token de acesso do Meta (colado em Atendimento > Conectar)
--   whatsapp_app_secret       opcional, valida a assinatura dos eventos
