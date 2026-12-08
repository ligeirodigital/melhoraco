-- 1) Prazo pelo tamanho: 15 cm → "24hrs"; 20/30 cm → "7 dias úteis".
--    Vale para todo orçamento (manual, WhatsApp, site). Prazo escrito à mão (ex.: "Sábado 14/11") não é trocado;
--    pedido aprovado ou pago também não.
create or replace function melhoraco.refresh_quote_deadline(p_quote uuid)
 returns void
 language plpgsql
 security definer
 set search_path to 'melhoraco', 'public'
as $function$
declare
  v_auto text;
begin
  select case when bool_or(product_name ~* '(^|\D)(20|30)\s*cm') then '7 dias úteis'
              when bool_or(product_name ~* '(^|\D)15\s*cm') then '24hrs' end
    into v_auto
    from melhoraco.quote_items where quote_id = p_quote;
  if v_auto is null then return; end if;
  update melhoraco.quotes set deadline = v_auto
   where id = p_quote
     and deadline is distinct from v_auto
     and coalesce(payment_status, '') <> 'paid' and coalesce(status, '') <> 'aprovado'
     and lower(trim(coalesce(deadline, ''))) in ('', '24hrs', '24h', '24 horas', '7 dias uteis', '7 dias úteis');
end $function$;

create or replace function melhoraco.tg_quote_items_deadline()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'melhoraco', 'public'
as $function$
begin
  perform melhoraco.refresh_quote_deadline(coalesce(new.quote_id, old.quote_id));
  return null;
end $function$;

drop trigger if exists quote_items_deadline on melhoraco.quote_items;
create trigger quote_items_deadline after insert or update of product_name or delete on melhoraco.quote_items
  for each row execute function melhoraco.tg_quote_items_deadline();

-- Orçamentos em aberto sem prazo (ou com prazo padrão) recebem o prazo do tamanho.
select melhoraco.refresh_quote_deadline(q.id)
  from melhoraco.quotes q
 where coalesce(q.payment_status, '') <> 'paid' and coalesce(q.status, '') not in ('aprovado', 'recusado')
   and q.created_at > now() - interval '60 days';

-- 2) Página do orçamento: o cliente troca o tamanho dos números (15, 20 ou 30 cm).
--    Troca só os itens de números de inox; acessórios ficam. Preço vem do catálogo.
create or replace function melhoraco.change_public_quote_size(p_quote_id uuid, p_token text, p_size int)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'melhoraco', 'public'
as $function$
declare
  v_token uuid;
  v_q melhoraco.quotes%rowtype;
  v_p record;
  v_n int;
  v_sum numeric;
begin
  begin v_token := p_token::uuid; exception when others then
    return jsonb_build_object('ok', false, 'reason', 'invalid_token');
  end;
  select * into v_q from melhoraco.quotes where id = p_quote_id and client_view_token = v_token;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if v_q.payment_status = 'paid' or v_q.status = 'aprovado' then
    return jsonb_build_object('ok', false, 'reason', 'locked');
  end if;
  if p_size not in (15, 20, 30) then return jsonb_build_object('ok', false, 'reason', 'invalid_size'); end if;

  select id, name, price into v_p from melhoraco.products
   where coalesce(hidden, false) = false and name ilike '%' || p_size || ' cm%' and name not ilike '%face%'
   order by sort_order nulls last limit 1;
  if v_p.id is null or coalesce(v_p.price, 0) <= 0 then return jsonb_build_object('ok', false, 'reason', 'no_product'); end if;

  update melhoraco.quote_items
     set product_id = v_p.id,
         product_name = regexp_replace(product_name, '(15|20|30)\s*cm', p_size || ' cm', 'i'),
         unit_price = v_p.price
   where quote_id = v_q.id and product_name ~* '^n[uú]meros de inox (15|20|30)\s*cm';
  get diagnostics v_n = row_count;
  if v_n = 0 then return jsonb_build_object('ok', false, 'reason', 'no_items'); end if;

  -- Código de indicação: 10% sobre os itens, recalculado com o preço novo.
  if v_q.referral_code is not null and coalesce(v_q.discount_type, 'fixed') = 'fixed' then
    select coalesce(sum(coalesce(quantity, 1) * coalesce(unit_price, 0)), 0) into v_sum from melhoraco.quote_items where quote_id = v_q.id;
    update melhoraco.quotes set discount_amount = round(v_sum * 0.10, 2) where id = v_q.id;
  end if;

  -- 20/30 cm são sob encomenda: pagamento no pedido (sem taxa de pagar na entrega).
  update melhoraco.quotes set
    delivery_fee = case when p_size <> 15 and payment_method_type = 'avista_entrega' then 0 else delivery_fee end,
    delivery_value = case when p_size <> 15 and payment_method_type = 'avista_entrega' then 0 else delivery_value end,
    payment_method_type = case when p_size <> 15 and payment_method_type = 'avista_entrega' then 'avista_pedido' else payment_method_type end,
    notes = coalesce(notes || E'\n', '') || 'Cliente trocou para ' || p_size || ' cm pela página do orçamento',
    updated_at = now()
  where id = v_q.id;

  return jsonb_build_object('ok', true, 'size', p_size);
end $function$;

grant execute on function melhoraco.change_public_quote_size(uuid, text, int) to anon, authenticated;
