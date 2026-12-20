-- Renomeada na resolução do conflito com o PR #104 (item 5): a migration da
-- trava (20261220120000_trava_recebimento_acima_do_total.sql) já entrou na
-- main com o mesmo timestamp; versão duplicada quebraria o histórico do
-- Supabase. Aplicar DEPOIS da trava: o trigger de teto (before insert/update
-- em quote_payments, before update em quotes) roda antes do recálculo do
-- remaining_balance (after em quote_payments; em quotes, ordem alfabética
-- quotes_cap_payment_amount < quotes_remaining_balance), então o a receber
-- é calculado já com o recebido capado no total.
--
-- Item 4 (aprovado por Thiago em 20/12/2026): limpar o "a receber" desatualizado.
--
-- Problema: quotes.remaining_balance era gravado na criação/edição do orçamento
-- (saldo planejado = total - sinal, via QuoteForm/cloudStore) e NUNCA era
-- atualizado quando o dinheiro entrava. Pagamento lançado em quote_payments
-- (manual, comprovante de Pix, webhook da InfinitePay, link do motoboy) só
-- quitava o payment_status; pedido pago continuava com remaining_balance > 0.
-- Conferência somente leitura em 20/12/2026 (schema melhoraco):
--   aprovados: 68 pedidos, remaining_balance somando R$ 18.861,30,
--   a receber real R$ 2.188,00; 53 pedidos mudam com esta migration.
--   (Os R$ 5.889,00 da investigação de 19/12 eram total - quote_payments;
--   isso ainda contava como "devendo" pedido pago online sem lançamento e
--   sinal antigo só com data. A definição abaixo é a do código:
--   summarizePayments/onlinePaid em quotePayments.ts + datas legadas de
--   sinal/saldo, como em investorSales.ts.)
--
-- Definição canônica (espelhada em quotePayments.ts: documentedReceived /
-- outstandingBalance):
--   recebido documentado =
--     - havendo lançamentos em quote_payments: max(soma dos lançamentos,
--       pagamento online se payment_status='paid') -- não somam entre si;
--     - sem lançamentos e payment_status='paid': payment_amount (ou o total);
--     - sem lançamentos, saldo marcado como recebido (final_payment_paid_at)
--       com sinal recebido ou sem sinal: total;
--     - sem lançamentos, sinal marcado como recebido: down_payment;
--     - sem sinal e com payment_date: total;
--     - senão: 0.
--   remaining_balance = min(total, max(total - recebido, 0))
--   (nunca negativo, nunca acima do total).
--
-- Escopo: só pedido aprovado, pago ou com pagamento lançado é "a receber".
-- Orçamento pendente/recusado sem pagamento mantém o saldo planejado gravado
-- na tela (em 20/12: 327 pendentes, down_payment zerado e remaining_balance
-- planejado em 147 deles; mexer nisso inflaria o saldo, não corrigiria).
--
-- Trava (trigger no banco, não correção tela a tela): todo caminho de
-- pagamento passa por quote_payments ou por update em quotes (webhook,
-- comprovante, motoboy, botões de recebido, edição do orçamento), então o
-- banco recalcula em qualquer um deles, inclusive escrita direta futura.
-- Nenhum total de pedido e nenhum pagamento é alterado; nada é apagado.
--
-- Rollback (se precisar voltar): a tabela de backup guarda o valor antigo de
-- cada pedido alterado. O trigger de quotes sobrescreveria a restauração,
-- então desative os triggers antes:
--   alter table melhoraco.quotes disable trigger quotes_remaining_balance;
--   alter table melhoraco.quote_payments disable trigger quote_payments_remaining_balance;
--   alter table melhoraco.quote_items disable trigger quote_items_remaining_balance;
--   update melhoraco.quotes q
--      set remaining_balance = b.old_remaining_balance
--     from melhoraco.remaining_balance_backup_20261220 b
--    where b.quote_id = q.id;
--   -- reative os triggers (enable trigger ...) ou drope-os, conforme a decisão.
-- A tabela de backup fica no banco até Thiago mandar apagar.
--
-- Conferência depois de aplicar (esperado na foto de 20/12, valores podem
-- mudar se entrar pagamento entre a foto e a aplicação):
--   select count(*) filter (where status = 'aprovado') as aprovados,
--          round(sum(remaining_balance) filter (where status = 'aprovado'), 2) as a_receber
--     from melhoraco.quotes;  -- 68 / 2188.00
--   select count(*) from melhoraco.remaining_balance_backup_20261220;  -- 53

