-- Atribuição de venda: liga cada pedido aprovado/pago à origem que trouxe o cliente.
-- Ordem das evidências (fica a mais antiga = primeiro contato, nos 120 dias antes da venda):
--   1. lead do WhatsApp (whatsapp_leads) pelo pedido, cliente ou telefone (8 últimos dígitos)
--   2. mensagem recebida vinda de anúncio (externalAdReply: ID do anúncio + ctwa_clid)
--   3. código do site "MZ-XXXXXX" escrito na conversa → clique salvo em whatsapp_clicks
-- Atribuição manual (attr_method = 'manual') nunca é sobrescrita.

-- Cliques do site: código curto + identificadores do Google + datas.
alter table melhoraco.whatsapp_clicks
  add column if not exists ref_code text,
  add column if not exists gbraid text,
  add column if not exists wbraid text,
  add column if not exists landing_url text,
  add column if not exists visitor_id text,
  add column if not exists first_seen_at timestamptz,
  add column if not exists first_touch jsonb;
create unique index if not exists whatsapp_clicks_ref_code_key on melhoraco.whatsapp_clicks (ref_code) where ref_code is not null;

alter table melhoraco.quotes
  add column if not exists attr_channel text,
  add column if not exists attr_ad_id text,
  add column if not exists attr_campaign text,
  add column if not exists attr_ctwa_clid text,
  add column if not exists attr_gclid text,
  add column if not exists attr_click_ref text,
  add column if not exists attr_touch_at timestamptz,
  add column if not exists attr_method text,
  add column if not exists attr_at timestamptz;
comment on column melhoraco.quotes.attr_method is
  'Como a origem foi achada: lead (lead do WhatsApp), conversa (mensagem vinda de anúncio), site (código MZ do site), indicacao, manual, origem_registrada (campo origem do pedido, sem prova), sem_evidencia.';

create index if not exists whatsapp_messages_phone8_idx on melhoraco.whatsapp_messages (right(contact_phone, 8), sent_at);
create index if not exists whatsapp_leads_phone8_idx on melhoraco.whatsapp_leads (right(contact_phone, 8));

create or replace function melhoraco.channel_from_click(p_source text, p_medium text, p_gclid text, p_gbraid text, p_wbraid text, p_fbclid text)
returns text language sql immutable as $$
  select case
    when coalesce(p_gclid, p_gbraid, p_wbraid) is not null or (p_source ~* 'google' and p_medium ~* 'cpc|paid|ads') then 'Google Ads'
    when p_source ~* 'meta|facebook|instagram|^fb$|^ig$' or p_fbclid is not null then 'Meta Ads'
    when p_source ~* 'google' then 'Google orgânico'
    when p_source is not null then 'Site (' || p_source || ')'
    else 'Site direto' end;
$$;

create or replace function melhoraco.find_attribution(p_quote uuid, p_client uuid, p_before timestamptz)
returns jsonb language plpgsql stable security definer set search_path = melhoraco, public as $$
declare
  v8 text; v_best jsonb; v_c jsonb; v_lead record; v_msg record; v_click record; v_ref text;
  v_from timestamptz := coalesce(p_before, now()) - interval '120 days';
  v_to timestamptz := coalesce(p_before, now()) + interval '1 day';
