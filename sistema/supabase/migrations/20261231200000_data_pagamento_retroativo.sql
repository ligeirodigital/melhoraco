-- Quitação pelo livro de pagamentos: payment_date passa a ser a data informada
-- no pagamento que completou o total (max(paid_at)), e não o momento do
-- lançamento. Antes, um Pix de 30/11 lançado em 30/12 jogava a venda para
-- dezembro no financeiro (caso Vanuzia Rodrigues).
create or replace function melhoraco.tg_quote_payments_settle()
returns trigger language plpgsql security definer set search_path = melhoraco, public as $$
declare v_total numeric; v_received numeric; v_paid_at timestamptz;
begin
  v_total := melhoraco.quote_total(new.quote_id);
  v_received := melhoraco.quote_received(new.quote_id);
  if v_total > 0 and v_received >= v_total - 0.009 then
    select max(paid_at) into v_paid_at from melhoraco.quote_payments where quote_id = new.quote_id;
    update melhoraco.quotes set payment_status = 'paid', payment_amount = v_total,
      payment_date = coalesce(v_paid_at, now()), status = 'aprovado',
      approved_at = coalesce(approved_at, v_paid_at, now()), updated_at = now()
    where id = new.quote_id and coalesce(payment_status, '') <> 'paid';
  end if;
  return null;
end $$;
