-- Investimento em anúncios por dia e por anúncio (Meta automático; Google lançado no painel)
-- e configurações do painel de resultados (custos, imposto, metas), todas editáveis.

create table if not exists melhoraco.ad_spend_daily (
  id uuid primary key default gen_random_uuid(),
  day date not null,
  channel text not null check (channel in ('meta', 'google_search', 'google_pmax', 'outro')),
  campaign_id text,
  campaign_name text,
  ad_id text not null default '',          -- '' = total do dia do canal (ex.: Google lançado à mão)
  ad_name text,
  spend numeric(12,2) not null default 0,  -- valor da plataforma, SEM imposto
  conversations int,
  impressions int,
  clicks int,
  source text not null default 'meta_api', -- meta_api | manual
  updated_at timestamptz not null default now(),
  unique (day, channel, ad_id)
);
create index if not exists ad_spend_daily_day_idx on melhoraco.ad_spend_daily (day);
alter table melhoraco.ad_spend_daily enable row level security;
drop policy if exists "admin gerencia investimento diário" on melhoraco.ad_spend_daily;
create policy "admin gerencia investimento diário" on melhoraco.ad_spend_daily for all to authenticated
  using (melhoraco.is_admin()) with check (melhoraco.is_admin());

create table if not exists melhoraco.marketing_settings (
  id int primary key default 1 check (id = 1),
  meta_tax_pct numeric not null default 12.15,      -- imposto cobrado pela Meta sobre o gasto
  google_tax_pct numeric not null default 0,
  monthly_budget_total numeric not null default 1500, -- teto mensal JÁ com imposto
  google_daily_budget numeric not null default 10,
  unit_price numeric not null default 59,
  unit_cost numeric not null default 25,              -- fabricação por número
  unit_delivery numeric not null default 3,
  unit_card_fee numeric not null default 2,
  fixed_costs_month numeric not null default 3500,
  weekly_revenue_goal numeric not null default 2000,
  weekly_units_goal int not null default 35,
  updated_at timestamptz not null default now()
);
insert into melhoraco.marketing_settings (id) values (1) on conflict do nothing;
alter table melhoraco.marketing_settings enable row level security;
drop policy if exists "admin gerencia config de marketing" on melhoraco.marketing_settings;
create policy "admin gerencia config de marketing" on melhoraco.marketing_settings for all to authenticated
  using (melhoraco.is_admin()) with check (melhoraco.is_admin());

-- O total mensal (ad_spend, usado no lucro do mês) passa a sair do diário, COM o imposto de cada plataforma
-- (é o que sai do caixa; o teto de R$ 1.500/mês já inclui o imposto da Meta).
create or replace function melhoraco.tg_ad_spend_daily_month() returns trigger
language plpgsql security definer set search_path = melhoraco, public as $$
declare v_day date := coalesce(new.day, old.day); v_channel text := coalesce(new.channel, old.channel); v_month date; v_ch text;
begin
  v_month := date_trunc('month', v_day)::date;
  v_ch := case when v_channel = 'meta' then 'meta' when v_channel like 'google%' then 'google' else v_channel end;
  insert into melhoraco.ad_spend (month, channel, amount, updated_at)
  select v_month, v_ch,
         coalesce(sum(d.spend * (1 + case when d.channel = 'meta' then st.meta_tax_pct else st.google_tax_pct end / 100.0)), 0), now()
    from melhoraco.ad_spend_daily d cross join melhoraco.marketing_settings st
   where d.day >= v_month and d.day < v_month + interval '1 month'
     and (case when d.channel = 'meta' then 'meta' when d.channel like 'google%' then 'google' else d.channel end) = v_ch
  on conflict (month, channel) do update set amount = excluded.amount, updated_at = now();
  return null;
end $$;
drop trigger if exists ad_spend_daily_month on melhoraco.ad_spend_daily;
create trigger ad_spend_daily_month after insert or update or delete on melhoraco.ad_spend_daily
  for each row execute function melhoraco.tg_ad_spend_daily_month();

-- Gravação em lote (usada pela tarefa diária e pelo painel para o Google).
create or replace function melhoraco.upsert_ad_spend_daily(p_rows jsonb) returns int
language plpgsql security definer set search_path = melhoraco, public as $$
declare n int;
begin
  if coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '') <> 'service_role'
     and session_user not in ('postgres', 'supabase_admin') and not melhoraco.is_admin() then
    raise exception 'sem permissão';
  end if;
  insert into melhoraco.ad_spend_daily (day, channel, campaign_id, campaign_name, ad_id, ad_name, spend, conversations, impressions, clicks, source, updated_at)
  select (r->>'day')::date, r->>'channel', r->>'campaign_id', r->>'campaign_name', coalesce(r->>'ad_id', ''), r->>'ad_name',
         coalesce((r->>'spend')::numeric, 0), (r->>'conversations')::int, (r->>'impressions')::int, (r->>'clicks')::int,
         coalesce(r->>'source', 'meta_api'), now()
    from jsonb_array_elements(p_rows) r
  on conflict (day, channel, ad_id) do update set
    campaign_id = excluded.campaign_id, campaign_name = excluded.campaign_name, ad_name = excluded.ad_name,
    spend = excluded.spend, conversations = excluded.conversations, impressions = excluded.impressions,
    clicks = excluded.clicks, source = excluded.source, updated_at = now();
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function melhoraco.upsert_ad_spend_daily(jsonb) from public;
grant execute on function melhoraco.upsert_ad_spend_daily(jsonb) to authenticated;

-- Mudou o imposto na configuração: recalcula o total de todos os meses.
create or replace function melhoraco.tg_marketing_settings_refresh() returns trigger
language plpgsql security definer set search_path = melhoraco, public as $$
begin
  if new.meta_tax_pct is distinct from old.meta_tax_pct or new.google_tax_pct is distinct from old.google_tax_pct then
    insert into melhoraco.ad_spend (month, channel, amount, updated_at)
    select date_trunc('month', d.day)::date,
           case when d.channel = 'meta' then 'meta' when d.channel like 'google%' then 'google' else d.channel end,
           sum(d.spend * (1 + case when d.channel = 'meta' then new.meta_tax_pct else new.google_tax_pct end / 100.0)), now()
      from melhoraco.ad_spend_daily d group by 1, 2
    on conflict (month, channel) do update set amount = excluded.amount, updated_at = now();
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists marketing_settings_refresh on melhoraco.marketing_settings;
create trigger marketing_settings_refresh before update on melhoraco.marketing_settings
  for each row execute function melhoraco.tg_marketing_settings_refresh();
