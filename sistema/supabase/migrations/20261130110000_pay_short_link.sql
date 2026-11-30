-- Link curto de pagamento: melhoraco.vercel.app/sistema/pagar/<código>. Abre uma página da Melhoraço
-- com o resumo e o botão para o checkout da InfinitePay (Pix ou cartão).
alter table melhoraco.quotes add column if not exists pay_code text unique;

create or replace function melhoraco.ensure_pay_code(p_quote uuid) returns text
language plpgsql security definer set search_path = melhoraco, public as $$
declare
  v_code text;
  v_alphabet constant text := 'abcdefghjkmnpqrstuvwxyz23456789';
begin
  select pay_code into v_code from melhoraco.quotes where id = p_quote;
  if v_code is not null then return v_code; end if;
  loop
    select string_agg(substr(v_alphabet, 1 + (get_byte(b, i) % length(v_alphabet)), 1), '')
      into v_code from (select extensions.gen_random_bytes(8) b) r, generate_series(0, 7) i;
    begin
      update melhoraco.quotes set pay_code = v_code where id = p_quote and pay_code is null;
      exit;
    exception when unique_violation then
      -- código repetido: sorteia outro
    end;
  end loop;
  select pay_code into v_code from melhoraco.quotes where id = p_quote;
  return v_code;
end $$;
revoke all on function melhoraco.ensure_pay_code(uuid) from public, anon, authenticated;
grant execute on function melhoraco.ensure_pay_code(uuid) to service_role;

-- Dados mínimos para a página pública de pagamento (primeiro nome, itens, valor e link).
create or replace function melhoraco.public_pay_link(p_code text) returns json
language sql stable security definer set search_path = melhoraco, public as $$
  select json_build_object(
    'first_name', split_part(trim(coalesce(c.name, '')), ' ', 1),
    'paid', q.payment_status = 'paid',
    'amount', coalesce(t.amount, q.payment_amount),
    'items', coalesce((
      select json_agg(json_build_object('name', coalesce(qi.product_name, 'Item'), 'quantity', coalesce(qi.quantity, 1)) order by qi.created_at)
      from melhoraco.quote_items qi where qi.quote_id = q.id), '[]'::json),
    'checkout_url', t.checkout_url)
  from melhoraco.quotes q
  left join melhoraco.clients c on c.id = q.client_id
  left join lateral (
    select amount, coalesce(checkout_url, payment_link) checkout_url from melhoraco.payment_transactions
    where quote_id = q.id and provider = 'infinitypay' and status = 'pending'
      and coalesce((metadata->>'sandbox')::boolean, false) = false
    order by created_at desc limit 1) t on true
  where q.pay_code = p_code and length(p_code) = 8;
$$;
revoke all on function melhoraco.public_pay_link(text) from public;
grant execute on function melhoraco.public_pay_link(text) to anon, authenticated;
