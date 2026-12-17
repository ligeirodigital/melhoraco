-- Link do motoboy (/entrega/<token>): o motoboy abre sem login, mostra o QR do checkout da InfinitePay
-- com o saldo do pedido, o cliente paga e o pedido baixa sozinho como "pix_motoboy".
-- Token próprio por pedido (separado do pay_code do cliente), vale 7 dias e pode ser revogado.

create table if not exists melhoraco.delivery_links (
  id uuid primary key default gen_random_uuid(),
  quote_id uuid not null references melhoraco.quotes(id) on delete cascade,
  user_id uuid not null,
  token text not null unique check (token ~ '^[a-z0-9]{12}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  revoked_at timestamptz,
  created_by uuid default auth.uid()
);
create index if not exists delivery_links_quote_idx on melhoraco.delivery_links (quote_id, created_at desc);
comment on table melhoraco.delivery_links is
  'Links do motoboy (/entrega/<token>): um token por pedido, 7 dias de validade, revogável. Acesso público só pelas funções public_delivery_link e delivery_confirm.';

-- Quem enxerga o pedido (pelas regras de acesso de quotes) enxerga e gera o link dele.
alter table melhoraco.delivery_links enable row level security;
drop policy if exists "Delivery links follow quote visibility" on melhoraco.delivery_links;
create policy "Delivery links follow quote visibility" on melhoraco.delivery_links
  for all to authenticated
  using (exists (select 1 from melhoraco.quotes q where q.id = delivery_links.quote_id))
  with check (exists (select 1 from melhoraco.quotes q where q.id = delivery_links.quote_id));
grant select, insert, update on melhoraco.delivery_links to authenticated;
grant all on melhoraco.delivery_links to service_role;

-- Uma cobrança pendente do motoboy por identificador: tocar de novo em "Gerar QR" não duplica.
create unique index if not exists payment_transactions_motoboy_pending_uniq
  on melhoraco.payment_transactions (order_nsu)
  where provider = 'infinitypay_motoboy' and status = 'pending';

-- Token aleatório de 12 caracteres (sem letras/números parecidos).
create or replace function melhoraco.new_delivery_token() returns text
language sql volatile set search_path = melhoraco, public as $$
  select string_agg(substr('abcdefghjkmnpqrstuvwxyz23456789', 1 + (get_byte(b, i) % 31), 1), '')
  from (select extensions.gen_random_bytes(12) b) r, generate_series(0, 11) i;
$$;
revoke all on function melhoraco.new_delivery_token() from public, anon;
grant execute on function melhoraco.new_delivery_token() to authenticated, service_role;

-- Link ativo do pedido (cria um novo se não houver ou se venceu/foi revogado). SECURITY INVOKER:
-- as regras de acesso de quotes decidem quem pode.
create or replace function melhoraco.ensure_delivery_link(p_quote uuid)
returns json language plpgsql security invoker set search_path = melhoraco, public as $$
declare v_link melhoraco.delivery_links; v_user uuid;
begin
  select user_id into v_user from melhoraco.quotes where id = p_quote;
  if v_user is null then raise exception 'Pedido não encontrado.'; end if;
  select * into v_link from melhoraco.delivery_links
   where quote_id = p_quote and revoked_at is null and expires_at > now() + interval '1 day'
   order by created_at desc limit 1;
  if v_link.id is null then
    loop
      begin
        insert into melhoraco.delivery_links (quote_id, user_id, token)
        values (p_quote, v_user, melhoraco.new_delivery_token()) returning * into v_link;
        exit;
      exception when unique_violation then
        -- token repetido: sorteia outro
      end;
    end loop;
  end if;
  return json_build_object('token', v_link.token, 'expires_at', v_link.expires_at);
end $$;
revoke all on function melhoraco.ensure_delivery_link(uuid) from public, anon;
grant execute on function melhoraco.ensure_delivery_link(uuid) to authenticated;

create or replace function melhoraco.revoke_delivery_links(p_quote uuid)
returns integer language sql security invoker set search_path = melhoraco, public as $$
  with r as (update melhoraco.delivery_links set revoked_at = now()
             where quote_id = p_quote and revoked_at is null returning 1)
  select count(*)::int from r;
$$;
revoke all on function melhoraco.revoke_delivery_links(uuid) from public, anon;
grant execute on function melhoraco.revoke_delivery_links(uuid) to authenticated;

-- Página pública do motoboy. Só: cliente, endereço, telefone, valor a receber e status.
-- Token vencido/revogado devolve só o status (nada do cliente).
create or replace function melhoraco.public_delivery_link(p_token text)
returns json language sql stable security definer set search_path = melhoraco, public as $$
  with l as (
    select * from melhoraco.delivery_links
    where token = p_token and p_token ~ '^[a-z0-9]{12}$'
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
revoke all on function melhoraco.public_delivery_link(text) from public;
grant execute on function melhoraco.public_delivery_link(text) to anon, authenticated, service_role;

-- "Confirmar entrega" na página do motoboy (token válido). Não sobrescreve uma confirmação anterior.
create or replace function melhoraco.delivery_confirm(p_token text)
returns json language plpgsql security definer set search_path = melhoraco, public as $$
declare v_quote uuid; v_at timestamptz;
begin
  select quote_id into v_quote from melhoraco.delivery_links
   where token = p_token and p_token ~ '^[a-z0-9]{12}$' and revoked_at is null and expires_at > now();
  if v_quote is null then return json_build_object('ok', false, 'error', 'link_invalido'); end if;
  update melhoraco.quotes set delivery_confirmed_at = coalesce(delivery_confirmed_at, now()), updated_at = now()
   where id = v_quote returning delivery_confirmed_at into v_at;
  return json_build_object('ok', true, 'delivery_confirmed_at', v_at);
end $$;
revoke all on function melhoraco.delivery_confirm(text) from public;
grant execute on function melhoraco.delivery_confirm(text) to anon, authenticated;

-- Baixa do pagamento do motoboy, chamada só pelo webhook (service_role) depois da reconsulta à InfinitePay.
-- Trava a cobrança: webhook repetido não lança duas vezes. O gatilho de quote_payments quita o pedido
-- quando o recebido completa o total.
create or replace function melhoraco.record_motoboy_payment(
  p_tx uuid, p_transaction_nsu text, p_invoice_slug text, p_capture_method text, p_receipt_url text, p_raw jsonb)
returns json language plpgsql security definer set search_path = melhoraco, public as $$
declare v_tx melhoraco.payment_transactions; v_total numeric; v_received numeric; v_how text;
begin
  select * into v_tx from melhoraco.payment_transactions
   where id = p_tx and provider = 'infinitypay_motoboy' for update;
  if v_tx.id is null then return json_build_object('ok', false, 'status', 'not_found'); end if;
  if v_tx.status = 'paid' then return json_build_object('ok', true, 'status', 'already_paid'); end if;
  if v_tx.status <> 'pending' then return json_build_object('ok', false, 'status', v_tx.status); end if;

  v_how := case p_capture_method when 'pix' then 'Pix' when 'credit_card' then 'Cartão' else coalesce(p_capture_method, 'InfinitePay') end;
  update melhoraco.payment_transactions set
    status = 'paid', paid_amount = v_tx.amount, transaction_nsu = p_transaction_nsu,
    invoice_slug = coalesce(p_invoice_slug, invoice_slug), capture_method = p_capture_method,
    confirmed_source = 'webhook', checked_at = now(), webhook_received_at = now(),
    metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('receipt_url', p_receipt_url, 'raw', p_raw)
  where id = v_tx.id;

  insert into melhoraco.quote_payments (quote_id, user_id, kind, amount, paid_at, method, note)
  values (v_tx.quote_id, v_tx.user_id, 'saldo', v_tx.amount, now(), 'pix_motoboy',
          'Recebido na entrega pelo link do motoboy (' || v_how || ', InfinitePay)');

  update melhoraco.quotes set
    payment_transaction_nsu = coalesce(p_transaction_nsu, payment_transaction_nsu),
    payment_receipt_url = coalesce(p_receipt_url, payment_receipt_url),
    payment_checked_at = now(), updated_at = now()
  where id = v_tx.quote_id and payment_status = 'paid';

  v_total := melhoraco.quote_total(v_tx.quote_id);
  v_received := melhoraco.quote_received(v_tx.quote_id);
  return json_build_object('ok', true, 'status', case when v_total > 0 and v_received >= v_total - 0.009 then 'paid' else 'balance_partial' end,
                           'quote_id', v_tx.quote_id, 'amount', v_tx.amount);
end $$;
revoke all on function melhoraco.record_motoboy_payment(uuid, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function melhoraco.record_motoboy_payment(uuid, text, text, text, text, jsonb) to service_role;