-- Total do pedido a partir dos componentes (mesma regra de quote_total e de
-- computeQuoteTotals, com taxas/desconto nunca negativos e arredondamento).
create or replace function melhoraco.calc_quote_total(
  p_items_subtotal numeric,
  p_delivery_fee numeric,
  p_free_shipping boolean,
  p_installation_fee numeric,
  p_discount_type text,
  p_discount_amount numeric
) returns numeric language sql immutable set search_path = melhoraco, public as $$
  select round(greatest(0, base - discount), 2)
  from (
    select greatest(0, coalesce(p_items_subtotal, 0))
         + case when coalesce(p_free_shipping, false) then 0
                else greatest(0, coalesce(p_delivery_fee, 0)) end
         + greatest(0, coalesce(p_installation_fee, 0)) as base
  ) b,
  lateral (
    select case when coalesce(p_discount_type, 'fixed') = 'percent'
                then b.base * least(100, greatest(0, coalesce(p_discount_amount, 0))) / 100
                else greatest(0, coalesce(p_discount_amount, 0)) end as discount
  ) d;
$$;

-- Recebido documentado (definição no cabeçalho).
create or replace function melhoraco.calc_documented_received(
  p_total numeric,
  p_payment_status text,
  p_payment_amount numeric,
  p_payment_date timestamptz,
  p_down_payment numeric,
  p_down_payment_paid_at timestamptz,
  p_final_payment_paid_at timestamptz,
  p_ledger numeric,
  p_has_ledger boolean
) returns numeric language sql immutable set search_path = melhoraco, public as $$
  select round(greatest(0, case
    when coalesce(p_has_ledger, false) then greatest(
      coalesce(p_ledger, 0),
      case when p_payment_status = 'paid'
           then coalesce(nullif(p_payment_amount, 0), p_total) else 0 end)
    when p_payment_status = 'paid'
      then coalesce(nullif(p_payment_amount, 0), p_total)
    when p_final_payment_paid_at is not null
         and (coalesce(p_down_payment, 0) = 0 or p_down_payment_paid_at is not null)
      then p_total
    when p_down_payment_paid_at is not null
      then least(p_total, greatest(0, coalesce(p_down_payment, 0)))
    when coalesce(p_down_payment, 0) = 0 and p_payment_date is not null
      then p_total
    else 0
  end), 2);
$$;

-- A receber: total - recebido, preso entre 0 e o total.
create or replace function melhoraco.calc_remaining_balance(
  p_total numeric,
  p_payment_status text,
  p_payment_amount numeric,
  p_payment_date timestamptz,
  p_down_payment numeric,
  p_down_payment_paid_at timestamptz,
  p_final_payment_paid_at timestamptz,
  p_ledger numeric,
  p_has_ledger boolean
) returns numeric language sql immutable set search_path = melhoraco, public as $$
  select least(round(greatest(0, coalesce(p_total, 0)), 2),
               greatest(round(coalesce(p_total, 0) - melhoraco.calc_documented_received(
                 p_total, p_payment_status, p_payment_amount, p_payment_date,
                 p_down_payment, p_down_payment_paid_at, p_final_payment_paid_at,
                 p_ledger, p_has_ledger), 2), 0));
$$;

-- A receber de um pedido gravado (lê itens e lançamentos atuais).
create or replace function melhoraco.quote_remaining_balance(p_quote uuid)
returns numeric language sql stable security definer set search_path = melhoraco, public as $$
  select melhoraco.calc_remaining_balance(
    melhoraco.calc_quote_total(
      (select coalesce(sum(coalesce(qi.quantity, 1) * coalesce(qi.unit_price, 0)), 0)
         from melhoraco.quote_items qi where qi.quote_id = q.id),
      q.delivery_fee, q.free_shipping, q.installation_fee,
      q.discount_type, q.discount_amount),
    q.payment_status, q.payment_amount, q.payment_date,
    q.down_payment, q.down_payment_paid_at, q.final_payment_paid_at,
    coalesce((select round(sum(p.amount), 2) from melhoraco.quote_payments p
               where p.quote_id = q.id), 0),
    exists (select 1 from melhoraco.quote_payments p where p.quote_id = q.id))
  from melhoraco.quotes q where q.id = p_quote;
$$;

-- Regrava o a receber de um pedido (só quando muda, para não gerar update à toa).
create or replace function melhoraco.refresh_quote_remaining_balance(p_quote uuid)
returns numeric language plpgsql security definer set search_path = melhoraco, public as $$
declare v_new numeric;
begin
  v_new := melhoraco.quote_remaining_balance(p_quote);
  if v_new is null then return null; end if;
  update melhoraco.quotes
     set remaining_balance = v_new
   where id = p_quote
     and coalesce(remaining_balance, -1) <> v_new;
  return v_new;
