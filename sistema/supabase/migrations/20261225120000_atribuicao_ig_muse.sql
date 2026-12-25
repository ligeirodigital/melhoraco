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
--   * Janela: a mesma de find_attribution (120 dias antes da venda). O relatório semanal
--     considera 30 dias do primeiro código ao pagamento (ver ig_muse_report).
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
          'ad_id', v_click.utm_content, 'campaign', v_click.utm_campaign, 'gclid', coalesce(v_click.gclid, v_click.gbraid, v_click.wbraid),
          'ref', v_ref, 'touch_at', coalesce(v_click.first_seen_at, v_click.created_at), 'method', 'site');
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
