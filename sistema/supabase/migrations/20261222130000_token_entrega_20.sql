-- C5 (22/12/2026): link do motoboy com token de 20 caracteres para links NOVOS (antes 12).
-- Links antigos de 12 seguem válidos até vencerem (7 dias): as funções passam a aceitar de 12 a 24.
-- 20 caracteres em 31 símbolos ≈ 99 bits (antes ≈ 59 bits).
--
-- Rollback (só depois que não houver link de 20 ativo):
--   alter table melhoraco.delivery_links drop constraint delivery_links_token_check;
--   alter table melhoraco.delivery_links add constraint delivery_links_token_check check (token ~ '^[a-z0-9]{12}$');
--   e reaplicar new_delivery_token / public_delivery_link / delivery_confirm de 20261217120000_link_motoboy.sql.

alter table melhoraco.delivery_links drop constraint if exists delivery_links_token_check;
alter table melhoraco.delivery_links add constraint delivery_links_token_check check (token ~ '^[a-z0-9]{12,24}$');

create or replace function melhoraco.new_delivery_token() returns text
language sql volatile set search_path = melhoraco, public as $$
  select string_agg(substr('abcdefghjkmnpqrstuvwxyz23456789', 1 + (get_byte(b, i) % 31), 1), '')
  from (select extensions.gen_random_bytes(20) b) r, generate_series(0, 19) i;
$$;

create or replace function melhoraco.delivery_confirm(p_token text)
returns json language plpgsql security definer set search_path = melhoraco, public as $$
declare v_quote uuid; v_at timestamptz;
begin
  select quote_id into v_quote from melhoraco.delivery_links
   where token = p_token and p_token ~ '^[a-z0-9]{12,24}$' and revoked_at is null and expires_at > now();
  if v_quote is null then return json_build_object('ok', false, 'error', 'link_invalido'); end if;
  update melhoraco.quotes set delivery_confirmed_at = coalesce(delivery_confirmed_at, now()), updated_at = now()
   where id = v_quote returning delivery_confirmed_at into v_at;
  return json_build_object('ok', true, 'delivery_confirmed_at', v_at);
end $$;

create or replace function melhoraco.public_delivery_link(p_token text)
returns json language sql stable security definer set search_path = melhoraco, public as $$
  with l as (
    select * from melhoraco.delivery_links
    where token = p_token and p_token ~ '^[a-z0-9]{12,24}$'
    order by created_at desc limit 1
  ), q as (
    select q.id, q.client_id, q.delivery_address, q.payment_status, q.delivery_confirmed_at,
           melhoraco.quote_total(q.id) as total, melhoraco.quote_received(q.id) as received
    from melhoraco.quotes q join l on l.quote_id = q.id
  )
  select case
    when l.revoked_at is not null then json_build_object('status', 'revoked')
    when l.expires_at <= now() then json_build_object('status', 'expired')
    else json_build_object(
      'status', 'ok',
      'client_name', nullif(trim(coalesce(c.name, '')), ''),
      'address', coalesce(nullif(trim(q.delivery_address), ''),
                          nullif(trim(concat_ws(', ', nullif(trim(c.address), ''), nullif(trim(c.address_number), ''),
                                                nullif(trim(c.address_complement), ''), nullif(trim(c.cep), ''))), '')),
      'phone', nullif(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), ''),
      'amount', greatest(round(q.total - q.received, 2), 0),
      'paid', q.payment_status = 'paid' or (q.total > 0 and q.received >= q.total - 0.009),
      'paid_via_motoboy', exists (select 1 from melhoraco.quote_payments p where p.quote_id = q.id and p.method = 'pix_motoboy'),
      'delivery_confirmed_at', q.delivery_confirmed_at,
      'expires_at', l.expires_at,
      'checkout_url', t.checkout_url)
    end
  from l join q on true
  left join melhoraco.clients c on c.id = q.client_id
  left join lateral (
    select coalesce(checkout_url, payment_link) checkout_url
    from melhoraco.payment_transactions
    where quote_id = q.id and provider = 'infinitypay_motoboy' and status = 'pending'
      and abs(amount - (q.total - q.received)) < 0.01
    order by created_at desc limit 1) t on true;
$$;
