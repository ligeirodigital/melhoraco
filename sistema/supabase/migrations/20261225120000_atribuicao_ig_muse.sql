-- Atribuição IG-MUSE: venda vinda do Instagram orgânico operado pelo Muse (@melhoraco.br).
-- Plano: workspace/melhoraco/instagram-operacao-2026-12-25.md, seção 3.
--
-- Como o código sobrevive até o pedido pago:
--   peça (post/story/direct/bio) carrega IG-MUSE-* -> mensagem pré-preenchida do WhatsApp
--   (direct, ou site quando utm_campaign=muse_instagram) -> whatsapp_messages (direction='in')
--   -> find_attribution (passo 4 abaixo) -> trigger quote_attribution grava attr_* quando o
--   quote é aprovado/pago. Receita atribuída = quote pago com attr_click_ref IG-MUSE-*.
--
-- Regras:
--   * Primeiro toque vence: código IG-MUSE não sobrescreve evidência anterior nem
--     atribuição manual (apply_attribution já retorna em attr_method='manual'; o trigger
--     só recalcula em sem_evidencia/origem_registrada/mudança de status/cliente).
--   * Clique do site com utm_campaign=muse_instagram é 'Instagram orgânico (Muse)',
--     nunca 'Meta Ads' (channel_from_click classificava instagram como Meta Ads).
--     Nesse caso attr_click_ref é o código IG-MUSE derivado de utm_content
--     (bio -> IG-MUSE-BIO; post/story/direct/reel_AAAAMMDD -> IG-MUSE-TIPO-AAAAMMDD;
--     senão IG-MUSE), nunca o MZ da mensagem: a mensagem do site leva os dois códigos
--     e o passo 3 (clique, toque anterior) vence o passo 4, então gravar o MZ
--     furaria o relatório por código. attr_ad_id continua sendo o utm_content.
--   * Janela: a mesma de find_attribution (120 dias antes da venda). ig_muse_report
--     usa coorte pelo primeiro toque na janela America/Fortaleza [de, ate+1) e
--     considera pagamento em até 30 dias do primeiro toque (ver semântica no retorno).
--   * lead_origin='Instagram' quando o canal é o orgânico do Muse e estava vazio
--     (null ou ''); atribuição manual continua protegida e intocada.
--   * Sem backfill: nenhum dado financeiro nem pedido antigo é alterado por esta migration.
--     Pedidos futuros aprovados/pagos herdam a atribuição pelo trigger existente.
--
-- Rollback: reaplicar find_attribution/apply_attribution da migration
-- 20261216130000_atribuicao_venda_anuncio.sql e dropar ig_muse_report.
-- (attr_* já gravados com codigo_mensagem permanecem; são registro histórico.)

comment on column melhoraco.quotes.attr_method is
  'Como a origem foi achada: lead (lead do WhatsApp), conversa (mensagem vinda de anúncio), site (código MZ do site), codigo_mensagem (código IG-MUSE do Instagram orgânico), indicacao, manual, origem_registrada (campo origem do pedido, sem prova), sem_evidencia.';

create or replace function melhoraco.find_attribution(p_quote uuid, p_client uuid, p_before timestamptz)
returns jsonb language plpgsql stable security definer set search_path = melhoraco, public as $$
declare
  v8 text; v_best jsonb; v_c jsonb; v_lead record; v_msg record; v_click record; v_ref text; v_ig record;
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
          'channel', case when lower(coalesce(v_click.utm_campaign, '')) = 'muse_instagram'
                                  then 'Instagram orgânico (Muse)'
                                  else melhoraco.channel_from_click(v_click.utm_source, v_click.utm_medium, v_click.gclid, v_click.gbraid, v_click.wbraid, v_click.fbclid) end,
          'ad_id', v_click.utm_content,
          'campaign', case when lower(coalesce(v_click.utm_campaign, '')) = 'muse_instagram'
                           then 'muse_instagram' else v_click.utm_campaign end,
          'gclid', coalesce(v_click.gclid, v_click.gbraid, v_click.wbraid),
          -- No canal Muse o ref é sempre o código IG derivado de utm_content,
          -- nunca o MZ: este passo vence o passo 4 e o relatório agrupa por código.
          'ref', case when lower(coalesce(v_click.utm_campaign, '')) = 'muse_instagram' then
                   case
                     when lower(coalesce(v_click.utm_content, '')) = 'bio' then 'IG-MUSE-BIO'
                     when lower(coalesce(v_click.utm_content, '')) ~ '^(post|story|direct|reel)[_-][0-9]{8}$'
                       then 'IG-MUSE-' || upper(substring(lower(v_click.utm_content) from '^(post|story|direct|reel)'))
                            || '-' || substring(v_click.utm_content from '([0-9]{8})$')
                     else 'IG-MUSE'
                   end
                 else v_ref end,
          'touch_at', coalesce(v_click.first_seen_at, v_click.created_at), 'method', 'site');
      end if;
    end if;
    -- 4. código IG-MUSE-* escrito na conversa (peça orgânica do Instagram operado pelo Muse).
    --    Primeiro toque vence: só substitui evidência mais nova ou contato sem origem;
    --    evidência anterior (ex.: anúncio) é mantida, sem dupla contagem.
    select upper(substring(m.body from '(?i)IG-MUSE(?:-(?:POST|STORY|DIRECT|BIO|REEL))?(?:-[0-9]{8})?')) as code,
           m.sent_at
      into v_ig
      from melhoraco.whatsapp_messages m
     where right(m.contact_phone, 8) = v8 and m.direction = 'in' and m.sent_at between v_from and v_to
       and m.body ~* 'IG-MUSE'
     order by m.sent_at limit 1;
    if v_ig.code is not null
       and (v_best is null or v_best->>'channel' = 'WhatsApp direto'
            or (v_best->>'touch_at')::timestamptz > v_ig.sent_at) then
      v_best := jsonb_build_object(
        'channel', 'Instagram orgânico (Muse)', 'campaign', 'muse_instagram',
        'ref', v_ig.code, 'touch_at', v_ig.sent_at, 'method', 'codigo_mensagem');
    end if;
  end if;

  return v_best;
