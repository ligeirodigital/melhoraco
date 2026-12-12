-- Pagamento lançado no pedido (Registrar pagamento) que completa o total: o pedido passa para Pago.
-- Antes só o link/webhook e o comprovante faziam isso; o lançamento manual deixava o pedido "a receber".
create or replace function melhoraco.tg_quote_payments_settle()
returns trigger language plpgsql security definer set search_path = melhoraco, public as $$
declare v_total numeric; v_received numeric;
begin
  v_total := melhoraco.quote_total(new.quote_id);
  v_received := melhoraco.quote_received(new.quote_id);
  if v_total > 0 and v_received >= v_total - 0.009 then
    update melhoraco.quotes set payment_status = 'paid', payment_amount = v_total,
      payment_date = now(), status = 'aprovado',
      approved_at = coalesce(approved_at, now()), updated_at = now()
    where id = new.quote_id and coalesce(payment_status, '') <> 'paid';
  end if;
  return null;
end $$;

drop trigger if exists quote_payments_settle on melhoraco.quote_payments;
create trigger quote_payments_settle after insert on melhoraco.quote_payments
  for each row execute function melhoraco.tg_quote_payments_settle();
