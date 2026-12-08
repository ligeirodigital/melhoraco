-- Página do orçamento: quando e como o cliente paga define a taxa de entrega.
--   Pagar agora (Pix ou cartão pelo link): entrega grátis em Fortaleza.
--   Pagar na entrega, em Fortaleza: Pix + R$30; dinheiro ou cartão + R$50.
--   Retirada: sem taxa.
-- Novo parâmetro p_payment: 'agora' | 'entrega_pix' | 'entrega_outro'.
drop function if exists melhoraco.update_public_quote_checkout(uuid, text, text, text, text, text, text, text, boolean, text);

create or replace function melhoraco.update_public_quote_checkout(
  p_quote_id uuid, p_token text, p_cep text default null, p_street text default null, p_number text default null,
  p_neighborhood text default null, p_city text default null, p_complement text default null,
  p_installation boolean default null, p_delivery_type text default null, p_payment text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'melhoraco', 'public', 'extensions'
as $function$
declare
  c_installation_fee constant numeric := 100;
  c_fee_pix constant numeric := 30;
  c_fee_other constant numeric := 50;
  v_token uuid;
  v_q melhoraco.quotes%rowtype;
  v_address text;
  v_local boolean;
  v_fee numeric;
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
      delivery_value = case when p_delivery_type = 'retirada' then 0 else delivery_value end,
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

  if p_installation is not null and coalesce(v_q.installation_fee, 0) in (0, c_installation_fee) then
    update melhoraco.quotes
       set installation_required = p_installation,
           installation_fee = case when p_installation then c_installation_fee else 0 end,
           updated_at = now()
     where id = v_q.id;
  end if;

  if p_payment is not null then
    if p_payment not in ('agora', 'entrega_pix', 'entrega_outro') then
      return jsonb_build_object('ok', false, 'reason', 'invalid_payment');
    end if;
    select * into v_q from melhoraco.quotes where id = v_q.id;
    v_local := v_q.delivery_address ilike '%fortaleza%';
    if v_q.delivery_type = 'retirada' then
      v_fee := 0;
    elsif p_payment = 'agora' then
      -- Fora de Fortaleza o frete (Correios) continua o que a equipe calculou.
      v_fee := case when v_local then 0 else coalesce(v_q.delivery_fee, 0) end;
    else
      if not coalesce(v_local, false) then return jsonb_build_object('ok', false, 'reason', 'not_local'); end if;
      v_fee := case when p_payment = 'entrega_pix' then c_fee_pix else c_fee_other end;
    end if;
    update melhoraco.quotes set
      delivery_fee = v_fee,
      delivery_value = v_fee,
      free_shipping = case when v_fee > 0 then false else free_shipping end,
      payment_method_type = case when p_payment <> 'agora' then 'avista_entrega'
                                 when payment_method_type = 'avista_entrega' then 'avista_pedido'
                                 else payment_method_type end,
      notes = case when p_payment = 'agora' then notes
                   else coalesce(notes || E'\n', '') || 'Cliente vai pagar na ' ||
                        case when v_q.delivery_type = 'retirada' then 'retirada'
                             else 'entrega: ' || case when p_payment = 'entrega_pix' then 'Pix (+R$30)' else 'dinheiro ou cartão (+R$50)' end end
              end,
      updated_at = now()
    where id = v_q.id;
  end if;

  return jsonb_build_object('ok', true);
end;
$function$;

grant execute on function melhoraco.update_public_quote_checkout(uuid, text, text, text, text, text, text, text, boolean, text, text) to anon, authenticated;
