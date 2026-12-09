-- Otimizações de 09/12.

-- (4) Frete grátis: mesma regra da página (computeQuoteTotals) no total do banco, que passa a ser usado
--     também pelo link de pagamento. Marcado "frete grátis" = entrega R$0, mesmo com taxa preenchida.
create or replace function melhoraco.quote_total(p_quote uuid)
 returns numeric
 language sql
 stable security definer
 set search_path to 'melhoraco', 'public'
as $function$
  select greatest(0, b.base - case when coalesce(q.discount_type, 'fixed') = 'percent'
                                   then b.base * least(100, coalesce(q.discount_amount, 0)) / 100
                                   else coalesce(q.discount_amount, 0) end)
  from melhoraco.quotes q,
  lateral (select coalesce((select sum(coalesce(qi.quantity, 1) * coalesce(qi.unit_price, 0)) from melhoraco.quote_items qi where qi.quote_id = q.id), 0)
           + case when coalesce(q.free_shipping, false) then 0 else coalesce(q.delivery_fee, 0) end
           + coalesce(q.installation_fee, 0) as base) b
  where q.id = p_quote;
$function$;

-- (2) Link curto da página do orçamento: /sistema/o/<código> (mesmo código do /pagar).
create or replace function melhoraco.quote_page_url(p_quote uuid)
 returns text
 language sql
 security definer
 set search_path to 'melhoraco', 'public'
as $function$
  select 'https://melhoraco.vercel.app/sistema/o/' || melhoraco.ensure_pay_code(p_quote);
$function$;
revoke execute on function melhoraco.quote_page_url(uuid) from public, anon, authenticated;

create or replace function melhoraco.public_quote_slug(p_code text)
 returns text
 language sql
 stable security definer
 set search_path to 'melhoraco', 'public'
as $function$
  select 'q_' || id || '_' || client_view_token from melhoraco.quotes
   where pay_code = lower(trim(p_code)) and client_view_token is not null limit 1;
$function$;
grant execute on function melhoraco.public_quote_slug(text) to anon, authenticated;

-- (5) Medição: quantas vezes o cliente abriu a página do orçamento.
alter table melhoraco.quotes add column if not exists page_opened_at timestamptz;
alter table melhoraco.quotes add column if not exists page_open_count int not null default 0;

create or replace function melhoraco.public_quote_opened(p_quote_id uuid, p_token text)
 returns void
 language plpgsql
 security definer
 set search_path to 'melhoraco', 'public'
as $function$
declare v_token uuid;
begin
  begin v_token := p_token::uuid; exception when others then return; end;
  update melhoraco.quotes
     set page_open_count = page_open_count + 1, page_opened_at = coalesce(page_opened_at, now())
   where id = p_quote_id and client_view_token = v_token;
end $function$;
grant execute on function melhoraco.public_quote_opened(uuid, text) to anon, authenticated;

-- Funil do link por semana (segunda a domingo, horário de Fortaleza).
create or replace view melhoraco.v_funil_link as
with q as (
  select q.id, q.created_at, q.page_opened_at, q.payment_status, q.payment_method, q.payment_method_type, q.status,
         exists (select 1 from melhoraco.whatsapp_messages m
                  where m.raw->>'quote_id' = q.id::text and m.raw->>'automation' = 'manual_quote'
                     or (m.raw->>'link' = 'true' and m.contact_phone in (select l.contact_phone from melhoraco.whatsapp_leads l where l.quote_id = q.id))) as link_enviado
  from melhoraco.quotes q
  where q.created_at > now() - interval '120 days'
)
select date_trunc('week', created_at at time zone 'America/Fortaleza')::date as semana,
       count(*) filter (where link_enviado) as links_enviados,
       count(*) filter (where link_enviado and page_opened_at is not null) as abriram,
       count(*) filter (where link_enviado and payment_status = 'paid' and payment_method = 'infinitypay') as pagaram_online,
       count(*) filter (where link_enviado and payment_method_type = 'avista_entrega' and status = 'aprovado') as pagar_na_entrega
from q group by 1 order by 1 desc;
revoke all on melhoraco.v_funil_link from anon;

-- (3) Página do orçamento: aviso no celular quando o cliente escolhe pagar na entrega/retirada.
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
    -- (3) Aviso no celular da equipe: cliente escolheu pagar na entrega/retirada (já separar e saber quanto cobrar).
    if p_payment <> 'agora' then
      perform melhoraco.notify_push('pay_on_delivery', jsonb_build_object(
        'quote_id', v_q.id,
        'name', (select c.name from melhoraco.clients c where c.id = v_q.client_id),
        'total', melhoraco.quote_total(v_q.id),
        'how', case when v_q.delivery_type = 'retirada' then 'na retirada'
                    when p_payment = 'entrega_pix' then 'na entrega, no Pix (+R$30)'
                    else 'na entrega, em dinheiro ou cartão (+R$50)' end));
    end if;
  end if;

  return jsonb_build_object('ok', true);
end;
$function$;

