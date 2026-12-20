-- Item 5 (aprovado em 20/12/2026): trava contra recebimento acima do total do pedido.
--
-- Caso que motivou: MEL-20261217-0C0737 já recebeu R$ 256,00 (total R$ 256,00,
-- lançamento Pix em quote_payments) e ainda tinha duas cobranças pendentes de
-- R$ 256,00 (infinitypay e infinitypay_motoboy). Se o webhook do motoboy
-- confirmasse, record_motoboy_payment lançaria outros R$ 256,00 em
-- quote_payments e o recebido passaria do total. O mesmo furo existia no
-- sinal/restante e nas parcelas do webhook, na baixa manual, nas Cobranças
-- (boleto) e na confirmação de comprovante Pix: nenhum caminho comparava
-- recebido + novo valor com o total.
--
-- Garantia no banco, valendo para TODOS os caminhos que lançam em
-- quote_payments (webhook, motoboy, manual, boleto, comprovante, RPCs futuras):
--   * recebido + lançamento nunca passa do total do pedido;
--   * se só falta parte do valor, entra só o que falta (teto);
--   * se o pedido já está quitado, o lançamento não entra;
--   * nos dois casos a tentativa fica registrada em payment_events
--     (payment_over_total_capped / payment_over_total_blocked, visível na tela
--     de Eventos de pagamento) com valor tentado, aplicado e excedente —
--     nada se perde: se o cliente pagou de verdade duas vezes, o excedente
--     aparece para conferência/estorno, só não soma no recebido nem no saldo.
--
-- "Recebido" aqui é o efetivo: maior entre a soma de quote_payments e o
-- pagamento online já confirmado (payment_status='paid' + payment_amount),
-- que não vira lançamento. Sem isso, pedido pago pelo link total (sem
-- lançamento) aceitaria um segundo lançamento integral pelo motoboy/manual.
--
-- Pedido sem total (total <= 0, ex.: lead sem itens): não trava, só registra
-- payment_without_total. Travar zeraria qualquer sinal lançado antes de os
-- itens existirem; o registro deixa o caso visível sem quebrar o fluxo.

-- Recebido efetivo do pedido (lançamentos x pagamento online, sem somar os dois).
create or replace function melhoraco.quote_received_effective(p_quote uuid)
returns numeric
language sql
stable security definer
set search_path = melhoraco, public
as $$
  select greatest(
    melhoraco.quote_received(p_quote),
    coalesce((select case when q.payment_status = 'paid'
                          then coalesce(q.payment_amount, melhoraco.quote_total(q.id))
                          else 0 end
              from melhoraco.quotes q where q.id = p_quote), 0)
  );
$$;

revoke all on function melhoraco.quote_received_effective(uuid) from public, anon;
grant execute on function melhoraco.quote_received_effective(uuid) to authenticated, service_role;

-- Trava central: roda antes de qualquer insert/update em quote_payments.
create or replace function melhoraco.tg_quote_payments_cap_at_total()
returns trigger
language plpgsql
security definer
set search_path = melhoraco, public
as $$
declare
  v_total numeric;
  v_ledger numeric;
  v_online numeric;
  v_received numeric;
  v_remaining numeric;
  v_attempted numeric;
