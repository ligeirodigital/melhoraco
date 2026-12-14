-- Região metropolitana inteira (19 cidades da RMF, entrega por Uber Flash): R$20 pagando no pedido,
-- R$50 pagando na entrega. A cidade sai do trecho do endereço (", Itaitinga,"), não de nome de rua.

create or replace function melhoraco.delivery_area(p_address text) returns text
language sql immutable set search_path = melhoraco, public as $$
  with parts as (
    select btrim(regexp_replace(translate(lower(p), 'áàâãéêíóôõúç', 'aaaaeeiooouc'), '\s*[-/]\s*ce$', '')) as p
    from unnest(string_to_array(coalesce(p_address, ''), ',')) as p
  )
  select case
    when exists (select 1 from parts where p = 'fortaleza') then 'fortaleza'
    when exists (select 1 from parts where p in ('caucaia','maracanau','eusebio','aquiraz','cascavel','chorozinho','guaiuba',
        'horizonte','itaitinga','maranguape','pacajus','pacatuba','paracuru','paraipaba','pindoretama',
        'sao goncalo do amarante','sao luis do curu','trairi')) then 'metro'
    -- endereço sem vírgulas (texto livre): procura o nome da cidade
    when translate(lower(coalesce(p_address, '')), 'áàâãéêíóôõúç', 'aaaaeeiooouc') ~ '(caucaia|maracanau|eusebio|aquiraz|cascavel|chorozinho|guaiuba|horizonte|itaitinga|maranguape|pacajus|pacatuba|paracuru|paraipaba|pindoretama|sao goncalo do amarante|sao luis do curu|trairi)' then 'metro'
    when lower(coalesce(p_address, '')) like '%fortaleza%' then 'fortaleza'
  end;
$$;

create or replace function melhoraco.update_public_quote_checkout(p_quote_id uuid, p_token text, p_cep text DEFAULT NULL::text, p_street text DEFAULT NULL::text, p_number text DEFAULT NULL::text, p_neighborhood text DEFAULT NULL::text, p_city text DEFAULT NULL::text, p_complement text DEFAULT NULL::text, p_installation boolean DEFAULT NULL::boolean, p_delivery_type text DEFAULT NULL::text, p_payment text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'melhoraco', 'public', 'extensions'
AS $function$
declare
  c_installation_fee constant numeric := 100;
  c_fee_pix constant numeric := 30;
  c_fee_other constant numeric := 50;
  c_metro_now constant numeric := 20;
  c_metro_later constant numeric := 50;
  v_token uuid;
  v_q melhoraco.quotes%rowtype;
  v_address text;
  v_area text;
  v_fee numeric;
  v_how text;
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
    v_area := melhoraco.delivery_area(v_q.delivery_address);
    if v_q.delivery_type = 'retirada' then
      v_fee := 0;
    elsif p_payment = 'agora' then
      v_fee := case v_area when 'fortaleza' then 0 when 'metro' then c_metro_now else coalesce(v_q.delivery_fee, 0) end;
    else
      if v_area is null then return jsonb_build_object('ok', false, 'reason', 'not_local'); end if;
      v_fee := case when v_area = 'metro' then c_metro_later when p_payment = 'entrega_pix' then c_fee_pix else c_fee_other end;
    end if;
    v_how := case when v_q.delivery_type = 'retirada' then 'na retirada'
                  when v_area = 'metro' then 'na entrega (região metropolitana, +R$50)'
                  when p_payment = 'entrega_pix' then 'na entrega, no Pix (+R$30)'
                  else 'na entrega, em dinheiro ou cartão (+R$50)' end;
    update melhoraco.quotes set
      delivery_fee = v_fee,
      delivery_value = v_fee,
      free_shipping = case when v_fee > 0 then false else free_shipping end,
      payment_method_type = case when p_payment <> 'agora' then 'avista_entrega'
                                 when payment_method_type = 'avista_entrega' then 'avista_pedido'
                                 else payment_method_type end,
      notes = case when p_payment = 'agora' then
                     case when v_area = 'metro' and v_q.delivery_type <> 'retirada' and coalesce(notes, '') not like '%região metropolitana: R$20%'
                          then coalesce(notes || E'\n', '') || 'Entrega na região metropolitana: R$20 (pagando no pedido)' else notes end
                   else coalesce(notes || E'\n', '') || 'Cliente vai pagar ' || v_how end,
      updated_at = now()
    where id = v_q.id;
    if p_payment <> 'agora' then
      perform melhoraco.notify_push('pay_on_delivery', jsonb_build_object(
        'quote_id', v_q.id,
        'name', (select c.name from melhoraco.clients c where c.id = v_q.client_id),
        'total', melhoraco.quote_total(v_q.id),
        'how', v_how));
    end if;
  end if;

  return jsonb_build_object('ok', true);
end;
$function$;
