-- Passo 1 da logística do motoboy (aplicado em produção em 2026-12-17 como logistica_despesa_vinculos).
-- couriers já existia (20261217120000_link_motoboy). Idempotente.

alter table melhoraco.direct_expenses
  add column if not exists client_id uuid references melhoraco.clients(id),
  add column if not exists quote_id uuid references melhoraco.quotes(id),
  add column if not exists delivery_method text,
  add column if not exists courier_id uuid references melhoraco.couriers(id);

do $$ begin
  alter table melhoraco.direct_expenses
    add constraint direct_expenses_delivery_method_check
    check (delivery_method is null or delivery_method in ('motoboy','uber_flash','99_entrega','correios'));
exception when duplicate_object then null; end $$;

do $$ begin
  alter table melhoraco.direct_expenses
    add constraint direct_expenses_courier_check
    check ((delivery_method = 'motoboy' and courier_id is not null)
        or (delivery_method is distinct from 'motoboy' and courier_id is null));
exception when duplicate_object then null; end $$;

create index if not exists direct_expenses_quote_idx on melhoraco.direct_expenses (quote_id) where quote_id is not null;
create index if not exists direct_expenses_client_idx on melhoraco.direct_expenses (client_id) where client_id is not null;
create index if not exists direct_expenses_courier_idx on melhoraco.direct_expenses (courier_id) where courier_id is not null;