begin
  -- Serializa lançamentos simultâneos do mesmo pedido (webhook x manual etc.).
  perform 1 from melhoraco.quotes where id = new.quote_id for update;
  if not found then
    return new; -- FK/stamp_quote_payment cuidam do pedido inexistente.
  end if;

  v_total := round(coalesce(melhoraco.quote_total(new.quote_id), 0), 2);
  v_attempted := round(new.amount, 2);

  if v_total <= 0 then
    insert into melhoraco.payment_events (quote_id, event, source, payload)
    values (new.quote_id, 'payment_without_total', 'cap_guard',
            jsonb_build_object('attempted_amount', v_attempted, 'total', v_total,
                               'kind', new.kind, 'method', new.method, 'note', new.note,
                               'op', tg_op));
    return new;
  end if;

  select coalesce(round(sum(amount), 2), 0) into v_ledger
    from melhoraco.quote_payments
   where quote_id = new.quote_id
     and (tg_op = 'INSERT' or id <> new.id);

  select case when q.payment_status = 'paid'
              then coalesce(q.payment_amount, v_total) else 0 end
    into v_online
    from melhoraco.quotes q where q.id = new.quote_id;

  v_received := greatest(v_ledger, coalesce(v_online, 0));
  v_remaining := round(v_total - v_received, 2);

  if v_attempted <= v_remaining + 0.009 then
    return new; -- cabe no total: fluxo normal, sem registro extra.
  end if;

  if v_remaining <= 0 then
    insert into melhoraco.payment_events (quote_id, event, source, payload)
    values (new.quote_id, 'payment_over_total_blocked', 'cap_guard',
            jsonb_build_object('attempted_amount', v_attempted, 'applied_amount', 0,
                               'excess_amount', v_attempted, 'total', v_total,
                               'received_before', v_received,
                               'kind', new.kind, 'method', new.method, 'note', new.note,
                               'op', tg_op));
    return null; -- não lança: recebido e saldo ficam como estavam.
  end if;

  insert into melhoraco.payment_events (quote_id, event, source, payload)
  values (new.quote_id, 'payment_over_total_capped', 'cap_guard',
          jsonb_build_object('attempted_amount', v_attempted, 'applied_amount', v_remaining,
                             'excess_amount', round(v_attempted - v_remaining, 2),
                             'total', v_total, 'received_before', v_received,
                             'kind', new.kind, 'method', new.method, 'note', new.note,
                             'op', tg_op));
  new.amount := v_remaining; -- entra só o que falta para quitar.
  return new;
end;
$$;

drop trigger if exists quote_payments_cap_at_total on melhoraco.quote_payments;
create trigger quote_payments_cap_at_total
  before insert or update of amount, quote_id on melhoraco.quote_payments
  for each row execute function melhoraco.tg_quote_payments_cap_at_total();

-- Mesmo teto para o pagamento online: payment_amount de pedido pago nunca
-- passa do total (confirmPayment, webhook, baixa manual de status etc.).
create or replace function melhoraco.tg_quotes_cap_payment_amount()
returns trigger
language plpgsql
security definer
set search_path = melhoraco, public
as $$
declare
  v_total numeric;
begin
  if new.payment_status = 'paid' and new.payment_amount is not null then
    v_total := round(coalesce(melhoraco.quote_total(new.id), 0), 2);
    if v_total > 0 and new.payment_amount > v_total + 0.009 then
      insert into melhoraco.payment_events (quote_id, event, source, payload)
      values (new.id, 'payment_over_total_capped', 'cap_guard',
              jsonb_build_object('attempted_amount', round(new.payment_amount, 2),
                                 'applied_amount', v_total,
                                 'excess_amount', round(new.payment_amount - v_total, 2),
                                 'total', v_total, 'field', 'quotes.payment_amount'));
      new.payment_amount := v_total;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists quotes_cap_payment_amount on melhoraco.quotes;
create trigger quotes_cap_payment_amount
  before insert or update of payment_status, payment_amount on melhoraco.quotes
  for each row execute function melhoraco.tg_quotes_cap_payment_amount();

-- Motoboy: a cobrança confirmada pela InfinitePay continua marcada como paga
-- (é verdade: o dinheiro entrou lá), mas o lançamento respeita o teto e o
-- retorno diz 'already_received' quando o pedido já estava quitado, para o
-- webhook não registrar uma segunda confirmação como se fosse nova.
create or replace function melhoraco.record_motoboy_payment(
  p_tx uuid, p_transaction_nsu text, p_invoice_slug text,
  p_capture_method text, p_receipt_url text, p_raw jsonb)
returns json
language plpgsql
security definer
set search_path = melhoraco, public
as $$
declare
  v_tx melhoraco.payment_transactions;
  v_total numeric;
  v_received numeric;
  v_remaining numeric;
  v_applied numeric;
  v_how text;
