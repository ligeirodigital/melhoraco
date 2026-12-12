-- Confirmar comprovante de Pix marcava o pedido inteiro como pago, mesmo com valor menor que o total
-- (caso Maria Goretti: comprovante de R$100 num pedido de R$310). Agora o comprovante vira um
-- pagamento lançado no pedido; o pedido só fica "Pago" quando o recebido cobre o total.
create or replace function melhoraco.decide_pix_receipt(p_id uuid, p_ok boolean)
 returns text language plpgsql security definer set search_path to 'melhoraco', 'public'
as $function$
declare
  r melhoraco.pix_receipts;
  v_total numeric;
  v_received numeric;
  v_amount numeric;
  v_has_payments boolean;
begin
  if not (melhoraco.is_admin() or melhoraco.is_order_editor()) then raise exception 'sem permissão'; end if;
  select * into r from melhoraco.pix_receipts where id = p_id for update;
  if r.id is null then raise exception 'comprovante não encontrado'; end if;
  if r.status <> 'pendente' then return r.status; end if;
  if p_ok then
    v_total := melhoraco.quote_total(r.quote_id);
    v_received := melhoraco.quote_received(r.quote_id);
    v_amount := round(coalesce(r.amount, greatest(v_total - v_received, 0)), 2);
    select exists (select 1 from melhoraco.quote_payments where quote_id = r.quote_id) into v_has_payments;

    -- Lança o valor do comprovante, a menos que o mesmo Pix já tenha sido lançado à mão
    -- (mesmo valor, forma Pix, nos 3 dias antes ou depois do comprovante).
    if v_amount > 0 and not exists (
      select 1 from melhoraco.quote_payments p
      where p.quote_id = r.quote_id
        and (p.note like '%' || r.id::text || '%'
             or (p.method ilike 'pix%' and abs(p.amount - v_amount) < 0.01
                 and p.paid_at between r.created_at - interval '3 days' and r.created_at + interval '3 days'))
    ) then
      insert into melhoraco.quote_payments (quote_id, kind, amount, paid_at, method, note)
      values (r.quote_id,
              case when v_received + v_amount >= v_total - 0.009 then 'saldo'
                   when v_has_payments then 'parcial' else 'sinal' end,
              v_amount, now(), 'Pix', 'Comprovante de Pix ' || r.id::text);
      v_received := melhoraco.quote_received(r.quote_id);
    end if;

    if v_total > 0 and v_received >= v_total - 0.009 then
      update melhoraco.quotes set
        payment_status = 'paid', payment_date = coalesce(payment_date, now()), status = 'aprovado',
        approved_at = coalesce(approved_at, now()), payment_method = 'pix', confirmed_source = 'manual',
        payment_amount = v_total, updated_at = now()
      where id = r.quote_id and coalesce(payment_status, '') <> 'paid';
    else
      -- Pagamento parcial: o pedido fica aprovado, ainda com valor a receber.
      update melhoraco.quotes set
        status = 'aprovado', approved_at = coalesce(approved_at, now()), updated_at = now()
      where id = r.quote_id and coalesce(status, '') <> 'aprovado';
    end if;
    insert into melhoraco.payment_events (quote_id, event, source, payload)
    values (r.quote_id, case when v_received >= v_total - 0.009 then 'payment_confirmed' else 'partial_payment_confirmed' end,
            'pix_receipt', jsonb_build_object('receipt_id', r.id, 'amount', v_amount, 'received', v_received, 'total', v_total, 'by', auth.uid()));
  end if;
  update melhoraco.pix_receipts set status = case when p_ok then 'confirmado' else 'recusado' end,
    decided_by = auth.uid(), decided_at = now() where id = p_id;
  return case when p_ok then 'confirmado' else 'recusado' end;
end;
$function$;
