-- Melhorias de vendas 3: IA para dúvidas, orçamento de 20/30 cm, avisos de andamento do pedido,
-- sinal de 50% e funil por origem.

alter table melhoraco.whatsapp_automation
  add column if not exists ai_reply_enabled boolean not null default true,
  add column if not exists ai_knowledge text not null default
    E'Melhoraço: números de casa em inox, Fortaleza-CE. Atendimento pelo WhatsApp (85) 99275-3337.\n'
    'Preços por dígito: 15 cm R$59 (de R$90, pronta entrega em 24 horas); 20 cm R$120 e 30 cm R$180 (sob medida, 7 dias úteis).\n'
    'Cor preta: mesmo valor do inox, ferro galvanizado pintado, sob encomenda, 7 dias úteis, sem garantia contra ferrugem. O inox não enferruja.\n'
    'Pagamento: Pix ou cartão em até 3x sem juros, pelo link de pagamento. Entrega grátis em Fortaleza pagando no pedido. Pagando na entrega, o frete é à parte.\n'
    'Instalação: R$100 em Fortaleza.\n'
    'Não inventar prazos, preços ou condições que não estejam aqui.',
  add column if not exists size_quote_text text not null default
    E'Seu orçamento Melhoraço ✅\n\nCasa {numero} · {digitos} dígitos · {tamanho} inox\n\nTotal: por *{total}*\n💳 ou 3x de {parcela} sem juros no cartão\n\n🛠️ Sob medida: fica pronto em 7 dias úteis\n🚚 Entrega GRÁTIS em Fortaleza pagando no pedido\n\nPrefere Pix ou cartão?',
  add column if not exists status_notify_enabled boolean not null default true,
  add column if not exists status_paid_text text not null default
    E'Pagamento confirmado ✅ Obrigado{nome}!\nSeu pedido já está na fila de produção. Assim que sair pra entrega eu te aviso por aqui 🚚',
  add column if not exists status_production_text text not null default
    E'Oi{nome}! Seu pedido da Melhoraço está em produção 🛠️ Já já fica pronto, te aviso quando sair pra entrega.',
  add column if not exists status_delivered_text text not null default
    E'Oi{nome}! Seu pedido foi entregue ✅ Qualquer dúvida na instalação é só chamar aqui 🙌',
  add column if not exists deposit_enabled boolean not null default true,
  add column if not exists deposit_text text not null default
    E'💡 Se preferir, garante agora com 50% de sinal (*{sinal}*) e paga o resto ({restante}) na entrega: {link}';

-- Avisos de andamento: fila preenchida pelos gatilhos e enviada pela rotina de 10 em 10 minutos.
create table if not exists melhoraco.whatsapp_status_queue (
  id uuid primary key default gen_random_uuid(),
  quote_id uuid not null references melhoraco.quotes(id) on delete cascade,
  event text not null check (event in ('paid', 'production', 'delivered')),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  status text not null default 'fila' check (status in ('fila', 'enviada', 'pulada', 'falhou')),
  error text,
  unique (quote_id, event)
);
alter table melhoraco.whatsapp_status_queue enable row level security;

create or replace function melhoraco.tg_quote_status_notify() returns trigger
language plpgsql security definer set search_path = melhoraco, public as $$
begin
  if new.payment_status = 'paid' and old.payment_status is distinct from 'paid' then
    insert into melhoraco.whatsapp_status_queue (quote_id, event) values (new.id, 'paid') on conflict do nothing;
  end if;
  if new.stage = 'em_producao' and old.stage is distinct from 'em_producao' then
    insert into melhoraco.whatsapp_status_queue (quote_id, event) values (new.id, 'production') on conflict do nothing;
  end if;
  if new.stage = 'entregue' and old.stage is distinct from 'entregue' then
    insert into melhoraco.whatsapp_status_queue (quote_id, event) values (new.id, 'delivered') on conflict do nothing;
  end if;
  return new;
end $$;
drop trigger if exists quote_status_notify on melhoraco.quotes;
create trigger quote_status_notify after update of payment_status, stage on melhoraco.quotes
  for each row execute function melhoraco.tg_quote_status_notify();

