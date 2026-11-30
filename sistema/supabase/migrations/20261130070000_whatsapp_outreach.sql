-- Recuperação de vendas pelo WhatsApp: fila de mensagens para clientes que já pediram orçamento
-- (aprovada pelo Thiago em 30/11/2026). O robô manda no máximo 12 por dia, seg–sáb 9h–19h,
-- com pelo menos 35 min entre uma e outra, e confere na hora se o orçamento ainda está em aberto.
create table if not exists melhoraco.whatsapp_outreach (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('recuperacao', 'cobranca')),
  quote_id uuid not null references melhoraco.quotes(id) on delete cascade,
  contact_phone text not null,
  contact_name text,
  total numeric,
  status text not null default 'fila' check (status in ('fila', 'enviada', 'falhou', 'pulada')),
  priority integer not null default 0,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  error text,
  unique (quote_id, kind)
);
alter table melhoraco.whatsapp_outreach enable row level security;
drop policy if exists "outreach read" on melhoraco.whatsapp_outreach;
create policy "outreach read" on melhoraco.whatsapp_outreach for select to authenticated
  using (melhoraco.is_admin() or melhoraco.is_order_editor());
drop policy if exists "outreach update" on melhoraco.whatsapp_outreach;
create policy "outreach update" on melhoraco.whatsapp_outreach for update to authenticated
  using (melhoraco.is_admin() or melhoraco.is_order_editor())
  with check (melhoraco.is_admin() or melhoraco.is_order_editor());
grant select, update on melhoraco.whatsapp_outreach to authenticated;

alter table melhoraco.whatsapp_automation
  add column if not exists outreach_enabled boolean not null default true,
  add column if not exists outreach_daily_limit integer not null default 12 check (outreach_daily_limit between 0 and 40),
  add column if not exists recovery_text text not null default
'Oi{nome}! Aqui é a Melhoraço 👋
Você pediu um orçamento dos números de inox com a gente. Ainda dá tempo de garantir no preço promocional{total_frase}, em até 3x sem juros e entrega grátis em Fortaleza 🚚

Fecho pra você?',
  add column if not exists charge_text text not null default
'Oi{nome}! Aqui é a Melhoraço 👋
Seu pedido dos números de inox está separado 🙌
Total: *{total}*
Chave Pix (celular): 85992753337

Assim que cair, me manda o comprovante que eu já despacho 🚚';
