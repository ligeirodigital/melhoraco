-- Link curto de pagamento (/pagar) só usa um checkout cujo valor bate com o total ATUAL do orçamento
-- (ou com 50% dele, no caso do sinal). Se o orçamento mudou depois que o link foi gerado, devolve
-- needs_link = true e a página gera um checkout novo com o valor certo.
create or replace function melhoraco.public_pay_link(p_code text)
returns json
language sql
stable security definer
set search_path to 'melhoraco', 'public'
as $function$
  with q as (
    select q.*, melhoraco.quote_total(q.id) as total
    from melhoraco.quotes q
    where q.pay_code = p_code and length(p_code) = 8
  )
  select json_build_object(
    'quote_id', q.id,
    'first_name', split_part(trim(coalesce(c.name, '')), ' ', 1),
    'paid', q.payment_status = 'paid',
    'amount', coalesce(t.amount, q.total),
    'kind', coalesce(t.kind, 'total'),
    'needs_link', t.checkout_url is null and q.payment_status is distinct from 'paid' and q.total > 0,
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
      and abs(amount - case when metadata->>'kind' = 'sinal' then round(q.total * 0.5, 2) else q.total end) < 0.01
    order by created_at desc limit 1) t on true;
$function$;

-- Checkouts antigos com valor diferente do orçamento atual deixam de valer.
update melhoraco.payment_transactions t set status = 'replaced'
from melhoraco.quotes q
where t.quote_id = q.id and t.provider = 'infinitypay' and t.status = 'pending'
  and q.payment_status is distinct from 'paid'
  and abs(t.amount - case when t.metadata->>'kind' = 'sinal' then round(melhoraco.quote_total(q.id) * 0.5, 2)
                          else melhoraco.quote_total(q.id) end) >= 0.01;
