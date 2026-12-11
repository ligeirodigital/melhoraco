-- Instagram (API do Instagram com login do Instagram): Direct e comentários no mesmo sistema do WhatsApp.
-- Mensagens ficam em melhoraco.whatsapp_messages com contact_phone = 'ig:<id do usuário no Instagram>'
-- (assim aparecem na mesma caixa de conversas); o estado do robô fica em instagram_threads.
-- Chaves em melhoraco.app_secrets (coladas pelo Thiago): instagram_access_token, instagram_app_secret,
-- instagram_verify_token.

create table if not exists melhoraco.instagram_threads (
  igsid text primary key,
  username text,
  client_id uuid references melhoraco.clients(id) on delete set null,
  quote_id uuid references melhoraco.quotes(id) on delete set null,
  houses text[] not null default '{}',
  from_comment_id text,
  last_link_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists melhoraco.instagram_comments (
  comment_id text primary key,
  media_id text,
  igsid text,
  username text,
  text text,
  matched boolean not null default false,
  public_reply_at timestamptz,
  private_reply_at timestamptz,
  error text,
  created_at timestamptz not null default now()
);

alter table melhoraco.instagram_threads enable row level security;
alter table melhoraco.instagram_comments enable row level security;
create policy "equipe lê conversas do Instagram" on melhoraco.instagram_threads
  for select to authenticated using (melhoraco.is_admin() or melhoraco.is_order_editor());
create policy "equipe lê comentários do Instagram" on melhoraco.instagram_comments
  for select to authenticated using (melhoraco.is_admin() or melhoraco.is_order_editor());

-- Textos do robô no Instagram (editáveis depois pela tela de automação).
alter table melhoraco.whatsapp_automation
  add column if not exists ig_enabled boolean not null default true,
  add column if not exists ig_comment_keywords text not null default 'quero, preço, preco, valor, quanto, orçamento, orcamento, interesse, como compro, como faço, info, informação, informacao, eu',
  add column if not exists ig_comment_public_text text not null default 'Te chamei no Direct 😉',
  add column if not exists ig_comment_private_text text not null default E'Oi{nome}! Vi seu comentário 😊\nMe manda o número da sua casa que eu já te passo o valor em inox (15 cm na promoção, de R$90 por R$59 o dígito).';

-- O token do Instagram vale 60 dias: renova toda segunda às 06:13 (Fortaleza).
select cron.schedule('melhoraco-instagram-token', '13 9 * * 1', $$
  select net.http_post(
    url := 'https://nlvacnewiqpdzvzdatsu.supabase.co/functions/v1/melhoraco-instagram-webhook?refresh=1',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',(select value from melhoraco.app_secrets where key='automation_cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 30000)
$$);