begin
  select * into v_tx from melhoraco.payment_transactions
   where id = p_tx and provider = 'infinitypay_motoboy' for update;
  if v_tx.id is null then return json_build_object('ok', false, 'status', 'not_found'); end if;
  if v_tx.status = 'paid' then return json_build_object('ok', true, 'status', 'already_paid'); end if;
  if v_tx.status <> 'pending' then return json_build_object('ok', false, 'status', v_tx.status); end if;

  perform 1 from melhoraco.quotes where id = v_tx.quote_id for update;
  v_total := round(coalesce(melhoraco.quote_total(v_tx.quote_id), 0), 2);
  v_received := melhoraco.quote_received_effective(v_tx.quote_id);
  v_remaining := case when v_total > 0 then round(v_total - v_received, 2) else v_tx.amount end;
  v_applied := least(v_tx.amount, greatest(v_remaining, 0));

  v_how := case p_capture_method when 'pix' then 'Pix' when 'credit_card' then 'Cartão' else coalesce(p_capture_method, 'InfinitePay') end;
  update melhoraco.payment_transactions set
    status = 'paid', paid_amount = v_tx.amount, transaction_nsu = p_transaction_nsu,
    invoice_slug = coalesce(p_invoice_slug, invoice_slug), capture_method = p_capture_method,
    confirmed_source = 'webhook', checked_at = now(), webhook_received_at = now(),
    metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
      'receipt_url', p_receipt_url, 'raw', p_raw,
      'applied_amount', v_applied,
      'excess_amount', round(v_tx.amount - v_applied, 2))
  where id = v_tx.id;

  if v_applied > 0 then
    insert into melhoraco.quote_payments (quote_id, user_id, kind, amount, paid_at, method, note)
    values (v_tx.quote_id, v_tx.user_id, 'saldo', v_applied, now(), 'pix_motoboy',
            'Recebido na entrega pelo link do motoboy (' || v_how || ', InfinitePay)');
  end if;

  if v_applied < v_tx.amount - 0.009 then
    insert into melhoraco.payment_events (quote_id, event, source, payload)
    values (v_tx.quote_id,
            case when v_applied > 0 then 'payment_over_total_capped' else 'payment_over_total_blocked' end,
            'webhook',
            jsonb_build_object('attempted_amount', v_tx.amount, 'applied_amount', v_applied,
                               'excess_amount', round(v_tx.amount - v_applied, 2),
                               'total', v_total, 'received_before', v_received,
                               'kind', 'motoboy', 'method', 'pix_motoboy',
                               'transaction_nsu', p_transaction_nsu, 'tx_id', v_tx.id));
  end if;

  update melhoraco.quotes set
    payment_transaction_nsu = coalesce(p_transaction_nsu, payment_transaction_nsu),
    payment_receipt_url = coalesce(p_receipt_url, payment_receipt_url),
    payment_checked_at = now(), updated_at = now()
  where id = v_tx.quote_id and payment_status = 'paid';

  v_received := melhoraco.quote_received_effective(v_tx.quote_id);
  return json_build_object(
    'ok', true,
    'status', case
                when v_applied <= 0 then 'already_received'
                when v_total > 0 and v_received >= v_total - 0.009 then 'paid'
                else 'balance_partial' end,
    'quote_id', v_tx.quote_id, 'amount', v_tx.amount,
    'applied_amount', v_applied,
    'excess_amount', round(v_tx.amount - v_applied, 2),
    'total', v_total, 'received', v_received);
end;
$$;

