-- Automação no formato do roteiro /interno: abertura automática e duas sequências de follow-up
-- (A = não respondeu à abertura; B = recebeu o orçamento e sumiu), 3 mensagens cada.

alter table melhoraco.whatsapp_automation
  drop column if exists followup1_text,
  drop column if exists followup2_text,
  drop column if exists followup1_hours,
  drop column if exists followup2_hours,
  add column if not exists opening_media_url text,
  add column if not exists a1_minutes integer not null default 30 check (a1_minutes between 5 and 1440),
  add column if not exists a1_text text not null default 'Oi! É só me mandar o número da casa (ex.: *245*) que eu calculo na hora 😊',
  add column if not exists a2_media_url text,
  add column if not exists a2_text text not null default
'Bom dia! Olha como ficou numa fachada que entregamos essa semana 👆

Pronta entrega em 24 horas e frete grátis em Fortaleza.
Qual o número da sua casa?',
  add column if not exists a3_hours integer not null default 48 check (a3_hours between 1 and 336),
  add column if not exists a3_text text not null default
'Vou encerrar seu atendimento por aqui pra não te incomodar 🙏

Se ainda quiser, é só responder com o número da casa que eu garanto o preço de R$59 por dígito pra você.',
  add column if not exists b1_minutes integer not null default 60 check (b1_minutes between 5 and 1440),
  add column if not exists b1_text text not null default 'Conseguiu ver o orçamento? Deixei os seus separados no preço promocional 😉',
  add column if not exists b2_text text not null default
'Bom dia! Ainda dá tempo de garantir o seu por {total} (economia de {economia}).
Dá pra parcelar em 3x de {parcela} sem juros.

Fecho pra você?',
  add column if not exists b3_hours integer not null default 48 check (b3_hours between 1 and 336),
  add column if not exists b3_text text not null default
'Última chamada 🔔
Vou liberar os números que separei pra você. Se ainda quiser, é só mandar *QUERO* que eu fecho no mesmo valor.';

update melhoraco.whatsapp_automation set auto_reply_text =
'Oi! Aqui é a Melhoraço 👋
Números residenciais em inox: não enferrujam e não desbotam no sol de Fortaleza.

🔥 15cm de R$90 por R$59 o dígito
🚚 Entrega grátis em Fortaleza, em 24 horas

Me manda o número da sua casa que eu já te passo o valor fechado 👇'
where id = 1 and auto_reply_text like 'Oi{nome}! 👋 Aqui é da *Melhoraço*%';

alter table melhoraco.whatsapp_leads
  drop column if exists followup1_at,
  drop column if exists followup2_at,
  add column if not exists followup_seq text check (followup_seq in ('abertura', 'orcamento')),
  add column if not exists followup_step integer not null default 0,
  add column if not exists followup_last_at timestamptz;

create or replace function melhoraco.whatsapp_action_list()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'melhoraco', 'public'
as $$
declare
  v jsonb;
begin
  if not (melhoraco.is_admin() or melhoraco.is_order_editor()) then
    raise exception 'sem permissão';
  end if;

  with last_msg as (
    select distinct on (contact_phone) contact_phone, direction, body, sent_at
    from melhoraco.whatsapp_messages
    where sent_at is not null and contact_phone is not null and contact_phone not like 'lid:%'
    order by contact_phone, sent_at desc
  ),
  names as (
    select distinct on (contact_phone) contact_phone, contact_name
    from melhoraco.whatsapp_messages
    where direction = 'in' and contact_name is not null
    order by contact_phone, sent_at desc
  ),
  awaiting as (
    select l.contact_phone as phone, n.contact_name as name, l.body, l.sent_at
    from last_msg l left join names n using (contact_phone)
    where l.direction = 'in' and l.sent_at > now() - interval '7 days'
    order by l.sent_at
    limit 50
  ),
  cold as (
    select l.contact_phone as phone, coalesce(wl.contact_name, n.contact_name) as name, l.body, l.sent_at,
           wl.followup_seq, wl.followup_step, wl.quote_id
    from melhoraco.whatsapp_leads wl
    join last_msg l on l.contact_phone = wl.contact_phone
    left join names n on n.contact_phone = wl.contact_phone
    left join melhoraco.quotes q on q.id = wl.quote_id
    where l.direction = 'out'
      and l.sent_at < now() - interval '24 hours'
      and l.sent_at > now() - interval '14 days'
      and coalesce(q.status, 'pendente') = 'pendente'
      and coalesce(wl.stop_reason, '') not in ('cliente pediu para parar')
    order by l.sent_at
    limit 50
  ),
  unpaid as (
    select q.id as quote_id, c.name, c.phone, q.approved_at, q.created_at,
           coalesce(q.remaining_balance,
             (select sum(coalesce(qi.quantity, 1) * coalesce(qi.unit_price, 0)) from melhoraco.quote_items qi where qi.quote_id = q.id)
             + case when coalesce(q.installation_required, false) then coalesce(q.installation_value, q.installation_fee, 0) else 0 end
             + case when coalesce(q.delivery_required, false) then coalesce(q.delivery_value, q.delivery_fee, 0) else 0 end
             - coalesce(q.discount_amount, 0)) as amount
    from melhoraco.quotes q
    join melhoraco.clients c on c.id = q.client_id
    where q.status = 'aprovado'
      and coalesce(q.payment_status, 'pending') <> 'paid'
      and not exists (select 1 from melhoraco.quote_payments p where p.quote_id = q.id)
      and q.created_at > now() - interval '90 days'
    order by coalesce(q.approved_at, q.created_at)
    limit 50
  )
  select jsonb_build_object(
    'awaiting', coalesce((select jsonb_agg(to_jsonb(a)) from awaiting a), '[]'::jsonb),
    'cold', coalesce((select jsonb_agg(to_jsonb(c)) from cold c), '[]'::jsonb),
    'unpaid', coalesce((select jsonb_agg(to_jsonb(u)) from unpaid u), '[]'::jsonb)
  ) into v;
  return v;
end;
$$;
