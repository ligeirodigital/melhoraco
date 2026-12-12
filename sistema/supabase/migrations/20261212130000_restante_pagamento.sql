-- Pagamento em partes: como o cliente vai pagar o restante, e link que cobra só o que falta.

-- Forma combinada para o restante, escolhida ao registrar um pagamento parcial.
alter table melhoraco.quotes add column if not exists remaining_method text
  check (remaining_method is null or remaining_method in ('link', 'pix', 'entrega', 'retirada', 'maquininha'));
comment on column melhoraco.quotes.remaining_method is
  'Como o cliente paga o restante depois de um pagamento parcial: link (cartão/Pix pela InfinitePay), pix, entrega, retirada, maquininha.';

-- Quanto já entrou pelos pagamentos lançados (sinal, parciais, saldo).
create or replace function melhoraco.quote_received(p_quote uuid) returns numeric
language sql stable security definer set search_path = melhoraco, public as $$
  select coalesce(round(sum(amount), 2), 0) from melhoraco.quote_payments where quote_id = p_quote;
$$;
revoke all on function melhoraco.quote_received(uuid) from public, anon;
grant execute on function melhoraco.quote_received(uuid) to authenticated, service_role;

-- Link curto (/pagar/<código>): com pagamento parcial, o valor esperado é o restante (link "saldo").
create or replace function melhoraco.public_pay_link(p_code text)
 returns json language sql stable security definer set search_path to 'melhoraco', 'public'
as $function$
  with q as (
    select q.*, melhoraco.quote_total(q.id) as total, melhoraco.quote_received(q.id) as received
    from melhoraco.quotes q
    where q.pay_code = p_code and length(p_code) = 8
  )
  select json_build_object(
    'quote_id', q.id,
    'first_name', split_part(trim(coalesce(c.name, '')), ' ', 1),
    'paid', q.payment_status = 'paid' or (q.total > 0 and q.received >= q.total),
    'amount', coalesce(t.amount, greatest(q.total - q.received, 0)),
    'kind', coalesce(t.kind, case when q.received > 0 then 'saldo' else 'total' end),
    'received', q.received,
    'needs_link', t.checkout_url is null and q.payment_status is distinct from 'paid' and q.total - q.received > 0,
    'items', coalesce((
      select json_agg(json_build_object('name', coalesce(qi.product_name, 'Item'), 'quantity', coalesce(qi.quantity, 1)) order by qi.created_at)
      from melhoraco.quote_items qi where qi.quote_id = q.id), '[]'::json),
    'checkout_url', t.checkout_url)
  from q
  left join melhoraco.clients c on c.id = q.client_id
  left join lateral (
    select amount, coalesce(checkout_url, payment_link) checkout_url, coalesce(metadata->>'kind', 'total') as kind
    from melhoraco.payment_transactions
    where quote_id = q.id and provider = 'infinitypay' and status = 'pending'
      and coalesce((metadata->>'sandbox')::boolean, false) = false
      and abs(amount - case
            when metadata->>'kind' = 'sinal' then round(q.total * 0.5, 2)
            when metadata->>'kind' = 'saldo' then q.total - q.received
            else q.total end) < 0.01
      and (coalesce(metadata->>'kind', 'total') <> 'total' or q.received = 0)
    order by created_at desc limit 1) t on true;
$function$;