end $$;

revoke all on function melhoraco.calc_quote_total(numeric, numeric, boolean, numeric, text, numeric) from public, anon;
revoke all on function melhoraco.calc_documented_received(numeric, text, numeric, timestamptz, numeric, timestamptz, timestamptz, numeric, boolean) from public, anon;
revoke all on function melhoraco.calc_remaining_balance(numeric, text, numeric, timestamptz, numeric, timestamptz, timestamptz, numeric, boolean) from public, anon;
revoke all on function melhoraco.quote_remaining_balance(uuid) from public, anon;
grant execute on function melhoraco.calc_quote_total(numeric, numeric, boolean, numeric, text, numeric) to authenticated, service_role;
grant execute on function melhoraco.calc_documented_received(numeric, text, numeric, timestamptz, numeric, timestamptz, timestamptz, numeric, boolean) to authenticated, service_role;
grant execute on function melhoraco.calc_remaining_balance(numeric, text, numeric, timestamptz, numeric, timestamptz, timestamptz, numeric, boolean) to authenticated, service_role;
grant execute on function melhoraco.quote_remaining_balance(uuid) to authenticated, service_role;
revoke all on function melhoraco.refresh_quote_remaining_balance(uuid) from public, anon, authenticated;
grant execute on function melhoraco.refresh_quote_remaining_balance(uuid) to service_role;

comment on column melhoraco.quotes.remaining_balance is
  'A receber do pedido aprovado/pago/com pagamento: total - recebido documentado (quote_payments, pagamento online ou datas legadas de sinal/saldo), entre 0 e o total; recalculado por trigger a cada pagamento. Em orçamento pendente/recusado sem pagamento é o saldo planejado gravado na tela.';

-- Trava 1: pagamento lançado, alterado ou apagado recalcula o pedido.
-- Cobre lançamento manual, comprovante de Pix, webhook e link do motoboy.
create or replace function melhoraco.tg_quote_payments_remaining_balance()
returns trigger language plpgsql security definer set search_path = melhoraco, public as $$
begin
  if tg_op = 'DELETE' then
    perform melhoraco.refresh_quote_remaining_balance(old.quote_id);
    return null;
  end if;
  perform melhoraco.refresh_quote_remaining_balance(new.quote_id);
  if tg_op = 'UPDATE' and old.quote_id is distinct from new.quote_id then
    perform melhoraco.refresh_quote_remaining_balance(old.quote_id);
  end if;
  return null;
end $$;

drop trigger if exists quote_payments_remaining_balance on melhoraco.quote_payments;
create trigger quote_payments_remaining_balance
  after insert or update or delete on melhoraco.quote_payments
  for each row execute function melhoraco.tg_quote_payments_remaining_balance();

-- Trava 2: escrita no pedido (quitar, marcar sinal/saldo, aprovar, editar
-- taxas/desconto/sinal ou tentar gravar remaining_balance direto) recalcula
-- a partir dos valores novos. Orçamento pendente/recusado sem pagamento fica
-- com o saldo planejado que a tela gravou.
create or replace function melhoraco.tg_quotes_remaining_balance()
returns trigger language plpgsql security definer set search_path = melhoraco, public as $$
declare
  v_ledger numeric;
  v_has_ledger boolean;
begin
  select coalesce(round(sum(amount), 2), 0), count(*) > 0
    into v_ledger, v_has_ledger
    from melhoraco.quote_payments where quote_id = new.id;
  if new.status = 'aprovado' or new.payment_status = 'paid' or v_has_ledger then
    new.remaining_balance := melhoraco.calc_remaining_balance(
      melhoraco.calc_quote_total(
        (select coalesce(sum(coalesce(qi.quantity, 1) * coalesce(qi.unit_price, 0)), 0)
           from melhoraco.quote_items qi where qi.quote_id = new.id),
        new.delivery_fee, new.free_shipping, new.installation_fee,
        new.discount_type, new.discount_amount),
      new.payment_status, new.payment_amount, new.payment_date,
      new.down_payment, new.down_payment_paid_at, new.final_payment_paid_at,
      v_ledger, v_has_ledger);
  end if;
  return new;
end $$;

drop trigger if exists quotes_remaining_balance on melhoraco.quotes;
create trigger quotes_remaining_balance
  before update of status, payment_status, payment_amount, payment_date,
    down_payment, down_payment_paid_at, final_payment_paid_at,
    delivery_fee, free_shipping, installation_fee,
    discount_type, discount_amount, remaining_balance
  on melhoraco.quotes
  for each row execute function melhoraco.tg_quotes_remaining_balance();