begin
  select right(melhoraco.wa_digits(c.phone), 8) into v8 from melhoraco.clients c where c.id = p_client;

  -- 1. lead do WhatsApp (o de anúncio vem antes; depois o mais antigo)
  select l.* into v_lead from melhoraco.whatsapp_leads l
   where (l.quote_id = p_quote or (p_client is not null and l.client_id = p_client) or (v8 is not null and right(l.contact_phone, 8) = v8))
     and l.created_at between v_from and v_to
   order by l.from_ad desc, l.created_at limit 1;
  if found then
    v_best := jsonb_build_object(
      'channel', case when v_lead.from_ad then 'Meta Ads' else 'WhatsApp direto' end,
      'ad_id', v_lead.ad_info->>'sourceId', 'campaign', v_lead.ad_info->>'title',
      'ctwa', v_lead.ctwa_clid, 'touch_at', v_lead.created_at, 'method', 'lead');
  end if;

  if v8 is not null then
    -- 2. primeira mensagem recebida vinda de anúncio
    select m.sent_at, x.ear into v_msg from melhoraco.whatsapp_messages m
      cross join lateral (select jsonb_path_query_first(m.raw, 'strict $.**.externalAdReply') ear) x
     where right(m.contact_phone, 8) = v8 and m.direction = 'in' and m.sent_at between v_from and v_to
       and m.raw::text like '%externalAdReply%' and x.ear->>'sourceType' = 'ad'
     order by m.sent_at limit 1;
    if found and (v_best is null or v_best->>'channel' <> 'Meta Ads' or (v_best->>'touch_at')::timestamptz > v_msg.sent_at) then
      v_c := jsonb_build_object('channel', 'Meta Ads', 'ad_id', v_msg.ear->>'sourceId', 'campaign', null,
        'ctwa', coalesce(v_msg.ear->>'ctwaClid', v_best->>'ctwa'), 'touch_at', v_msg.sent_at, 'method', 'conversa');
      v_best := v_c;
    end if;

    -- 3. código do site escrito na conversa
    select upper(substring(m.body from '(?i)MZ-[A-Z0-9]{6}')) into v_ref from melhoraco.whatsapp_messages m
     where right(m.contact_phone, 8) = v8 and m.direction = 'in' and m.sent_at between v_from and v_to
       and m.body ~* 'MZ-[A-Z0-9]{6}'
     order by m.sent_at limit 1;
    if v_ref is not null then
      select k.* into v_click from melhoraco.whatsapp_clicks k where k.ref_code = v_ref;
      if found and (v_best is null or (v_best->>'touch_at')::timestamptz > coalesce(v_click.first_seen_at, v_click.created_at)
                    or v_best->>'channel' = 'WhatsApp direto') then
        v_best := jsonb_build_object(
          'channel', melhoraco.channel_from_click(v_click.utm_source, v_click.utm_medium, v_click.gclid, v_click.gbraid, v_click.wbraid, v_click.fbclid),
          'ad_id', v_click.utm_content, 'campaign', v_click.utm_campaign, 'gclid', coalesce(v_click.gclid, v_click.gbraid, v_click.wbraid),
          'ref', v_ref, 'touch_at', coalesce(v_click.first_seen_at, v_click.created_at), 'method', 'site');
      end if;
    end if;
  end if;
  return v_best;
end $$;

create or replace function melhoraco.apply_attribution(q melhoraco.quotes) returns melhoraco.quotes
language plpgsql stable security definer set search_path = melhoraco, public as $$
declare a jsonb;
begin
  if q.attr_method = 'manual' then return q; end if;
  a := melhoraco.find_attribution(q.id, q.client_id, coalesce(q.approved_at, now()));
  if a is null and q.referral_code is not null then
    a := jsonb_build_object('channel', 'Indicação', 'method', 'indicacao', 'touch_at', q.created_at);
  end if;
  q.attr_at := now();
  -- Sem prova (ou só um contato que não veio de anúncio): respeita a origem já registrada no pedido.
  if (a is null or a->>'channel' = 'WhatsApp direto') and q.lead_origin is not null and q.lead_origin <> 'WhatsApp direto' then
    q.attr_method := 'origem_registrada';
    q.attr_channel := q.lead_origin;
    q.attr_touch_at := (a->>'touch_at')::timestamptz;
    return q;
  end if;
  if a is null then
    q.attr_method := 'sem_evidencia';
    q.attr_channel := 'Desconhecido';
    return q;
  end if;
  q.attr_channel := a->>'channel';
  q.attr_ad_id := a->>'ad_id';
  q.attr_campaign := a->>'campaign';
  q.attr_ctwa_clid := a->>'ctwa';
  q.attr_gclid := a->>'gclid';
  q.attr_click_ref := a->>'ref';
  q.attr_touch_at := (a->>'touch_at')::timestamptz;
  q.attr_method := a->>'method';
  if q.lead_origin is null and q.attr_channel in ('Meta Ads', 'Google Ads', 'Indicação', 'WhatsApp direto') then
    q.lead_origin := q.attr_channel;
  end if;
  return q;
end $$;

