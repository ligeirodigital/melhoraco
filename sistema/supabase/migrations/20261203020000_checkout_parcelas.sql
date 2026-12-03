-- Checkout de parcelas: link para o cliente pagar as parcelas do boleto em aberto (Pix ou cartão pela InfinitePay).
-- A página pública /parcelas/<código> usa o mesmo código curto do link de pagamento (quotes.pay_code).

-- Código curto do pedido para a tela de Cobranças (só quem administra pedidos).
create or replace function melhoraco.installments_pay_code(p_quote uuid) returns text
language plpgsql security definer set search_path = melhoraco, public as $$
begin
  if not (melhoraco.is_admin() or melhoraco.is_order_editor()) then
    raise exception 'sem permissão';
  end if;
  return melhoraco.ensure_pay_code(p_quote);
end;
$$;
revoke all on function melhoraco.installments_pay_code(uuid) from public, anon;
grant execute on function melhoraco.installments_pay_code(uuid) to authenticated;

-- Dados mínimos para a página pública: primeiro nome e as parcelas (sem telefone, endereço ou itens).
create or replace function melhoraco.public_installments(p_code text) returns json
language sql stable security definer set search_path = melhoraco, public as $$
  select json_build_object(
    'first_name', split_part(trim(coalesce(c.name, '')), ' ', 1),
    'installments', coalesce((
      select json_agg(json_build_object(
          'id', cf.id,
          'number', cf.installment_number,
          'total', cf.total_installments,
          'amount', cf.amount,
          'due_date', coalesce(cf.due_date, cf.transaction_date),
          'paid', cf.status = 'pago',
          'paid_at', cf.paid_at)
        order by cf.installment_number)
      from melhoraco.cash_flow_transactions cf
      where cf.quote_id = q.id and cf.type = 'income' and cf.installment_number is not null), '[]'::json))
  from melhoraco.quotes q
  left join melhoraco.clients c on c.id = q.client_id
  where q.pay_code = p_code and length(p_code) = 8;
$$;
revoke all on function melhoraco.public_installments(text) from public;
grant execute on function melhoraco.public_installments(text) to anon, authenticated;
