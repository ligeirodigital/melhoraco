-- Item 6: frete pelos Correios (PAC/Sedex) via Melhor Envio para clientes fora de Fortaleza e região.
create table if not exists melhoraco.shipping_settings (
  id smallint primary key default 1 check (id = 1),
  enabled boolean not null default false,
  origin_cep text,
  boxes jsonb not null default '{}'::jsonb,
  extra_fee numeric not null default 0,
  quote_text text not null default E'📦 Enviamos pelos Correios para {cidade}/{uf}:\n{opcoes}\n\nO prazo conta a partir da postagem. Qual prefere, PAC ou Sedex?',
  choice_text text not null default E'Fechado com {servico} ✅\n\nSeu orçamento Melhoraço com frete:\n▫️ Frete {servico}: {frete} ({prazo})\n➡️ Total por *{total}*\n\nPode ser no Pix ou cartão?',
  updated_at timestamptz not null default now()
);
insert into melhoraco.shipping_settings (id) values (1) on conflict do nothing;
alter table melhoraco.shipping_settings enable row level security;
drop policy if exists "admin gerencia frete" on melhoraco.shipping_settings;
create policy "admin gerencia frete" on melhoraco.shipping_settings for all to authenticated
  using (melhoraco.is_admin()) with check (melhoraco.is_admin());

alter table melhoraco.whatsapp_leads
  add column if not exists shipping_quote jsonb,
  add column if not exists shipping_choice text;

-- Token do Melhor Envio: o administrador grava, ninguém lê pela tela (só o servidor).
create or replace function melhoraco.set_shipping_token(p_token text)
returns boolean
language plpgsql
security definer
set search_path to 'melhoraco', 'public'
as $$
begin
  if not melhoraco.is_admin() then raise exception 'sem permissão'; end if;
  if coalesce(trim(p_token), '') = '' then
    delete from melhoraco.app_secrets where key = 'melhor_envio_token';
    return false;
  end if;
  update melhoraco.app_secrets set value = trim(p_token) where key = 'melhor_envio_token';
  if not found then
    insert into melhoraco.app_secrets (key, value) values ('melhor_envio_token', trim(p_token));
  end if;
  return true;
end;
$$;
revoke all on function melhoraco.set_shipping_token(text) from public, anon;
grant execute on function melhoraco.set_shipping_token(text) to authenticated;

create or replace function melhoraco.shipping_token_set()
returns boolean
language sql
stable
security definer
set search_path to 'melhoraco', 'public'
as $$
  select melhoraco.is_admin() and exists (select 1 from melhoraco.app_secrets where key = 'melhor_envio_token' and coalesce(value, '') <> '');
$$;
revoke all on function melhoraco.shipping_token_set() from public, anon;
grant execute on function melhoraco.shipping_token_set() to authenticated;
