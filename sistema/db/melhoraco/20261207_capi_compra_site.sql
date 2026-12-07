-- Compra (Purchase) para a API de Conversões:
-- 1) cliente que veio do site (quiz/LP) e não tem clique de anúncio do WhatsApp: a compra vai como
--    "website", com os mesmos dados do Lead (fbc/fbp/navegador/nome/CEP) e o mesmo event_id do Pixel
--    (purchase-<id>), para o Meta ligar a venda ao anúncio sem contar em dobro;
-- 2) valor: o que foi cobrado (payment_amount) e, sem ele, o total com desconto em % aplicado.
CREATE OR REPLACE FUNCTION melhoraco.tg_quote_crm()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'melhoraco', 'public'
AS $function$
declare
  v_phone text;
  v_ctwa text;
  v_value numeric;
  v_gross numeric;
  v_lead record;
begin
  if new.payment_status = 'paid' and old.payment_status is distinct from 'paid' then
    perform melhoraco.move_quote_stage(new.id, 'Pagou, aguardando envio');
    select melhoraco.wa_digits(c.phone) into v_phone from melhoraco.clients c where c.id = new.client_id;
    select l.ctwa_clid into v_ctwa from melhoraco.whatsapp_leads l
      where l.quote_id = new.id or l.client_id = new.client_id or l.contact_phone = v_phone
      order by l.created_at desc limit 1;
    select coalesce(sum(coalesce(qi.quantity, 1) * coalesce(qi.unit_price, 0)), 0)
      + case when coalesce(new.installation_required, false) then coalesce(new.installation_value, new.installation_fee, 0) else 0 end
      + case when coalesce(new.delivery_required, false) and not coalesce(new.free_shipping, false) then coalesce(new.delivery_value, new.delivery_fee, 0) else 0 end
      into v_gross from melhoraco.quote_items qi where qi.quote_id = new.id;
    v_value := case
      when coalesce(new.payment_amount, 0) > 0 then new.payment_amount
      when new.discount_type = 'percent' then round(v_gross * (1 - least(coalesce(new.discount_amount, 0), 100) / 100.0), 2)
      else v_gross - coalesce(new.discount_amount, 0) end;

    if v_phone is not null and coalesce(v_value, 0) > 0 then
      if v_ctwa is null then
        select e.user_data, e.event_source_url into v_lead
          from melhoraco.quiz_leads q
          join melhoraco.meta_events e on e.event_id = q.event_id
          where melhoraco.wa_digits(q.whatsapp) = v_phone and q.created_at > now() - interval '60 days'
          order by q.created_at desc limit 1;
      end if;
      if v_ctwa is null and v_lead.user_data is not null then
        insert into melhoraco.meta_events (event_name, event_id, quote_id, contact_phone, value, user_data, event_source_url)
        values ('Purchase', 'purchase-' || new.id, new.id, v_phone, v_value, v_lead.user_data,
                coalesce(v_lead.event_source_url, 'https://melhoraco.vercel.app'))
        on conflict (event_id) do nothing;
      else
        perform melhoraco.enqueue_meta_event('Purchase', 'purchase-' || new.id, new.id, v_phone, v_ctwa, v_value);
      end if;
    end if;
  end if;
  if new.status = 'recusado' and old.status is distinct from 'recusado' then
    perform melhoraco.move_quote_stage(new.id, 'Perdido', true);
  end if;
  if new.stage in ('entregue', 'finalizado') and old.stage is distinct from new.stage then
    perform melhoraco.move_quote_stage(new.id, 'Pós venda');
  end if;
  return new;
end;
$function$;