end $$;

-- Idêntica à atual, exceto: lead_origin vazio (null ou '') vira 'Instagram'
-- quando o canal atribuído é o orgânico do Muse. Manual retorna intocado.
create or replace function melhoraco.apply_attribution(q melhoraco.quotes)
returns melhoraco.quotes language plpgsql stable security definer set search_path = melhoraco, public as $$
declare a jsonb;
begin
  if q.attr_method = 'manual' then return q; end if;
  a := melhoraco.find_attribution(q.id, q.client_id, coalesce(q.approved_at, now()));
  if a is null and q.referral_code is not null then
    a := jsonb_build_object('channel', 'Indicação', 'method', 'indicacao', 'touch_at', q.created_at);
  end if;
  q.attr_at := now();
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
  if (q.lead_origin is null or q.lead_origin = '') and q.attr_channel = 'Instagram orgânico (Muse)' then
    q.lead_origin := 'Instagram';
  elsif q.lead_origin is null and q.attr_channel in ('Meta Ads', 'Google Ads', 'Indicação', 'WhatsApp direto') then
    q.lead_origin := q.attr_channel;
  end if;
  return q;
end $$;

-- Relatório somente leitura do funil IG-MUSE, por código e total.
-- Admin (is_admin) ou service_role (relatório semanal); nunca anon/public.
-- Sem expor cliente/telefone: conversas contam telefones distintos, sem listá-los.
create or replace function melhoraco.ig_muse_report(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = melhoraco, public as $$
declare
  v_from timestamptz;
  v_to timestamptz;
  v_result jsonb;
begin
  if not (coalesce(auth.role(), '') = 'service_role' or melhoraco.is_admin()) then
    raise exception 'sem permissão';
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'período inválido';
  end if;
  v_from := p_from::timestamp at time zone 'America/Fortaleza';
  v_to := (p_to + 1)::timestamp at time zone 'America/Fortaleza';

  with clicks as (
    select code, count(*)::bigint as n
      from (
        select case
                 when lower(coalesce(utm_content, '')) = 'bio' then 'IG-MUSE-BIO'
                 when lower(coalesce(utm_content, '')) ~ '^(post|story|direct|reel)[_-][0-9]{8}$'
                   then 'IG-MUSE-' || upper(substring(lower(utm_content) from '^(post|story|direct|reel)'))
                        || '-' || substring(utm_content from '([0-9]{8})$')
                 else 'IG-MUSE'
               end as code
          from melhoraco.whatsapp_clicks
         where lower(coalesce(utm_campaign, '')) = 'muse_instagram'
           and coalesce(first_seen_at, created_at) >= v_from
           and coalesce(first_seen_at, created_at) < v_to
      ) s
     group by code
  ),
  conv as (
    select code, count(distinct phone8)::bigint as n
      from (
        select upper(substring(body from '(?i)IG-MUSE(?:-(?:POST|STORY|DIRECT|BIO|REEL))?(?:-[0-9]{8})?')) as code,
               right(contact_phone, 8) as phone8
          from melhoraco.whatsapp_messages
         where direction = 'in'
           and sent_at >= v_from and sent_at < v_to
           and body ~* 'IG-MUSE'
      ) s
     where code is not null
     group by code
  ),
  quotes_agg as (
    select coalesce(nullif(attr_click_ref, ''), 'IG-MUSE') as code,
           count(*)::bigint as orcamentos,
           count(*) filter (where status = 'aprovado' or payment_status = 'paid')::bigint as aprovados_ou_pagos,
           count(*) filter (where payment_status = 'paid'
                              and pay_at >= attr_touch_at
                              and pay_at <= attr_touch_at + interval '30 days')::bigint as pedidos_pagos_30d,
           coalesce(sum(melhoraco.quote_total(id)) filter (
                      where payment_status = 'paid'
                        and pay_at >= attr_touch_at
                        and pay_at <= attr_touch_at + interval '30 days'), 0) as receita_paga_30d
      from (
        select q.*,
               coalesce(q.payment_date, q.final_payment_paid_at, q.approved_at, q.created_at) as pay_at
          from melhoraco.quotes q
         where q.attr_channel = 'Instagram orgânico (Muse)'
           and q.attr_touch_at >= v_from and q.attr_touch_at < v_to
      ) q
     group by coalesce(nullif(attr_click_ref, ''), 'IG-MUSE')
  ),
  codes as (
    select code from clicks
    union select code from conv
    union select code from quotes_agg
  ),
  rows_ as (
    select c.code,
           coalesce(cl.n, 0) as cliques,
           coalesce(cv.n, 0) as conversas,
           coalesce(q.orcamentos, 0) as orcamentos,
           coalesce(q.aprovados_ou_pagos, 0) as aprovados_ou_pagos,
           coalesce(q.pedidos_pagos_30d, 0) as pedidos_pagos_30d,
           coalesce(q.receita_paga_30d, 0) as receita_paga_30d
      from codes c
      left join clicks cl on cl.code = c.code
      left join conv cv on cv.code = c.code
      left join quotes_agg q on q.code = c.code
  )
  select jsonb_build_object(
    'periodo', jsonb_build_object(
      'de', p_from, 'ate', p_to,
      'fuso', 'America/Fortaleza',
      'janela', '[de 00:00, ate+1 00:00) em America/Fortaleza'),
    'semantica', jsonb_build_object(
      'cliques', 'whatsapp_clicks com utm_campaign=muse_instagram e coalesce(first_seen_at, created_at) na janela; código derivado de utm_content (bio -> IG-MUSE-BIO, tipo_AAAAMMDD -> IG-MUSE-TIPO-AAAAMMDD, senão IG-MUSE)',
      'conversas', 'telefones distintos (últimos 8 dígitos) com mensagem recebida (direction=in) contendo código IG-MUSE na janela, agrupados pelo código da mensagem; telefone não é exposto',
      'orcamentos', 'quotes com attr_channel=Instagram orgânico (Muse) e attr_touch_at (primeiro toque) na janela; attr_* só é gravado pelo trigger na aprovação/pagamento, então orçamento pendente sem attr_* não entra',
      'aprovados_ou_pagos', 'subconjunto dos orçamentos com status=aprovado ou payment_status=paid',
      'pedidos_pagos_30d', 'subconjunto da coorte (primeiro toque na janela) com payment_status=paid e pagamento coalesce(payment_date, final_payment_paid_at, approved_at, created_at) entre attr_touch_at e attr_touch_at+30 dias; o pagamento pode cair depois de ate',
      'receita_paga_30d', 'soma de quote_total(id) dos pedidos_pagos_30d',
      'codigo', 'quotes: coalesce(attr_click_ref, IG-MUSE), que no canal Muse é sempre código IG (mensagem ou derivado do clique do site); cliques: derivado de utm_content; conversas: extraído da mensagem'),
    'totais', (
      select jsonb_build_object(
        'cliques', coalesce(sum(cliques), 0),
        'conversas', coalesce(sum(conversas), 0),
        'orcamentos', coalesce(sum(orcamentos), 0),
        'aprovados_ou_pagos', coalesce(sum(aprovados_ou_pagos), 0),
        'pedidos_pagos_30d', coalesce(sum(pedidos_pagos_30d), 0),
        'receita_paga_30d', coalesce(sum(receita_paga_30d), 0))
      from rows_),
    'por_codigo', coalesce((
      select jsonb_agg(jsonb_build_object(
               'codigo', code,
               'cliques', cliques,
               'conversas', conversas,
               'orcamentos', orcamentos,
               'aprovados_ou_pagos', aprovados_ou_pagos,
               'pedidos_pagos_30d', pedidos_pagos_30d,
               'receita_paga_30d', receita_paga_30d)
             order by code)
      from rows_), '[]'::jsonb)
  ) into v_result;

  return v_result;
end $$;

revoke all on function melhoraco.find_attribution(uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function melhoraco.find_attribution(uuid, uuid, timestamptz) to service_role;
revoke all on function melhoraco.apply_attribution(melhoraco.quotes) from public, anon, authenticated;
grant execute on function melhoraco.apply_attribution(melhoraco.quotes) to service_role;
revoke all on function melhoraco.ig_muse_report(date, date) from public, anon;
grant execute on function melhoraco.ig_muse_report(date, date) to authenticated, service_role;