revoke all on function melhoraco.record_motoboy_payment(uuid, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function melhoraco.record_motoboy_payment(uuid, text, text, text, text, jsonb) to service_role;

-- Comprovante Pix: o valor confirmado também respeita o que falta do total.
-- (A trava central já garantiria; aqui o retorno/evento ficam explícitos e o
-- comprovante de pedido já quitado não gera lançamento duplicado.)
create or replace function melhoraco.decide_pix_receipt(p_id uuid, p_ok boolean)
returns text
language plpgsql
security definer
set search_path = melhoraco, public
as $$
declare
  r melhoraco.pix_receipts;
  v_total numeric;
  v_received numeric;
  v_amount numeric;
  v_attempted numeric;
  v_remaining numeric;
  v_has_payments boolean;
begin
  if not (melhoraco.is_admin() or melhoraco.is_order_editor()) then raise exception 'sem permissão'; end if;
  select * into r from melhoraco.pix_receipts where id = p_id for update;
  if r.id is null then raise exception 'comprovante não encontrado'; end if;
  if r.status <> 'pendente' then return r.status; end if;
  if p_ok then
    perform 1 from melhoraco.quotes where id = r.quote_id for update;
    v_total := round(coalesce(melhoraco.quote_total(r.quote_id), 0), 2);
    v_received := melhoraco.quote_received_effective(r.quote_id);
    v_attempted := round(coalesce(r.amount, greatest(v_total - v_received, 0)), 2);
    v_remaining := case when v_total > 0 then round(v_total - v_received, 2) else v_attempted end;
    v_amount := least(v_attempted, greatest(v_remaining, 0));
    select exists (select 1 from melhoraco.quote_payments where quote_id = r.quote_id) into v_has_payments;

    if v_attempted > v_amount + 0.009 then
      insert into melhoraco.payment_events (quote_id, event, source, payload)
      values (r.quote_id,
              case when v_amount > 0 then 'payment_over_total_capped' else 'payment_over_total_blocked' end,
              'pix_receipt',
              jsonb_build_object('receipt_id', r.id, 'attempted_amount', v_attempted,
                                 'applied_amount', v_amount,
                                 'excess_amount', round(v_attempted - v_amount, 2),
                                 'total', v_total, 'received_before', v_received, 'by', auth.uid()));
    end if;

    if v_amount > 0 and not exists (
      select 1 from melhoraco.quote_payments p
      where p.quote_id = r.quote_id
        and (p.note like '%' || r.id::text || '%'
             or (p.method ilike 'pix%' and abs(p.amount - v_attempted) < 0.01
                 and p.paid_at between r.created_at - interval '3 days' and r.created_at + interval '3 days'))
    ) then
      insert into melhoraco.quote_payments (quote_id, kind, amount, paid_at, method, note)
      values (r.quote_id,
              case when v_received + v_amount >= v_total - 0.009 then 'saldo'
                   when v_has_payments then 'parcial' else 'sinal' end,
              v_amount, now(), 'Pix', 'Comprovante de Pix ' || r.id::text);
    end if;
    v_received := melhoraco.quote_received_effective(r.quote_id);

    if v_total > 0 and v_received >= v_total - 0.009 then
      update melhoraco.quotes set
        payment_status = 'paid', payment_date = coalesce(payment_date, now()), status = 'aprovado',
        approved_at = coalesce(approved_at, now()), payment_method = 'pix', confirmed_source = 'manual',
        payment_amount = v_total, updated_at = now()
      where id = r.quote_id and coalesce(payment_status, '') <> 'paid';
    else
      update melhoraco.quotes set
        status = 'aprovado', approved_at = coalesce(approved_at, now()), updated_at = now()
      where id = r.quote_id and coalesce(status, '') <> 'aprovado';
    end if;
    insert into melhoraco.payment_events (quote_id, event, source, payload)
    values (r.quote_id, case when v_received >= v_total - 0.009 then 'payment_confirmed' else 'partial_payment_confirmed' end,
            'pix_receipt', jsonb_build_object('receipt_id', r.id, 'amount', v_amount,
                                             'attempted_amount', v_attempted,
                                             'received', v_received, 'total', v_total, 'by', auth.uid()));
  end if;
  update melhoraco.pix_receipts set status = case when p_ok then 'confirmado' else 'recusado' end,
    decided_by = auth.uid(), decided_at = now() where id = p_id;
  return case when p_ok then 'confirmado' else 'recusado' end;
end;
$$;