-- Trava 3: item lançado, alterado ou apagado muda o total; recalcula o a
-- receber (só pedido aprovado/pago/com pagamento; na exclusão do pedido em
-- cascata o pedido já não existe e nada é feito).
create or replace function melhoraco.tg_quote_items_remaining_balance()
returns trigger language plpgsql security definer set search_path = melhoraco, public as $$
declare v_quote uuid;
begin
  foreach v_quote in array array[coalesce(new.quote_id, old.quote_id), old.quote_id]
  loop
    if v_quote is not null and exists (
      select 1 from melhoraco.quotes q
       where q.id = v_quote
         and (q.status = 'aprovado' or q.payment_status = 'paid'
              or exists (select 1 from melhoraco.quote_payments p where p.quote_id = q.id))
    ) then
      perform melhoraco.refresh_quote_remaining_balance(v_quote);
    end if;
  end loop;
  return null;
end $$;

drop trigger if exists quote_items_remaining_balance on melhoraco.quote_items;
create trigger quote_items_remaining_balance
  after insert or update or delete on melhoraco.quote_items
  for each row execute function melhoraco.tg_quote_items_remaining_balance();

revoke all on function melhoraco.tg_quote_payments_remaining_balance() from public, anon, authenticated;
revoke all on function melhoraco.tg_quotes_remaining_balance() from public, anon, authenticated;
revoke all on function melhoraco.tg_quote_items_remaining_balance() from public, anon, authenticated;

-- Snapshot antes da correção (só dos pedidos que vão mudar). Rodar a
-- migration de novo não sobrescreve o snapshot original.
create table if not exists melhoraco.remaining_balance_backup_20261220 (
  quote_id uuid primary key references melhoraco.quotes(id) on delete cascade,
  status text,
  payment_status text,
  total numeric not null,
  received_documented numeric not null,
  old_remaining_balance numeric,
  new_remaining_balance numeric not null,
  backed_up_at timestamptz not null default now()
);
comment on table melhoraco.remaining_balance_backup_20261220 is
  'Snapshot de quotes.remaining_balance antes da correção do item 4 (20/12/2026), para rollback. Apagar só com decisão do Thiago.';
alter table melhoraco.remaining_balance_backup_20261220 enable row level security;
revoke all on melhoraco.remaining_balance_backup_20261220 from public, anon, authenticated;
grant all on melhoraco.remaining_balance_backup_20261220 to service_role;

insert into melhoraco.remaining_balance_backup_20261220
  (quote_id, status, payment_status, total, received_documented,
   old_remaining_balance, new_remaining_balance)
select q.id, q.status, q.payment_status,
       melhoraco.calc_quote_total(
         (select coalesce(sum(coalesce(qi.quantity, 1) * coalesce(qi.unit_price, 0)), 0)
            from melhoraco.quote_items qi where qi.quote_id = q.id),
         q.delivery_fee, q.free_shipping, q.installation_fee,
         q.discount_type, q.discount_amount),
       melhoraco.calc_documented_received(
         melhoraco.calc_quote_total(
           (select coalesce(sum(coalesce(qi.quantity, 1) * coalesce(qi.unit_price, 0)), 0)
              from melhoraco.quote_items qi where qi.quote_id = q.id),
           q.delivery_fee, q.free_shipping, q.installation_fee,
           q.discount_type, q.discount_amount),
         q.payment_status, q.payment_amount, q.payment_date,
         q.down_payment, q.down_payment_paid_at, q.final_payment_paid_at,
         coalesce((select round(sum(p.amount), 2) from melhoraco.quote_payments p
                    where p.quote_id = q.id), 0),
         exists (select 1 from melhoraco.quote_payments p where p.quote_id = q.id)),
       q.remaining_balance,
       melhoraco.quote_remaining_balance(q.id)
  from melhoraco.quotes q
 where (q.status = 'aprovado' or q.payment_status = 'paid'
        or exists (select 1 from melhoraco.quote_payments p where p.quote_id = q.id))
   and coalesce(q.remaining_balance, -1) <> melhoraco.quote_remaining_balance(q.id)
on conflict (quote_id) do nothing;

-- Correção: só remaining_balance, só onde está desatualizado.
update melhoraco.quotes q
   set remaining_balance = melhoraco.quote_remaining_balance(q.id)
 where (q.status = 'aprovado' or q.payment_status = 'paid'
        or exists (select 1 from melhoraco.quote_payments p where p.quote_id = q.id))
   and coalesce(q.remaining_balance, -1) <> melhoraco.quote_remaining_balance(q.id);
