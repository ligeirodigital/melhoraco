-- Melhorias de vendas: cobrança com link, oferta de instalação, pós-venda com indicação,
-- lembrete de link aberto e não pago, meta do mês e resumo diário.

-- ---------- Textos e chaves na tela de Automação ----------
alter table melhoraco.whatsapp_automation
  add column if not exists closing_upsell_text text not null default
    '🔧 Quer com instalação? Fica +R$100 e a gente instala no local. É só me dizer que eu ajusto.',
  add column if not exists postsale_enabled boolean not null default true,
  add column if not exists postsale_text text not null default
    E'Oi{nome}! Aqui é a Melhoraço 👋\nSeu número chegou certinho? 🙌\n\nSe puder, manda uma foto dele instalado pra gente ver como ficou 📸{avaliacao_frase}\n\nE se algum vizinho ou amigo quiser também: com o código *{cupom}* ele ganha 10% de desconto na primeira compra 🎁',
  add column if not exists review_url text,
  add column if not exists pay_reminder_enabled boolean not null default true,
  add column if not exists pay_reminder_text text not null default
    E'Oi{nome}! Vi que você abriu o link de pagamento 🙂 Ficou alguma dúvida?\nSe quiser finalizar, é por aqui (Pix na hora ou cartão em até 3x sem juros): {link}',
  add column if not exists monthly_goal numeric not null default 10000;

-- Cobrança e recuperação passam a levar o link curto de pagamento.
update melhoraco.whatsapp_automation set charge_text = replace(charge_text,
  E'Chave Pix (celular): 85992753337\n\nAssim que cair, me manda o comprovante que eu já despacho 🚚',
  E'Pague por aqui, Pix na hora ou cartão em até 3x sem juros: {link}\n\nAssim que pagar, a confirmação chega automática e eu já despacho 🚚')
where id = 1;
update melhoraco.whatsapp_automation set recovery_text = replace(recovery_text,
  E'\n\nFecho pra você?', E'{link_frase}\n\nFecho pra você?')
where id = 1 and recovery_text not like '%{link%';

-- ---------- Marcas no orçamento ----------
alter table melhoraco.quotes
  add column if not exists pos_venda_at timestamptz,
  add column if not exists postsale_sent_at timestamptz,
  add column if not exists pay_link_opened_at timestamptz,
  add column if not exists pay_reminder_sent_at timestamptz;

-- Quando o cartão entra em "Pós venda" (robô ou arrastando no CRM), marca a hora para o pós-venda.
create or replace function melhoraco.tg_quote_pos_venda() returns trigger
language plpgsql security definer set search_path = melhoraco, public as $$
begin
  if new.pipeline_stage_id is distinct from old.pipeline_stage_id and new.pos_venda_at is null
     and exists (select 1 from melhoraco.pipeline_stages s where s.id = new.pipeline_stage_id and s.name = 'Pós venda') then
    new.pos_venda_at := now();
  end if;
  return new;
end $$;
drop trigger if exists quote_pos_venda on melhoraco.quotes;
create trigger quote_pos_venda before update of pipeline_stage_id on melhoraco.quotes
  for each row execute function melhoraco.tg_quote_pos_venda();

-- Página /pagar avisa que o cliente abriu o link (para o lembrete de 2h).
create or replace function melhoraco.pay_link_opened(p_code text) returns void
language sql security definer set search_path = melhoraco, public as $$
  update melhoraco.quotes set pay_link_opened_at = now()
  where pay_code = p_code and length(p_code) = 8 and payment_status is distinct from 'paid'
    and (pay_link_opened_at is null or pay_link_opened_at < now() - interval '10 minutes');
$$;
revoke all on function melhoraco.pay_link_opened(text) from public;
grant execute on function melhoraco.pay_link_opened(text) to anon, authenticated;

-- Código de indicação do cliente (10% para quem for indicado), criado no pós-venda.
create or replace function melhoraco.ensure_referral_code(p_quote uuid) returns text
language plpgsql security definer set search_path = melhoraco, public as $$
declare
  v_client uuid; v_user uuid; v_name text; v_code text; v_base text;