-- Página /pagar mostra se o link é de sinal.
create or replace function melhoraco.public_pay_link(p_code text) returns json
language sql stable security definer set search_path = melhoraco, public as $$
  select json_build_object(
    'first_name', split_part(trim(coalesce(c.name, '')), ' ', 1),
    'paid', q.payment_status = 'paid',
    'amount', coalesce(t.amount, q.payment_amount),
    'kind', coalesce(t.kind, 'total'),
    'items', coalesce((
      select json_agg(json_build_object('name', coalesce(qi.product_name, 'Item'), 'quantity', coalesce(qi.quantity, 1)) order by qi.created_at)
      from melhoraco.quote_items qi where qi.quote_id = q.id), '[]'::json),
    'checkout_url', t.checkout_url)
  from melhoraco.quotes q
  left join melhoraco.clients c on c.id = q.client_id
  left join lateral (
    select amount, coalesce(checkout_url, payment_link) checkout_url, coalesce(metadata->>'kind', 'total') as kind
    from melhoraco.payment_transactions
    where quote_id = q.id and provider = 'infinitypay' and status = 'pending'
      and coalesce((metadata->>'sandbox')::boolean, false) = false
    order by created_at desc limit 1) t on true
  where q.pay_code = p_code and length(p_code) = 8;
$$;

-- Funil por origem e tempo de resposta (aba Resultados / painel).
create or replace function melhoraco.sales_funnel(p_days integer default 30) returns jsonb
language plpgsql stable security definer set search_path = melhoraco, public as $$
declare
  v_since timestamptz := now() - make_interval(days => greatest(p_days, 1));
  v jsonb;
begin
  if not (melhoraco.is_admin() or melhoraco.is_order_editor()) then
    raise exception 'sem permissão';
  end if;
  with q as (
    select qq.id, qq.payment_status,
      case when qq.referral_code is not null then 'Indicação'
           when qq.source = 'lp' then 'Site'
           when qq.source = 'whatsapp' and qq.lead_origin = 'Meta Ads' then 'Anúncio (WhatsApp)'
           when qq.source = 'whatsapp' then 'WhatsApp direto'
           else 'Manual / outros' end as origin,
      exists (select 1 from melhoraco.quote_items i where i.quote_id = qq.id) as quoted
    from melhoraco.quotes qq
    where qq.created_at >= v_since
  ),
  funnel as (
    select origin, count(*) as leads, count(*) filter (where quoted) as quoted,
      count(*) filter (where payment_status = 'paid') as sales,
      coalesce(sum(melhoraco.quote_total(id)) filter (where payment_status = 'paid'), 0) as revenue
    from q group by origin
  ),
  msgs as (
    select contact_phone, direction, sent_at,
      lag(direction) over (partition by contact_phone order by sent_at) as prev_dir
    from melhoraco.whatsapp_messages
    where sent_at >= v_since and contact_phone not like 'lid:%'
  ),
  starts as (
    -- Mensagem do cliente que abre uma vez (a anterior era nossa ou não havia), em horário comercial.
    select m.contact_phone, m.sent_at,
      (select min(o.sent_at) from melhoraco.whatsapp_messages o
        where o.contact_phone = m.contact_phone and o.direction = 'out' and o.sent_at > m.sent_at) as replied_at
    from msgs m
    where m.direction = 'in' and (m.prev_dir is null or m.prev_dir = 'out')
      and extract(isodow from m.sent_at at time zone 'America/Fortaleza') between 1 and 6
      and extract(hour from m.sent_at at time zone 'America/Fortaleza') between 8 and 18
  )
  select jsonb_build_object(
    'days', p_days,
    'funnel', coalesce((select jsonb_agg(to_jsonb(f) order by f.leads desc) from funnel f), '[]'::jsonb),
    'response', (select jsonb_build_object(
        'turns', count(*),
        'median_minutes', round((percentile_cont(0.5) within group (order by extract(epoch from (replied_at - sent_at)) / 60))::numeric, 1),
        'within_10_min', count(*) filter (where replied_at - sent_at <= interval '10 minutes'),
        'unanswered', count(*) filter (where replied_at is null))
      from starts)
  ) into v;
  return v;
end $$;
revoke all on function melhoraco.sales_funnel(integer) from public, anon;
grant execute on function melhoraco.sales_funnel(integer) to authenticated;