create or replace function melhoraco.tg_quote_attribution() returns trigger
language plpgsql security definer set search_path = melhoraco, public as $$
begin
  if (new.status = 'aprovado' or new.payment_status = 'paid')
     and (tg_op = 'INSERT' or new.attr_method is null or new.attr_method in ('sem_evidencia', 'origem_registrada')
          or old.client_id is distinct from new.client_id
          or old.status is distinct from new.status or old.payment_status is distinct from new.payment_status) then
    new := melhoraco.apply_attribution(new);
  end if;
  return new;
end $$;
drop trigger if exists quote_attribution on melhoraco.quotes;
create trigger quote_attribution before insert or update of status, payment_status, client_id on melhoraco.quotes
  for each row execute function melhoraco.tg_quote_attribution();

-- Correção manual pelo atendente (painel): canal + anúncio, marcada como manual.
create or replace function melhoraco.set_quote_attribution(p_quote uuid, p_channel text, p_ad_id text default null, p_campaign text default null)
returns void language plpgsql security definer set search_path = melhoraco, public as $$
begin
  if not melhoraco.is_admin() then raise exception 'sem permissão'; end if;
  if p_channel is null then
    update melhoraco.quotes set attr_method = null where id = p_quote;   -- volta para o automático
    update melhoraco.quotes q set attr_method = (melhoraco.apply_attribution(q)).attr_method where id = p_quote;
    return;
  end if;
  update melhoraco.quotes set attr_channel = p_channel, attr_ad_id = p_ad_id, attr_campaign = p_campaign,
    attr_method = 'manual', attr_at = now(), lead_origin = p_channel where id = p_quote;
end $$;
revoke all on function melhoraco.set_quote_attribution(uuid, text, text, text) from public;
grant execute on function melhoraco.set_quote_attribution(uuid, text, text, text) to authenticated;

-- Compra na Meta: usar o ctwa_clid achado pela atribuição (antes só achava se o lead estivesse ligado ao pedido).
create or replace function melhoraco.tg_quote_crm()
 returns trigger language plpgsql security definer set search_path to 'melhoraco', 'public' as $function$
declare
  v_phone text; v_ctwa text; v_value numeric; v_gross numeric; v_user_data jsonb; v_source_url text;
begin
  if new.payment_status = 'paid' and old.payment_status is distinct from 'paid' then
    perform melhoraco.move_quote_stage(new.id, 'Pagou, aguardando envio');
    select melhoraco.wa_digits(c.phone) into v_phone from melhoraco.clients c where c.id = new.client_id;
    v_ctwa := new.attr_ctwa_clid;
    if v_ctwa is null then
      select l.ctwa_clid into v_ctwa from melhoraco.whatsapp_leads l
        where l.quote_id = new.id or l.client_id = new.client_id or right(l.contact_phone, 8) = right(v_phone, 8)
        order by (l.ctwa_clid is not null) desc, l.created_at desc limit 1;
    end if;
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
        select e.user_data, e.event_source_url into v_user_data, v_source_url
          from melhoraco.quiz_leads q
          join melhoraco.meta_events e on e.event_id = q.event_id
          where melhoraco.wa_digits(q.whatsapp) = v_phone and q.created_at > now() - interval '60 days'
          order by q.created_at desc limit 1;
      end if;
      if v_ctwa is null and v_user_data is not null then
        insert into melhoraco.meta_events (event_name, event_id, quote_id, contact_phone, value, user_data, event_source_url)
        values ('Purchase', 'purchase-' || new.id, new.id, v_phone, v_value, v_user_data,
                coalesce(v_source_url, 'https://melhoraco.vercel.app'))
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

-- Corrige os pedidos aprovados/pagos dos últimos 180 dias.
update melhoraco.quotes q set
  attr_channel = a.attr_channel, attr_ad_id = a.attr_ad_id, attr_campaign = a.attr_campaign,
  attr_ctwa_clid = a.attr_ctwa_clid, attr_gclid = a.attr_gclid, attr_click_ref = a.attr_click_ref,
  attr_touch_at = a.attr_touch_at, attr_method = a.attr_method, attr_at = a.attr_at, lead_origin = a.lead_origin
from (select (melhoraco.apply_attribution(x)).* from melhoraco.quotes x
      where (x.status = 'aprovado' or x.payment_status = 'paid') and coalesce(x.approved_at, x.created_at) > now() - interval '180 days') a
where q.id = a.id;
