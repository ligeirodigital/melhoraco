# Rollback e leitura de volta: 20261221200000_higiene_indices_funcoes

## Snapshot antes (lido em 21/12/2026, 19:5x BRT)
- Índices duplicados:
  - `idx_expenses_user_date` = `idx_direct_expenses_user_date` = `btree (user_id, expense_date)` em `direct_expenses`;
  - `idx_quote_items_lookup` = `idx_quote_items_quote_id` = `btree (quote_id)` em `quote_items`.
- `channel_from_click`, `mkt_channel_label` e `wa_digits`: `proconfig` nulo, ou seja, sem search_path fixo.
- `tg_quote_payments_cap_at_total` e `tg_quotes_cap_payment_amount`: ACL `{postgres=X, anon=X, authenticated=X, service_role=X}`.
- FKs sem índice:
  - `cash_flow_transactions.category_id` e `.courier_id`;
  - `clients.user_id`;
  - `quote_items.product_id` e `.variant_id`;
  - `quotes.client_id`.
- Linhas: quotes 432, quote_items 625, clients 438, cash_flow_transactions 121, direct_expenses 54.

## Rollback (SQL)
```sql
create index if not exists idx_expenses_user_date on melhoraco.direct_expenses using btree (user_id, expense_date);
create index if not exists idx_quote_items_lookup on melhoraco.quote_items using btree (quote_id);
alter function melhoraco.channel_from_click(text, text, text, text, text, text) reset search_path;
alter function melhoraco.mkt_channel_label(text) reset search_path;
alter function melhoraco.wa_digits(text) reset search_path;
grant execute on function melhoraco.tg_quote_payments_cap_at_total() to anon;
grant execute on function melhoraco.tg_quotes_cap_payment_amount() to anon;
drop index if exists melhoraco.idx_cash_flow_category_id;
drop index if exists melhoraco.idx_cash_flow_courier_id;
drop index if exists melhoraco.idx_clients_user_id;
drop index if exists melhoraco.idx_quote_items_product_id;
drop index if exists melhoraco.idx_quote_items_variant_id;
drop index if exists melhoraco.idx_quotes_client_id;
```

## Leitura de volta (depois de aplicar)
```sql
select indexrelid::regclass, pg_get_indexdef(indexrelid) from pg_index
 where indrelid in ('melhoraco.direct_expenses'::regclass, 'melhoraco.quote_items'::regclass, 'melhoraco.quotes'::regclass,
                    'melhoraco.clients'::regclass, 'melhoraco.cash_flow_transactions'::regclass) order by 1;
select proname, proconfig, has_function_privilege('anon', oid, 'EXECUTE') anon_exec from pg_proc
 where pronamespace = 'melhoraco'::regnamespace
   and proname in ('channel_from_click','mkt_channel_label','wa_digits','tg_quote_payments_cap_at_total','tg_quotes_cap_payment_amount');
select melhoraco.wa_digits('(85) 99999-0000'), melhoraco.mkt_channel_label('meta'),
       melhoraco.channel_from_click('google','cpc',null,null,null,null);   -- 5585999990000 | Meta Ads | Google Ads
```
Esperado: um índice de cada par, os 6 índices novos, search_path vazio nas 3 funções e `anon_exec=false` nos 2 gatilhos.

## Fluxos para testar depois de aplicar
- **Público:**
  - abrir um orçamento `/o/<código>`;
  - abrir `/pagar/<código>`;
  - abrir `/entrega/<token>`;
  - clicar no WhatsApp do site e conferir o clique em `register_site_click`.
- **Logado:**
  - abrir um pedido;
  - lançar um pagamento parcial (gatilho de teto até o total);
  - abrir Fluxo de caixa e Lucro real;
  - abrir a aba Resultados (`mkt_channel_label`).
