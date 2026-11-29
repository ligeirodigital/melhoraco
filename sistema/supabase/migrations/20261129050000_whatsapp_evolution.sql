-- WhatsApp pelo celular (Evolution API, não oficial). Aplicada no projeto "Pessoal" em 29/11/2026.
-- Usuário e schema próprios para a Evolution API guardar sessão e dados (senha gerada no banco e guardada em app_secrets).
-- create role evolution login password '<gerada>';  -- feito por bloco DO, senha em app_secrets.evolution_db_password
create schema if not exists evolution;
grant usage, create on schema evolution to evolution;
alter role evolution set search_path = evolution;

-- Qual conexão a tela usa: 'cloud' (API oficial, janela de 24h) ou 'evolution' (WhatsApp Web).
create or replace function melhoraco.whatsapp_provider()
returns text language sql stable security definer set search_path = melhoraco, public as $$
  select case when melhoraco.is_admin() or melhoraco.is_order_editor()
    then coalesce((select value from melhoraco.app_secrets where key = 'whatsapp_provider'), 'cloud')
    else null end;
$$;
revoke all on function melhoraco.whatsapp_provider() from public, anon;
grant execute on function melhoraco.whatsapp_provider() to authenticated;

-- Chaves em melhoraco.app_secrets: whatsapp_provider, evolution_url, evolution_api_key,
-- evolution_instance, evolution_webhook_secret, evolution_db_password.
