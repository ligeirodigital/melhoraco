-- Página do orçamento: o cliente escolhe entrega ou retirada antes de pagar.
-- Novo parâmetro p_delivery_type ('entrega' | 'retirada'); retirada zera o frete e dispensa o endereço.
drop function if exists melhoraco.update_public_quote_checkout(uuid, text, text, text, text, text, text, text, boolean);

create or replace function melhoraco.update_public_quote_checkout(
  p_quote_id uuid, p_token text, p_cep text default null, p_street text default null, p_number text default null,
  p_neighborhood text default null, p_city text default null, p_complement text default null,
  p_installation boolean default null, p_delivery_type text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'melhoraco', 'public', 'extensions'
as $function$
declare
  c_installation_fee constant numeric := 100;
  v_token uuid;
  v_q melhoraco.quotes%rowtype;
  v_address text;
begin
  begin v_token := p_token::uuid; exception when others then
    return jsonb_build_object('ok', false, 'reason', 'invalid_token');
  end;
  select * into v_q from melhoraco.quotes where id = p_quote_id and client_view_token = v_token;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if v_q.payment_status = 'paid' or v_q.status = 'aprovado' then
    return jsonb_build_object('ok', false, 'reason', 'locked');
  end if;

  if p_delivery_type is not null then
    if p_delivery_type not in ('entrega', 'retirada') then
      return jsonb_build_object('ok', false, 'reason', 'invalid_delivery_type');
    end if;
    update melhoraco.quotes set
      delivery_type = p_delivery_type,
      delivery_required = (p_delivery_type = 'entrega'),
      delivery_fee = case when p_delivery_type = 'retirada' then 0 else delivery_fee end,
      updated_at = now()
    where id = v_q.id;
  end if;

  if nullif(trim(p_street), '') is not null then
    if nullif(trim(p_number), '') is null then
      return jsonb_build_object('ok', false, 'reason', 'missing_number');
    end if;
    v_address := concat_ws(', ',
      left(trim(p_street), 200) || ' ' || left(trim(p_number), 20),
      nullif(left(trim(p_complement), 120), ''),
      nullif(left(trim(p_neighborhood), 120), ''),
      nullif(left(trim(p_city), 120), ''),
      nullif(left(regexp_replace(coalesce(p_cep, ''), '\D', '', 'g'), 8), ''));
    update melhoraco.quotes set delivery_address = v_address, delivery_type = 'entrega', delivery_required = true, updated_at = now()
    where id = v_q.id;
    update melhoraco.clients set
      address = left(trim(p_street), 200),
      address_number = left(trim(p_number), 20),
      address_complement = nullif(left(trim(p_complement), 120), ''),
      cep = nullif(left(regexp_replace(coalesce(p_cep, ''), '\D', '', 'g'), 8), '')
    where id = v_q.client_id;
  end if;

  -- Instalação: só mexe se o orçamento não tem valor de instalação personalizado.
  if p_installation is not null and coalesce(v_q.installation_fee, 0) in (0, c_installation_fee) then
    update melhoraco.quotes
       set installation_required = p_installation,
           installation_fee = case when p_installation then c_installation_fee else 0 end,
           updated_at = now()
     where id = v_q.id;
  end if;

  return jsonb_build_object('ok', true);
end;
$function$;

grant execute on function melhoraco.update_public_quote_checkout(uuid, text, text, text, text, text, text, text, boolean, text) to anon, authenticated;
