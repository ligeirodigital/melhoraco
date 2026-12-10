-- Ninguém sem resposta: retomada depois de queda do WhatsApp e recuperação automática de orçamentos.

-- 1) Retomada: o cron passa pelo robô as mensagens que ficaram sem resposta (1 contato por rodada).
--    Guarda a última mensagem retomada de cada conversa para não repetir.
create table if not exists melhoraco.whatsapp_catchup (
  contact_phone text primary key,
  last_in_at timestamptz not null,
  handled_at timestamptz not null default now(),
  kind text not null,               -- lead | novo | orcamento | pedido
  sent int not null default 0,      -- mensagens que a loja mandou na retomada
  hold_at timestamptz,              -- último "vi sua mensagem, já te respondo"
  result text
);
alter table melhoraco.whatsapp_catchup enable row level security; -- só as Edge Functions (service role) usam

alter table melhoraco.whatsapp_automation
  add column if not exists catchup_enabled boolean not null default true,
  add column if not exists catchup_hold_text text not null default
    'Oi{nome}! Desculpa a demora 🙏 Vi sua mensagem e já te respondo por aqui.';

-- 2) Recuperação automática: todo dia, orçamento pendente de 5 a 30 dias entra na fila de
--    recuperação (uma vez por orçamento). O envio continua com as regras de sempre: 9h–19h,
--    limite do dia, 35 min entre envios e nada para quem conversou com a loja nos últimos 7 dias.
create or replace function melhoraco.whatsapp_outreach_refill()
returns int
language plpgsql
security definer
set search_path = melhoraco, public
as $$
declare v int;
begin
  insert into melhoraco.whatsapp_outreach (kind, quote_id, contact_phone, contact_name, total, priority)
  select 'recuperacao', x.id, x.phone, x.name, nullif(x.total, 0), 0
  from (
    select q.id, c.name, melhoraco.quote_total(q.id) as total,
      -- Lead do WhatsApp: o número como o WhatsApp usa; senão o do cadastro com 55.
      coalesce(
        (select l.contact_phone from melhoraco.whatsapp_leads l where l.quote_id = q.id and l.contact_phone not like 'lid:%' limit 1),
        case when length(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g')) in (10, 11)
               then '55' || regexp_replace(c.phone, '[^0-9]', '', 'g')
             else regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g') end
      ) as phone
    from melhoraco.quotes q join melhoraco.clients c on c.id = q.client_id
    where q.status = 'pendente'
      and q.created_at < now() - interval '5 days' and q.created_at > now() - interval '30 days'
      and q.payment_status is distinct from 'paid'
      and not exists (select 1 from melhoraco.whatsapp_leads l
                      where l.quote_id = q.id and l.stop_reason = 'cliente pediu para parar')
  ) x
  where x.phone ~ '^55[0-9]{10,11}$'
  on conflict (quote_id, kind) do nothing;
  get diagnostics v = row_count;
  return v;
end $$;
revoke all on function melhoraco.whatsapp_outreach_refill() from public, anon, authenticated;

select cron.schedule('melhoraco-whatsapp-outreach-refill', '30 10 * * 1-6', $$select melhoraco.whatsapp_outreach_refill()$$);