begin
  select q.client_id, q.user_id, c.name into v_client, v_user, v_name
  from melhoraco.quotes q join melhoraco.clients c on c.id = q.client_id where q.id = p_quote;
  if v_client is null then return null; end if;
  select referral_code into v_code from melhoraco.referrals
    where referrer_client_id = v_client and status = 'ativo' and referred_client_id is null order by created_at desc limit 1;
  if v_code is not null then return v_code; end if;
  v_base := upper(left(regexp_replace(translate(lower(split_part(trim(coalesce(v_name, '')), ' ', 1)),
    'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z]', '', 'g'), 10));
  if v_base = '' then v_base := 'AMIGO'; end if;
  loop
    v_code := v_base || (10 + floor(random() * 90))::int;
    exit when not exists (select 1 from melhoraco.referrals where referral_code = v_code);
  end loop;
  insert into melhoraco.referrals (user_id, referrer_client_id, referral_code, discount_pct, status)
  values (v_user, v_client, v_code, 10, 'ativo');
  return v_code;
end $$;
revoke all on function melhoraco.ensure_referral_code(uuid) from public, anon, authenticated;

-- ---------- Meta do mês e resumo do dia ----------
create or replace function melhoraco.quote_total(p_quote uuid) returns numeric
language sql stable security definer set search_path = melhoraco, public as $$
  select greatest(0, b.base - case when coalesce(q.discount_type, 'fixed') = 'percent'
                                   then b.base * least(100, coalesce(q.discount_amount, 0)) / 100
                                   else coalesce(q.discount_amount, 0) end)
  from melhoraco.quotes q,
  lateral (select coalesce((select sum(coalesce(qi.quantity, 1) * coalesce(qi.unit_price, 0)) from melhoraco.quote_items qi where qi.quote_id = q.id), 0)
           + coalesce(q.delivery_fee, 0) + coalesce(q.installation_fee, 0) as base) b
  where q.id = p_quote;
$$;
revoke all on function melhoraco.quote_total(uuid) from public, anon;

create or replace function melhoraco.sales_goal_summary() returns jsonb
language plpgsql stable security definer set search_path = melhoraco, public as $$
declare
  v_today date := (now() at time zone 'America/Fortaleza')::date;
  v_month_start timestamptz := date_trunc('month', v_today)::timestamp at time zone 'America/Fortaleza';
  v_day_start timestamptz := v_today::timestamp at time zone 'America/Fortaleza';
  v jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' and not (melhoraco.is_admin() or melhoraco.is_order_editor()) then
    raise exception 'sem permissão';
  end if;
  with paid as (
    select q.id, coalesce(q.payment_date, q.final_payment_paid_at, q.created_at) as paid_at, melhoraco.quote_total(q.id) as total
    from melhoraco.quotes q
    where q.payment_status = 'paid' and coalesce(q.payment_date, q.final_payment_paid_at, q.created_at) >= v_month_start
  )
  select jsonb_build_object(
    'goal', (select monthly_goal from melhoraco.whatsapp_automation where id = 1),
    'month_revenue', coalesce((select sum(total) from paid), 0),
    'month_sales', (select count(*) from paid),
    'today_revenue', coalesce((select sum(total) from paid where paid_at >= v_day_start), 0),
    'today_sales', (select count(*) from paid where paid_at >= v_day_start),
    'today_leads', (select count(*) from melhoraco.whatsapp_leads where created_at >= v_day_start)
                   + (select count(*) from melhoraco.quiz_leads where created_at >= v_day_start),
    'today_quotes', (select count(distinct contact_phone) from melhoraco.whatsapp_messages
                     where direction = 'out' and sent_at >= v_day_start
                       and translate(lower(coalesce(body, '')), 'çã', 'ca') like '%seu orcamento melhoraco%'),
    'days_left', (date_trunc('month', v_today) + interval '1 month')::date - v_today
  ) into v;
  return v;
end $$;
revoke all on function melhoraco.sales_goal_summary() from public, anon;
grant execute on function melhoraco.sales_goal_summary() to authenticated, service_role;

-- Resumo do dia no celular dos administradores: 19h de Fortaleza (22h UTC), segunda a sábado.
select cron.schedule('melhoraco-daily-summary', '0 22 * * 1-6',
  $$select melhoraco.notify_push('daily_summary', '{}'::jsonb)$$);
