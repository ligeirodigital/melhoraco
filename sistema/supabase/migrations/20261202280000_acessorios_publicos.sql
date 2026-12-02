-- Página do orçamento: o cliente que vai instalar sozinho adiciona acessórios (categoria "Acessórios")
-- com um toque, antes de pagar. Só para orçamento não pago e não aprovado, validando o token.

create or replace function melhoraco.get_public_accessories(p_quote_id uuid, p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'melhoraco', 'public', 'extensions'
as $function$
declare
  v_token uuid;
  v_q melhoraco.quotes%rowtype;
begin
  begin v_token := p_token::uuid; exception when others then return '[]'::jsonb; end;
  select * into v_q from melhoraco.quotes where id = p_quote_id and client_view_token = v_token;
  if not found then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', p.name, 'description', p.description, 'price', p.price, 'image_url', p.image_url,
      'in_quote', exists (select 1 from melhoraco.quote_items qi where qi.quote_id = v_q.id and qi.product_id = p.id)
    ) order by p.sort_order, p.name)
    from melhoraco.products p
    where p.user_id = v_q.user_id and p.category = 'Acessórios' and not coalesce(p.hidden, false) and p.price > 0
  ), '[]'::jsonb);
end;
$function$;

create or replace function melhoraco.toggle_public_quote_accessory(p_quote_id uuid, p_token text, p_product_id uuid, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path to 'melhoraco', 'public', 'extensions'
as $function$
declare
  v_token uuid;
  v_q melhoraco.quotes%rowtype;
  v_p melhoraco.products%rowtype;
begin
  begin v_token := p_token::uuid; exception when others then
    return jsonb_build_object('ok', false, 'reason', 'invalid_token');
  end;
  select * into v_q from melhoraco.quotes where id = p_quote_id and client_view_token = v_token;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if v_q.payment_status = 'paid' or v_q.status = 'aprovado' then
    return jsonb_build_object('ok', false, 'reason', 'locked');
  end if;
  select * into v_p from melhoraco.products
  where id = p_product_id and user_id = v_q.user_id and category = 'Acessórios' and not coalesce(hidden, false) and price > 0;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_accessory'); end if;

  if p_on then
    insert into melhoraco.quote_items (quote_id, product_id, product_name, quantity, unit_price)
    select v_q.id, v_p.id, v_p.name, 1, v_p.price
    where not exists (select 1 from melhoraco.quote_items where quote_id = v_q.id and product_id = v_p.id);
  else
    delete from melhoraco.quote_items where quote_id = v_q.id and product_id = v_p.id;
  end if;
  update melhoraco.quotes set updated_at = now() where id = v_q.id;
  return jsonb_build_object('ok', true);
end;
$function$;

revoke execute on function melhoraco.get_public_accessories(uuid, text) from public;
revoke execute on function melhoraco.toggle_public_quote_accessory(uuid, text, uuid, boolean) from public;
grant execute on function melhoraco.get_public_accessories(uuid, text) to anon, authenticated;
grant execute on function melhoraco.toggle_public_quote_accessory(uuid, text, uuid, boolean) to anon, authenticated;
