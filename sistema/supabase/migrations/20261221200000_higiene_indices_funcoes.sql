-- E2 (21/12/2026): higiene + segurança + índices do schema melhoraco. Não mexe em dado.
-- Snapshot de antes e rollback: sistema/supabase/rollback/20261221200000_higiene_indices_funcoes.md

-- 1) Índices duplicados idênticos (fica um de cada par).
drop index if exists melhoraco.idx_expenses_user_date;      -- igual a idx_direct_expenses_user_date (user_id, expense_date)
drop index if exists melhoraco.idx_quote_items_lookup;       -- igual a idx_quote_items_quote_id (quote_id)

-- 2) search_path fixo nas funções puras (só usam funções nativas do pg_catalog).
alter function melhoraco.channel_from_click(text, text, text, text, text, text) set search_path = '';
alter function melhoraco.mkt_channel_label(text) set search_path = '';
alter function melhoraco.wa_digits(text) set search_path = '';

-- 3) Funções de gatilho não precisam ser chamáveis sem login (o gatilho dispara igual: o Postgres
--    só confere EXECUTE ao criar o gatilho).
revoke execute on function melhoraco.tg_quote_payments_cap_at_total() from anon;
revoke execute on function melhoraco.tg_quotes_cap_payment_amount() from anon;

-- 4) Índices de chave estrangeira nas tabelas quentes.
create index if not exists idx_cash_flow_category_id on melhoraco.cash_flow_transactions (category_id);
create index if not exists idx_cash_flow_courier_id on melhoraco.cash_flow_transactions (courier_id) where courier_id is not null;
create index if not exists idx_clients_user_id on melhoraco.clients (user_id);
create index if not exists idx_quote_items_product_id on melhoraco.quote_items (product_id);
create index if not exists idx_quote_items_variant_id on melhoraco.quote_items (variant_id) where variant_id is not null;
create index if not exists idx_quotes_client_id on melhoraco.quotes (client_id);
