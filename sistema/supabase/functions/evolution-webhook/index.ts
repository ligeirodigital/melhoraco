// Recebe eventos da Evolution API (WhatsApp Web, não oficial) e grava em melhoraco.whatsapp_messages.
// Publicado como "melhoraco-evolution-webhook" sem JWT; exige ?s=<evolution_webhook_secret>.
/* eslint-disable @typescript-eslint/no-explicit-any -- payloads da Evolution API não têm tipos */
import postgres from "npm:postgres@3.4.4";
import {
  adInfo, brlShort, brlToNumber, cardClosingMessage, detectInstallChoice, detectPayChoice, detectSizeUpgrade, digitItems, INSTALL_FEE, fillFaqAnswer, fillTemplate, firstName,
  isRestartRequest, isStopRequest, leadReactivation, matchesKeywords, matchFaq, parseHouseNumber, pixLinkClosingMessage, QUOTE_MARKER, quoteValues,
  houseNumberInSentence, isLetterRequest, LETTER_QUOTE_TEXT, parseAiAnswer, PROMO_15CM_TIERS, promoUnit15cm, parseSizedHouse, withCheckoutLink, detectWantsToClose, referralCandidates, referralLine, renderDeposit, renderHousesQuote, renderInstallQuote, renderSizeQuote, withUpsell,
  type AutomationSettings,
} from "../_shared/whatsappAutomation.ts";
import { appSecret, sendEvolutionMedia, sendEvolutionText } from "../_shared/evolutionSend.ts";
import { transcribeWhatsAppAudio } from "../_shared/audioTranscription.ts";
import { previewUrl, renderPreviewCaption } from "../_shared/fachadaUrl.ts";
import { checkReceipt, parseReceipt, RECEIPT_PROMPT } from "../_shared/pixReceipt.ts";
import {
  addressDetails, detectShippingChoice, formatAddress, isLocalCity, lookupCep, packageFor, parseCep, quoteMelhorEnvio, renderShippingChoice, renderShippingQuote,
  sizeFromItems, splitCep, type CepAddress, type ShippingOption, type ShippingSettings,
} from "../_shared/frete.ts";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false });

async function secret(key: string): Promise<string | null> {
  const r = await sql`select value from melhoraco.app_secrets where key = ${key} limit 1`;
  return r.length ? (r[0].value as string) : null;
}

/** Número do contato a partir do JID; ignora grupos, status e canais. */
function phoneFrom(key: any): string | null {
  const candidates = [key?.remoteJid, key?.remoteJidAlt, key?.senderPn, key?.participant];
  const pn = candidates.find((j) => typeof j === "string" && j.endsWith("@s.whatsapp.net"));
  if (pn) return pn.split("@")[0].replace(/\D/g, "");
  const jid: string = key?.remoteJid ?? "";
  if (!jid || jid.endsWith("@g.us") || jid.startsWith("status@") || jid.endsWith("@newsletter") || jid.endsWith("@broadcast")) return null;
  return jid.endsWith("@lid") ? `lid:${jid.split("@")[0]}` : jid.split("@")[0].replace(/\D/g, "") || null;
}

function bodyOf(msg: any): { type: string; text: string | null } {
  if (!msg) return { type: "unknown", text: null };
  if (msg.conversation) return { type: "text", text: msg.conversation };
  if (msg.extendedTextMessage?.text) return { type: "text", text: msg.extendedTextMessage.text };
  if (msg.imageMessage) return { type: "image", text: msg.imageMessage.caption || "[imagem]" };
  if (msg.videoMessage) return { type: "video", text: msg.videoMessage.caption || "[vídeo]" };
  if (msg.documentMessage) return { type: "document", text: msg.documentMessage.caption || `[documento] ${msg.documentMessage.fileName ?? ""}`.trim() };
  if (msg.audioMessage) return { type: "audio", text: "[áudio]" };
  if (msg.stickerMessage) return { type: "sticker", text: "[figurinha]" };
  if (msg.locationMessage) return { type: "location", text: `[localização] ${msg.locationMessage.degreesLatitude},${msg.locationMessage.degreesLongitude}` };
  if (msg.contactMessage) return { type: "contact", text: `[contato] ${msg.contactMessage.displayName ?? ""}`.trim() };
  if (msg.buttonsResponseMessage) return { type: "button", text: msg.buttonsResponseMessage.selectedDisplayText ?? null };
  if (msg.listResponseMessage) return { type: "list", text: msg.listResponseMessage.title ?? null };
  if (msg.reactionMessage) return { type: "reaction", text: null };
  if (msg.protocolMessage) return { type: "protocol", text: null };
  const first = Object.keys(msg)[0] ?? "unknown";
  return { type: first.replace(/Message$/, ""), text: `[${first}]` };
}

const OWNER_ROLE = "admin";

/** Formata 5585999998888 como (85) 99999-8888 para o cadastro de clientes. */
function localPhone(phone: string): string {
  const d = phone.replace(/\D/g, "");
  const local = d.startsWith("55") && d.length >= 12 ? d.slice(2) : d;
  const ddd = local.slice(0, 2), rest = local.slice(2);
  return rest.length === 9 ? `(${ddd}) ${rest.slice(0, 5)}-${rest.slice(5)}` : `(${ddd}) ${rest.slice(0, 4)}-${rest.slice(4)}`;
}

/** Código de indicação ativo na mensagem, se houver. */
async function referralIn(text: string | null): Promise<string | null> {
  for (const code of referralCandidates(text)) {
    const [r] = await sql`select melhoraco.find_referral(${code}) as code`;
    if (r?.code) return r.code as string;
  }
  return null;
}

/** Soma dos itens do orçamento (sem frete/instalação). */
async function itemsSum(quoteId: string): Promise<number> {
  const [{ sum }] = await sql`
    select coalesce(sum(coalesce(quantity, 1) * coalesce(unit_price, 0)), 0)::float as sum
    from melhoraco.quote_items where quote_id = ${quoteId}`;
  return Number(sum) || 0;
}

/** 10% de desconto de indicação no orçamento (valor fixo, que o link de pagamento entende). */
async function applyReferralDiscount(quoteId: string, code: string): Promise<number> {
  const sum = await itemsSum(quoteId);
  const discount = Math.round(sum * 10) / 100;
  await sql`
    update melhoraco.quotes set discount_type = 'fixed', discount_amount = ${discount}, referral_code = ${code},
      notes = coalesce(notes, '') || ${`\nIndicação: código ${code} (10%)`}, updated_at = now()
    where id = ${quoteId}`;
  return Math.round((sum - discount) * 100) / 100;
}

/** Lead mandou um código de indicação: aplica 10% e responde com o novo total (ou pede o número da casa). */
async function handleReferral(lead: any, phone: string, code: string, settings: AutomationSettings) {
  if (lead.referral_code) return; // já aplicado
  await sql`update melhoraco.whatsapp_leads set referral_code = ${code} where contact_phone = ${phone}`;
  if (!lead.quote_id) return;
  const total = await applyReferralDiscount(lead.quote_id, code);
  await new Promise((r) => setTimeout(r, 2500));
  const body = total > 0
    ? settings.referral_reply_text.replace(/\{cupom\}/g, () => code).replace(/\{total\}/g, () => brlShort(total))
    : `Código *${code}* aplicado ✅ 10% de desconto!\nMe manda o número da casa que eu já calculo com o desconto 😉`;
  // Marcado como orçamento do robô: o fechamento e as casas adicionais seguem normalmente.
  await sendEvolutionText(sql, phone, body, { automation: "auto_price", referral: code });
}

/**
 * Cliente que recebeu o pós-venda ou a reativação mandou foto: guarda (pasta privada) para usar nos
 * anúncios e agradece uma vez.
 */
async function saveCustomerPhoto(phone: string, waId: string, caption: string | null, waMessage: { key: unknown; message: unknown }) {
  if (phone.startsWith("lid:")) return;
  const key = phone.slice(-8);
  const [ctx] = await sql`
    select q.id as quote_id, q.client_id from melhoraco.quotes q join melhoraco.clients c on c.id = q.client_id
    where right(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g'), 8) = ${key}
      and (q.postsale_sent_at > now() - interval '30 days'
           or exists (select 1 from melhoraco.whatsapp_outreach o where o.quote_id = q.id and o.kind = 'reativacao'
                        and o.status = 'enviada' and o.sent_at > now() - interval '30 days'))
    order by q.created_at desc limit 1`;
  if (!ctx) return;
  const [base, apiKey, instance] = await Promise.all([appSecret(sql, "evolution_url"), appSecret(sql, "evolution_api_key"), appSecret(sql, "evolution_instance")]);
  if (!base || !apiKey || !instance) return;
  const media = await fetch(`${base.replace(/\/+$/, "")}/chat/getBase64FromMediaMessage/${encodeURIComponent(instance)}`, {
    method: "POST",
    headers: { apikey: apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ message: { key: waMessage.key, message: waMessage.message }, convertToMp4: false }),
  });
  const m = await media.json().catch(() => ({}));
  if (!media.ok || !m?.base64) return console.error("photo-download", media.status, m?.message);
  const mime = String(m.mimetype || "image/jpeg").split(";")[0];
  const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
  const bin = atob(String(m.base64).replace(/^data:[^,]+,/, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const path = `${ctx.quote_id}/${waId}.${ext}`;
  const up = await fetch(`${Deno.env.get("SUPABASE_URL")}/storage/v1/object/fotos-clientes/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`, "Content-Type": mime, "x-upsert": "true" },
    body: bytes,
  });
  if (!up.ok) return console.error("photo-upload", up.status, await up.text().catch(() => ""));
  const [{ before }] = await sql`
    select count(*)::int as before from melhoraco.customer_photos where quote_id = ${ctx.quote_id}`;
  await sql`
    insert into melhoraco.customer_photos (quote_id, client_id, contact_phone, wa_message_id, storage_path, caption)
    values (${ctx.quote_id}, ${ctx.client_id}, ${phone}, ${waId}, ${path}, ${caption})
    on conflict (wa_message_id) do nothing`;
  if (before === 0) {
    const [settings] = await sql`select photo_thanks_text from melhoraco.whatsapp_automation where id = 1`;
    if (settings?.photo_thanks_text) {
      await new Promise((r) => setTimeout(r, 2500));
      await sendEvolutionText(sql, phone, settings.photo_thanks_text, { automation: "photo_thanks", quote_id: ctx.quote_id });
    }
  }
}

/** Baixa a foto/áudio da mensagem pela Evolution (precisa da mensagem inteira, ela não guarda). */
async function downloadMedia(waMessage: { key: unknown; message: unknown }): Promise<{ base64: string; mime: string } | null> {
  const [base, apiKey, instance] = await Promise.all([appSecret(sql, "evolution_url"), appSecret(sql, "evolution_api_key"), appSecret(sql, "evolution_instance")]);
  if (!base || !apiKey || !instance) return null;
  const res = await fetch(`${base.replace(/\/+$/, "")}/chat/getBase64FromMediaMessage/${encodeURIComponent(instance)}`, {
    method: "POST",
    headers: { apikey: apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ message: { key: waMessage.key, message: waMessage.message }, convertToMp4: false }),
  });
  const m = await res.json().catch(() => ({}));
  if (!res.ok || !m?.base64) {
    console.error("media-download", res.status, m?.message);
    return null;
  }
  return { base64: String(m.base64).replace(/^data:[^,]+,/, ""), mime: String(m.mimetype || "image/jpeg").split(";")[0] };
}

/**
 * Foto de quem tem pedido em aberto: se for comprovante de Pix, a IA lê valor, data e recebedor, guarda
 * para o atendente conferir, responde ao cliente e avisa no celular. Nunca marca como pago sozinho.
 */
async function handlePixReceipt(phone: string, waId: string, waMessage: { key: unknown; message: unknown }) {
  if (phone.startsWith("lid:")) return;
  const [settings] = await sql`select pix_receipt_enabled, pix_receipt_reply_text from melhoraco.whatsapp_automation where id = 1`;
  if (!settings?.pix_receipt_enabled) return;
  const key = phone.slice(-8);
  const [quote] = await sql`
    select q.id, q.client_id, c.name, melhoraco.quote_total(q.id)::float as total
    from melhoraco.quotes q join melhoraco.clients c on c.id = q.client_id
    where right(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g'), 8) = ${key}
      and coalesce(q.payment_status, '') <> 'paid' and coalesce(q.status, '') <> 'recusado'
      and q.created_at > now() - interval '30 days'
    order by q.created_at desc limit 1`;
  if (!quote) return;
  const groqKey = await appSecret(sql, "groq_api_key");
  if (!groqKey) return;
  const media = await downloadMedia(waMessage);
  if (!media) return;
  const ai = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${groqKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "qwen/qwen3.8-27b",
      temperature: 0,
      max_tokens: 600,
      reasoning_format: "hidden",
      messages: [{ role: "user", content: [
        { type: "text", text: RECEIPT_PROMPT },
        { type: "image_url", image_url: { url: `data:${media.mime};base64,${media.base64}` } },
      ] }],
    }),
  });
  const out = await ai.json().catch(() => ({}));
  if (!ai.ok) return console.error("pix-receipt-ai", ai.status, out?.error?.message);
  const receipt = parseReceipt(out?.choices?.[0]?.message?.content);
  if (!receipt?.isReceipt) return;
  const check = checkReceipt(receipt, Number(quote.total) || 0);

  const bin = atob(media.base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const ext = media.mime.includes("png") ? "png" : media.mime.includes("pdf") ? "pdf" : "jpg";
  const path = `${quote.id}/${waId}.${ext}`;
  const up = await fetch(`${Deno.env.get("SUPABASE_URL")}/storage/v1/object/comprovantes-pix/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`, "Content-Type": media.mime, "x-upsert": "true" },
    body: bytes,
  });
  if (!up.ok) console.error("pix-receipt-upload", up.status, await up.text().catch(() => ""));

  const inserted = await sql`
    insert into melhoraco.pix_receipts (quote_id, contact_phone, wa_message_id, storage_path, expected_total, amount, paid_at_text,
      payer, receiver, receiver_key, txid, bank, matches_total, matches_receiver)
    values (${quote.id}, ${phone}, ${waId}, ${up.ok ? path : null}, ${quote.total}, ${receipt.amount}, ${receipt.date},
      ${receipt.payer}, ${receipt.receiver}, ${receipt.receiverKey}, ${receipt.txid}, ${receipt.bank}, ${check.matchesTotal}, ${check.matchesReceiver})
    on conflict (wa_message_id) do nothing returning id`;
  if (!inserted.length) return;
  await sql`select melhoraco.notify_push('pix_receipt', ${sql.json({
    quote_id: quote.id, name: quote.name, amount: receipt.amount, total: quote.total, matches: check.matchesTotal && check.matchesReceiver !== false,
  })})`;
  if (settings.pix_receipt_reply_text?.trim()) {
    await new Promise((r) => setTimeout(r, 2000));
    await sendEvolutionText(sql, phone, settings.pix_receipt_reply_text, { automation: "pix_receipt", quote_id: quote.id });
  }
}

/**
 * Lead novo pelo WhatsApp: primeira mensagem de alguém que não é cliente, vinda de anúncio
 * ou com palavra de interesse. Registra o lead, cria o orçamento e manda a resposta automática
 * (cada parte só se estiver ligada na tela de Automação).
 */
/**
 * since: retomada (replay) de um bloco de mensagens que ficou sem resposta; só conta como "já
 * conversava antes" o que veio antes do bloco.
 */
async function handleInbound(phone: string, pushName: string | null, text: string | null, raw: any, waId: string, type: string, opts: { since?: string } = {}) {
  if (phone.startsWith("lid:")) return;
  const [settings] = await sql`select * from melhoraco.whatsapp_automation where id = 1` as unknown as AutomationSettings[];
  if (!settings) return;

  let [lead] = await sql`select * from melhoraco.whatsapp_leads where contact_phone = ${phone}`;
  if (lead) {
    if (lead.stopped_at) {
      // Disse que não ia querer e agora mandou "QUERO": atendimento recomeça do início.
      if (["cliente não quer", "cliente pediu para parar"].includes(lead.stop_reason) && isRestartRequest(text)) {
        await restartLead(lead, phone, pushName, settings);
        return;
      }
      // Contato antigo que o robô só tinha parado de acompanhar (mais de 14 dias,
      // pedido aprovado, orçamento recusado) voltou a falar: reativa e responde na
      // hora, igual lead novo. Opt-out e pausa do atendente continuam respeitados.
      const [lastOpening] = await sql`
        select max(sent_at) as at from melhoraco.whatsapp_messages
        where contact_phone = ${phone} and direction = 'out'
          and raw->>'automation' in ('auto_reply', 'opening_media', 'catchup_hold')`;
      const decision = leadReactivation(lead, lastOpening?.at ? new Date(lastOpening.at).toISOString() : null);
      if (!decision.reactivate) return;
      const claimed = await sql`
        update melhoraco.whatsapp_leads set stopped_at = null, stop_reason = null,
          followup_step = 0, followup_seq = null, followup_last_at = null
        where contact_phone = ${phone} and stopped_at is not null returning *`;
      if (!claimed.length) return; // outra entrega do mesmo evento já reativou
      if (decision.sendOpening && settings.auto_reply_enabled) {
        await sendOpening(phone, pushName ?? lead.contact_name ?? null, settings);
        return;
      }
      // Abertura recente (anti-spam): reativado, a mensagem segue o fluxo normal
      // (orçamento/FAQ/IA) em vez de repetir a mensagem pronta.
      lead = claimed[0];
    }
    if (isStopRequest(text)) {
      await sql`update melhoraco.whatsapp_leads set stopped_at = now(), stop_reason = 'cliente pediu para parar' where contact_phone = ${phone}`;
      return;
    }
    const code = await referralIn(text);
    if (code) return handleReferral(lead, phone, code, settings);
    await handleLeadMessage(lead, phone, type, text, settings);
    return;
  }

  const [{ n }] = opts.since
    ? await sql`select count(*)::int as n from melhoraco.whatsapp_messages where contact_phone = ${phone} and (direction = 'out' or sent_at < ${opts.since})`
    : await sql`select count(*)::int as n from melhoraco.whatsapp_messages where contact_phone = ${phone} and wa_message_id <> ${waId}`;
  if (n > 0) return; // já conversava antes: não é lead novo
  const key = phone.slice(-8);
  const [known] = await sql`select id from melhoraco.clients where right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 8) = ${key} limit 1`;
  if (known) return; // cliente cadastrado: atendimento humano

  const ad = adInfo(raw);
  const referral = await referralIn(text);
  if (!ad && !referral && !matchesKeywords(text, settings.lead_keywords)) return;

  const inserted = await sql`
    insert into melhoraco.whatsapp_leads (contact_phone, contact_name, first_text, from_ad, ad_info, referral_code)
    values (${phone}, ${pushName}, ${text}, ${!!ad}, ${ad ? sql.json(ad) : null}, ${referral})
    on conflict (contact_phone) do nothing returning contact_phone`;
  if (!inserted.length) return; // outra entrega do mesmo evento já tratou

  if (settings.auto_quote_enabled) {
    try {
      const [owner] = await sql`select user_id from melhoraco.user_roles where role = ${OWNER_ROLE} order by user_id limit 1`;
      if (owner) {
        const name = (pushName ?? "").trim() || `WhatsApp ${localPhone(phone)}`;
        const [client] = await sql`
          insert into melhoraco.clients (user_id, name, phone, notes)
          values (${owner.user_id}, ${name}, ${localPhone(phone)}, 'Cadastrado automaticamente pelo WhatsApp')
          returning id`;
        const [quote] = await sql`
          insert into melhoraco.quotes (user_id, client_id, status, stage, source, lead_origin, is_lead, notes, next_follow_up_at)
          values (${owner.user_id}, ${client.id}, 'pendente', 'pendente', 'whatsapp', ${ad ? "Meta Ads" : "WhatsApp"}, true,
                  ${`Criado automaticamente pela conversa do WhatsApp.\nPrimeira mensagem: ${(text ?? "").slice(0, 300)}`},
                  (now() at time zone 'America/Fortaleza')::date + 1)
          returning id`;
        await sql`update melhoraco.whatsapp_leads set client_id = ${client.id}, quote_id = ${quote.id} where contact_phone = ${phone}`;
      }
    } catch (e) {
      console.error("auto-quote", e);
    }
  }

  if (settings.auto_reply_enabled) await sendOpening(phone, pushName, settings);
}

/** Abertura do roteiro: o vídeo/foto primeiro, depois o texto. */
async function sendOpening(phone: string, pushName: string | null, settings: AutomationSettings) {
  if (settings.opening_media_url) {
    const media = await sendEvolutionMedia(sql, phone, settings.opening_media_url, "", { automation: "opening_media" });
    if (!media.ok) console.error("opening-media", media.error);
  }
  const body = fillTemplate(settings.auto_reply_text, firstName(pushName));
  const sent = await sendEvolutionText(sql, phone, body, { automation: "auto_reply" });
  if (sent.ok) await sql`update melhoraco.whatsapp_leads set auto_reply_at = now() where contact_phone = ${phone}`;
  else console.error("auto-reply", sent.error);
}

/**
 * Cliente marcado como "não vai querer" (ou que pediu para parar) mandou "QUERO": orçamento novo,
 * lead zerado (sem casas, follow-ups e fechamento antigos) e a abertura do roteiro de novo.
 */
async function restartLead(lead: any, phone: string, pushName: string | null, settings: AutomationSettings) {
  const claimed = await sql`
    update melhoraco.whatsapp_leads set stopped_at = null, stop_reason = null, followup_step = 0, followup_seq = null,
      followup_last_at = null, houses = '{}', faq_sent = '{}'::jsonb, closing_sent_at = null, closing_method = null,
      shipping_quote = null, shipping_choice = null, address_asked_at = null, address_done_at = null, audio_reply_at = null,
      first_text = '[voltou com QUERO]'
    where contact_phone = ${phone} and stopped_at is not null returning contact_phone`;
  if (!claimed.length) return; // outra entrega do mesmo evento já recomeçou
  try {
    const [owner] = await sql`select user_id from melhoraco.user_roles where role = ${OWNER_ROLE} order by user_id limit 1`;
    if (owner) {
      let clientId = lead.client_id as string | null;
      if (!clientId) {
        const name = (pushName ?? "").trim() || `WhatsApp ${localPhone(phone)}`;
        const [client] = await sql`
          insert into melhoraco.clients (user_id, name, phone, notes)
          values (${owner.user_id}, ${name}, ${localPhone(phone)}, 'Cadastrado automaticamente pelo WhatsApp') returning id`;
        clientId = client.id;
      }
      const [quote] = await sql`
        insert into melhoraco.quotes (user_id, client_id, status, stage, source, lead_origin, is_lead, notes, next_follow_up_at)
        values (${owner.user_id}, ${clientId}, 'pendente', 'pendente', 'whatsapp', 'WhatsApp', true,
                'Cliente voltou com QUERO depois de dizer que não ia querer.', (now() at time zone 'America/Fortaleza')::date + 1)
        returning id`;
      await sql`update melhoraco.whatsapp_leads set client_id = ${clientId}, quote_id = ${quote.id} where contact_phone = ${phone}`;
    }
  } catch (e) {
    console.error("restart-quote", e);
  }
  await sendOpening(phone, pushName ?? lead.contact_name ?? null, settings);
}

/** Última mensagem de orçamento ("Seu orçamento Melhoraço") enviada ao contato, pelo robô ou pelo atendente. */
async function lastQuoteMessage(phone: string): Promise<{ body: string; sent_at: string; automation: string | null } | null> {
  const [m] = await sql`
    select body, sent_at, raw->>'automation' as automation from melhoraco.whatsapp_messages
    where contact_phone = ${phone} and direction = 'out'
      and translate(lower(coalesce(body, '')), 'çã', 'ca') like ${"%" + QUOTE_MARKER + "%"}
    order by sent_at desc limit 1`;
  return (m as any) ?? null;
}

/** Lead que já está no roteiro mandou mensagem: áudio, número da casa, forma de pagamento ou dúvida. */
async function handleLeadMessage(lead: any, phone: string, type: string, text: string | null, settings: AutomationSettings) {
  const quoteMsg = await lastQuoteMessage(phone);

  if (type === "audio") {
    // Antes do orçamento, pede o número por escrito (uma vez); depois disso, é com o atendente.
    if (settings.audio_reply_enabled && !quoteMsg && !lead.audio_reply_at) {
      const sent = await sendEvolutionText(sql, phone, settings.audio_reply_text, { automation: "audio_reply" });
      if (sent.ok) await sql`update melhoraco.whatsapp_leads set audio_reply_at = now() where contact_phone = ${phone}`;
    }
    return;
  }

  // Depois do fechamento: CEP vira endereço no pedido; a resposta seguinte traz número e referência.
  // Se o CEP já veio junto com o número da casa (antes do orçamento), a próxima resposta já é número e referência.
  if (lead.closing_sent_at && settings.address_enabled && lead.quote_id) {
    const cep = !lead.address_asked_at ? parseCep(text) : null;
    if (cep && await addressFromCep(lead, phone, cep, settings)) return;
    const prefilled = !lead.address_asked_at && !lead.address_done_at && await hasCepOnlyAddress(lead.quote_id);
    const recent = prefilled ||
      (lead.address_asked_at && !lead.address_done_at && Date.now() - Date.parse(lead.address_asked_at) < 24 * 3_600_000);
    const details = recent ? addressDetails(text) : null;
    if (details) {
      await saveAddressDetails(lead, phone, details, settings);
      return;
    }
  }

  // Número da casa e CEP juntos (o robô pede os dois): orçamento + endereço/frete de uma vez.
  // Só o CEP, antes do número: anota e pede o número.
  const withCep = !lead.closing_sent_at && !(lead.houses ?? []).length && lead.quote_id ? splitCep(text) : null;
  if (withCep) {
    const place = await saveCep(lead, withCep.cep);
    const house = parseSizedHouse(withCep.rest) ?? parseHouseNumber(withCep.rest) ?? houseNumberInSentence(withCep.rest);
    if (house && settings.auto_price_enabled && (!quoteMsg || quoteMsg.automation === "auto_price")) {
      const size = "size" in house ? house.size : 15;
      if (size === 15) await autoPrice(lead, phone, house.numero, quoteMsg, settings);
      else await autoSizePrice(lead, phone, house.numero, size, quoteMsg, settings);
      await followShipping(phone);
      return;
    }
    if (place && !/\d/.test(withCep.rest)) {
      const local = isLocalCity(place.city, place.uf);
      await new Promise((r) => setTimeout(r, 2500));
      await sendEvolutionText(sql, phone,
        `Anotei o CEP ✅ (${place.city}/${place.uf})\nAgora me manda o *número da casa* que eu já te passo o valor${local ? " com a entrega grátis" : " com o frete"} 👇`,
        { automation: "cep_first", cep: withCep.cep });
      return;
    }
  }

  // Número com tamanho: orçamento completo nesse tamanho, já com o link da página para fechar.
  // Só o número: orçamento de 15cm (promoção), também com o link; 20/30cm depois refaz o orçamento.
  const sized = parseSizedHouse(text);
  if (sized) {
    if (settings.auto_price_enabled) {
      if (sized.size === 15) await autoPrice(lead, phone, sized.numero, quoteMsg, settings);
      else await autoSizePrice(lead, phone, sized.numero, sized.size, quoteMsg, settings);
      await followShipping(phone);
    }
    return;
  }

  if (isLetterRequest(text)) {
    await sendEvolutionText(sql, phone, LETTER_QUOTE_TEXT, { automation: "letter_quote", quote_id: lead.quote_id ?? null });
    return;
  }

  const house = parseHouseNumber(text);
  if (house) {
    if (settings.auto_price_enabled) {
      await autoPrice(lead, phone, house.numero, quoteMsg, settings);
      await followShipping(phone);
    }
    return;
  }

  // Depois do orçamento do robô: cliente quer 20/30 cm ou com instalação → orçamento novo com o total certo.
  if (settings.auto_price_enabled && quoteMsg?.automation === "auto_price" && !lead.closing_sent_at && lead.quote_id) {
    const upgrade = detectSizeUpgrade(text);
    if (upgrade) {
      await upgradeSize(lead, phone, upgrade, settings);
      return;
    }
  }
  if (settings.auto_price_enabled && !lead.closing_sent_at && lead.quote_id && quoteMsg?.automation === "auto_price") {
    const [last] = await sql`
      select raw->>'automation' as automation from melhoraco.whatsapp_messages
      where contact_phone = ${phone} and direction = 'out' order by sent_at desc limit 1`;
    const offered = last?.automation === "faq_instalacao";
    if (quoteMsg.automation === "auto_price" && detectInstallChoice(text, offered)) {
      await chooseInstall(lead, phone, settings);
      return;
    }
  }

  // "QUERO" depois do orçamento (o último lembrete pede isso): manda o link da página para fechar.
  if (quoteMsg && quoteMsg.automation === "auto_price" && !lead.closing_sent_at && lead.quote_id && detectWantsToClose(text)) {
    await sendCloseLink(lead, phone);
    return;
  }

  const pay = detectPayChoice(text);
  if (pay) {
    if (settings.closing_enabled && quoteMsg && !lead.closing_sent_at) await autoClosing(lead, phone, pay, quoteMsg.body, settings);
    return;
  }

  // CEP de fora de Fortaleza e região depois do orçamento: cota PAC e Sedex no Melhor Envio.
  const cep = !lead.closing_sent_at && (lead.houses ?? []).length ? parseCep(text) : null;
  if (cep && await shippingQuote(lead, phone, cep)) return;
  const ship = lead.shipping_quote && !lead.closing_sent_at ? detectShippingChoice(text) : null;
  if (ship) {
    await shippingChoice(lead, phone, ship);
    return;
  }

  // Número da casa no meio da frase ("é 866, quanto fica?"): orçamento oficial, só para o primeiro orçamento
  // e antes do fechamento (depois disso, número na mensagem costuma ser o do endereço).
  const inSentence = !lead.closing_sent_at && !(lead.houses ?? []).length ? houseNumberInSentence(text) : null;
  if (inSentence && settings.auto_price_enabled && (!quoteMsg || quoteMsg.automation === "auto_price")) {
    if (inSentence.size === 15) await autoPrice(lead, phone, inSentence.numero, quoteMsg, settings);
    else await autoSizePrice(lead, phone, inSentence.numero, inSentence.size, quoteMsg, settings);
    await followShipping(phone);
    return;
  }

  if (settings.faq_enabled) {
    const entry = matchFaq(text, settings.faq ?? []);
    if (!entry) {
      if (settings.ai_reply_enabled) await aiReply(lead, phone, text, quoteMsg, settings);
      return;
    }
    const lastSent = lead.faq_sent?.[entry.key];
    if (lastSent && Date.now() - new Date(lastSent).getTime() < 24 * 3_600_000) return; // perguntou de novo: atendente
    const total = quoteMsg ? brlToNumber(quoteValues(quoteMsg.body).total) : null;
    let answer = fillFaqAnswer(entry, total);
    if (!answer) return;
    if (entry.key === "entrega" && settings.deposit_enabled && total && lead.quote_id) {
      // Quer pagar na entrega: oferece também garantir com 50% de sinal pelo link.
      const link = await createLinkFor(lead.quote_id, "sinal");
      if (link) answer = `${answer}\n\n${renderDeposit(settings.deposit_text, total, link)}`;
    }
    await new Promise((r) => setTimeout(r, 3000));
    const sent = await sendEvolutionText(sql, phone, answer, { automation: `faq_${entry.key}` });
    if (sent.ok) {
      await sql`update melhoraco.whatsapp_leads set faq_sent = faq_sent || ${sql.json({ [entry.key]: new Date().toISOString() })} where contact_phone = ${phone}`;
    }
  }
}

/**
 * Orçamento na hora: lead mandou o número da casa. Primeira casa ou casa nova → manda o orçamento
 * (somando as casas) e refaz os itens do orçamento, um por algarismo. Mesmo número de novo → nada.
 * Se o atendente já mandou um orçamento feito à mão, não mexe.
 */
async function autoPrice(lead: any, phone: string, numero: string, quoteMsg: { automation: string | null } | null, settings: AutomationSettings, withLink = true) {
  const houses: string[] = lead.houses ?? [];
  if (houses.includes(numero)) return; // mesmo número: não faz nada
  if (quoteMsg && quoteMsg.automation !== "auto_price") return; // orçamento do atendente: é com ele
  if (houses.length && !settings.multi_house_enabled) return;
  if (houses.length >= 5) return;
  if (lead.closing_sent_at) return; // já está fechando: número agora é endereço, não casa nova
  if (houses.length) {
    // Casa adicional só enquanto a conversa está com o robô; se o atendente já entrou, é com ele.
    const [last] = await sql`
      select raw->>'automation' as automation from melhoraco.whatsapp_messages
      where contact_phone = ${phone} and direction = 'out' order by sent_at desc limit 1`;
    if (!last?.automation) return;
  }
  const [product] = await sql`
    select id, name, price, compare_at_price from melhoraco.products
    where coalesce(hidden, false) = false and name ilike '%15 cm%' and name not ilike '%face%'
    order by sort_order nulls last limit 1`;
  if (!product?.price) return;
  const unitBase = Number(product.price);
  const full = Number(product.compare_at_price ?? product.price);
  const next = [...houses, numero];
  // Promoção de janeiro: o preço por unidade depende da quantidade de dígitos do pedido inteiro.
  const unit = PROMO_15CM_TIERS ? promoUnit15cm(next.join("").length) : unitBase;
  const [p20] = await sql`
    select price from melhoraco.products
    where coalesce(hidden, false) = false and name ilike '%20 cm%' and name not ilike '%face%'
    order by sort_order nulls last limit 1`;
  await new Promise((r) => setTimeout(r, 4000)); // tempo de "calcular"
  let body = renderHousesQuote(settings.price_quote_text, next, unit, full, p20?.price ? Number(p20.price) : null);
  const referralTotal = lead.referral_code ? Math.round(next.join("").length * unit * 90) / 100 : null;
  if (lead.referral_code && referralTotal) body += `\n\n${referralLine(lead.referral_code, referralTotal)}`;
  // Itens primeiro: o link do orçamento tem que abrir com o pedido já certo.
  let itemsOk = false;
  if (lead.quote_id) {
    try {
      // Só refaz os itens se o orçamento ainda tem apenas itens do robô (15cm); se o atendente editou, preserva.
      const items = await sql`select product_id from melhoraco.quote_items where quote_id = ${lead.quote_id}`;
      if (!items.some((i: any) => i.product_id !== product.id)) {
        await sql.begin(async (tx: any) => {
          await tx`delete from melhoraco.quote_items where quote_id = ${lead.quote_id}`;
          for (const it of digitItems(next, product.name)) {
            await tx`
              insert into melhoraco.quote_items (quote_id, product_id, product_name, quantity, unit_price)
              values (${lead.quote_id}, ${product.id}, ${it.name}, ${it.quantity}, ${unit})`;
          }
          await tx`
            update melhoraco.quotes set notes = coalesce(notes, '') || ${`\nCasa ${numero} (orçamento automático 15cm)`}, updated_at = now()
            where id = ${lead.quote_id}`;
        });
        if (lead.referral_code) await applyReferralDiscount(lead.quote_id, lead.referral_code);
        itemsOk = true;
      }
    } catch (e) {
      console.error("auto-price items", e);
    }
  }
  const link = withLink && itemsOk ? await quoteLinkFor(lead.quote_id) : null;
  if (link) body = withCheckoutLink(body, link);
  const sent = await sendEvolutionText(sql, phone, body, { automation: "auto_price", numero, houses: next, ...(link ? { link: true } : {}) });
  if (!sent.ok) return console.error("auto-price", sent.error);
  await sql`update melhoraco.whatsapp_leads set houses = ${next} where contact_phone = ${phone}`;
  await sendFachadaPreview(phone, numero, 15, settings);
}

/** Link da página do orçamento (entrega ou retirada + pagamento). Pedido já pago: sem link. */
async function quoteLinkFor(quoteId: string | null): Promise<string | null> {
  if (!quoteId) return null;
  const [q] = await sql`
    select melhoraco.quote_page_url(id) as url from melhoraco.quotes
    where id = ${quoteId} and coalesce(payment_status, '') <> 'paid' and coalesce(status, '') <> 'aprovado'`;
  return q?.url ? String(q.url) : null;
}

/** Cliente disse que quer: manda o link da página do orçamento (uma vez a cada 30 min, no máximo). */
async function sendCloseLink(lead: any, phone: string) {
  const [recent] = await sql`
    select 1 from melhoraco.whatsapp_messages
    where contact_phone = ${phone} and direction = 'out' and raw->>'automation' = 'close_link'
      and sent_at > now() - interval '30 minutes' limit 1`;
  if (recent) return;
  const link = await quoteLinkFor(lead.quote_id);
  if (!link) return;
  const [{ total }] = await sql`select melhoraco.quote_total(${lead.quote_id})::float as total`;
  await new Promise((r) => setTimeout(r, 2500));
  const body = `Perfeito! 🙌${Number(total) > 0 ? ` Total: *${brlShort(Number(total))}*.` : ""}\n` +
    `É só abrir o link, escolher entrega ou retirada e pagar no Pix ou no cartão (até 3x sem juros):\n${link}`;
  const sent = await sendEvolutionText(sql, phone, body, { automation: "close_link", link: true });
  if (!sent.ok) console.error("close-link", sent.error);
}

/** Prévia da fachada: foto com o número do cliente em inox, logo depois do orçamento do robô. */
async function sendFachadaPreview(phone: string, numero: string, size: number, settings: AutomationSettings) {
  if (!settings.preview_enabled) return;
  await new Promise((r) => setTimeout(r, 2000));
  const url = previewUrl(Deno.env.get("SUPABASE_URL")!, numero, size);
  const caption = renderPreviewCaption(settings.preview_text, numero, size);
  const sent = await sendEvolutionMedia(sql, phone, url, caption, { automation: "preview", numero, size });
  if (!sent.ok) console.error("fachada-preview", sent.error);
}

/**
 * Cliente pediu 20/30 cm depois do orçamento do robô: refaz os itens no tamanho novo e manda o orçamento
 * novo (com a instalação somada, se ele já tinha escolhido). Mais de uma casa ou itens mexidos pelo
 * atendente: fica com o atendente.
 */
async function upgradeSize(lead: any, phone: string, size: 20 | 30, settings: AutomationSettings) {
  const houses: string[] = lead.houses ?? [];
  if (houses.length !== 1) return;
  const numero = houses[0];
  const [product] = await sql`
    select id, name, price from melhoraco.products
    where coalesce(hidden, false) = false and name ilike ${`%${size} cm%`} and name not ilike '%face%'
    order by sort_order nulls last limit 1`;
  if (!product?.price) return;
  const items = await sql`
    select qi.product_id, p.name from melhoraco.quote_items qi left join melhoraco.products p on p.id = qi.product_id
    where qi.quote_id = ${lead.quote_id}`;
  if (items.some((i: any) => !/^Números de inox (15|20|30) cm$/.test(i.name ?? ""))) return; // atendente mexeu
  if (items.length && items.every((i: any) => i.product_id === product.id)) return; // já está nesse tamanho
  const unit = Number(product.price);
  await sql.begin(async (tx: any) => {
    await tx`delete from melhoraco.quote_items where quote_id = ${lead.quote_id}`;
    for (const it of digitItems([numero], product.name)) {
      await tx`
        insert into melhoraco.quote_items (quote_id, product_id, product_name, quantity, unit_price)
        values (${lead.quote_id}, ${product.id}, ${it.name}, ${it.quantity}, ${unit})`;
    }
    await tx`
      update melhoraco.quotes set notes = coalesce(notes, '') || ${`\nCliente trocou para ${size}cm (orçamento automático)`}, updated_at = now()
      where id = ${lead.quote_id}`;
  });
  if (lead.referral_code) await applyReferralDiscount(lead.quote_id, lead.referral_code);
  const [q] = await sql`select coalesce(installation_fee, 0)::float as inst from melhoraco.quotes where id = ${lead.quote_id}`;
  if (Number(q?.inst) > 0 || lead.referral_code) {
    // Total com instalação ou desconto: manda o orçamento com o total do sistema, que é o que o link cobra.
    await sendInstallOrTotalQuote(lead, phone, settings, `${size}cm`);
    return;
  }
  await new Promise((r) => setTimeout(r, 3000));
  let body = renderSizeQuote(settings.size_quote_text, numero, size, unit);
  const link = await quoteLinkFor(lead.quote_id);
  if (link) body = withCheckoutLink(body, link);
  const sent = await sendEvolutionText(sql, phone, body, { automation: "auto_price", numero, size, upgrade: true });
  if (!sent.ok) return console.error("size-upgrade", sent.error);
  await sendFachadaPreview(phone, numero, size, settings);
}

/** Cliente escolheu a instalação: soma R$100 no pedido e manda o orçamento com o total novo. */
async function chooseInstall(lead: any, phone: string, settings: AutomationSettings) {
  const updated = await sql`
    update melhoraco.quotes set installation_required = true, installation_fee = ${INSTALL_FEE},
      notes = coalesce(notes, '') || ${"\nCliente escolheu instalação (R$100) pelo WhatsApp"}, updated_at = now()
    where id = ${lead.quote_id} and coalesce(installation_fee, 0) = 0 and coalesce(payment_status, '') <> 'paid'
    returning id`;
  if (!updated.length) return; // já tinha instalação ou já pagou: atendente
  await sendInstallOrTotalQuote(lead, phone, settings, null);
}

/** Orçamento com o total do sistema (itens + instalação − desconto), no padrão que o fechamento entende. */
async function sendInstallOrTotalQuote(lead: any, phone: string, settings: AutomationSettings, size: string | null) {
  const [{ total, inst }] = await sql`
    select melhoraco.quote_total(${lead.quote_id})::float as total, coalesce(installation_fee, 0)::float as inst
    from melhoraco.quotes where id = ${lead.quote_id}`;
  if (!Number(total)) return;
  await new Promise((r) => setTimeout(r, 3000));
  const t = Number(total);
  let body = Number(inst) > 0
    ? renderInstallQuote(settings.install_quote_text, t)
    : `Seu orçamento Melhoraço ✅\n\nCasa ${(lead.houses ?? []).join(", ")}${size ? ` · ${size} inox` : ""}\n\nTotal: por *${brlShort(t)}*\n💳 ou 3x de ${brlShort(t / 3)} sem juros no cartão\n\nPrefere Pix ou cartão?`;
  const link = await quoteLinkFor(lead.quote_id);
  if (link) body = withCheckoutLink(body, link);
  const sent = await sendEvolutionText(sql, phone, body, { automation: "auto_price", installation: Number(inst) > 0, size });
  if (!sent.ok) console.error("install-quote", sent.error);
}

/**
 * CEP que chegou antes do fechamento: vira o endereço do pedido (rua/bairro/cidade pelo ViaCEP) se o
 * atendente ainda não anotou nada. Não manda mensagem; devolve o lugar para decidir frete.
 */
async function saveCep(lead: any, cep: string): Promise<CepAddress | null> {
  const place = await lookupCep(cep);
  if (!place || !lead.quote_id) return place;
  const endereco = formatAddress(place, cep);
  const [q] = await sql`
    update melhoraco.quotes set delivery_address = ${endereco}, updated_at = now()
    where id = ${lead.quote_id} and coalesce(trim(delivery_address), '') = ''
    returning client_id`;
  if (q?.client_id) {
    await sql`update melhoraco.clients set cep = ${cep}, address = coalesce(nullif(address, ''), ${endereco.split(" – CEP")[0]}), updated_at = now()
              where id = ${q.client_id}`;
  }
  return place;
}

/** Endereço do pedido é só o do CEP (o robô anotou, ainda sem número e referência). */
async function hasCepOnlyAddress(quoteId: string): Promise<boolean> {
  const [q] = await sql`select delivery_address from melhoraco.quotes where id = ${quoteId}`;
  const addr = String(q?.delivery_address ?? "");
  return !!parseCep(addr) && !addr.includes(", nº ");
}

/** Depois do orçamento: se o CEP anotado é de fora de Fortaleza e região, já cota o frete (PAC/Sedex). */
async function followShipping(phone: string) {
  let [lead] = await sql`select * from melhoraco.whatsapp_leads where contact_phone = ${phone}`;
  if (!lead?.quote_id || lead.shipping_quote || !(lead.houses ?? []).length) return;
  const [q] = await sql`select delivery_address from melhoraco.quotes where id = ${lead.quote_id}`;
  const cep = parseCep(q?.delivery_address ?? null);
  if (cep) await shippingQuote(lead, phone, cep).catch((e) => console.error("frete-auto", e));
}

/** Cota PAC e Sedex para o CEP do cliente; false quando é local, falta configuração ou a cotação falha (fica com o atendente). */
async function shippingQuote(lead: any, phone: string, cep: string): Promise<boolean> {
  const [settings] = await sql`select * from melhoraco.shipping_settings where id = 1` as unknown as ShippingSettings[];
  if (!settings?.enabled || !settings.origin_cep) return false;
  const token = await appSecret(sql, "melhor_envio_token");
  if (!token) return false;
  const place = await lookupCep(cep);
  if (!place || isLocalCity(place.city, place.uf)) return false;
  const items = lead.quote_id ? await sql`select product_name from melhoraco.quote_items where quote_id = ${lead.quote_id}` : [];
  const digits = (lead.houses ?? []).join("").length;
  const pkg = packageFor(settings, digits, sizeFromItems(items.map((i: any) => i.product_name)));
  if (!pkg) return false;
  const q = await quoteMelhorEnvio(token, settings.origin_cep.replace(/\D/g, ""), cep, pkg, Number(settings.extra_fee) || 0);
  if (!q.ok) {
    console.error("frete", q.error);
    return false;
  }
  await new Promise((r) => setTimeout(r, 3000));
  const body = renderShippingQuote(settings.quote_text, place.city, place.uf, q.options);
  const sent = await sendEvolutionText(sql, phone, body, { automation: "shipping_quote", cep });
  if (!sent.ok) return false;
  await sql`update melhoraco.whatsapp_leads set shipping_quote = ${sql.json({ cep, ...place, options: q.options, at: new Date().toISOString() } as any)}
            where contact_phone = ${phone}`;
  if (lead.quote_id) {
    await sql`update melhoraco.quotes set notes = coalesce(notes, '') || ${`\nCEP ${cep} (${place.city}/${place.uf}): frete cotado pelos Correios`}, updated_at = now()
              where id = ${lead.quote_id}`;
  }
  return true;
}

/** Cliente escolheu PAC ou Sedex: põe o frete no orçamento e manda o total novo (no padrão do orçamento, para o fechamento seguir). */
async function shippingChoice(lead: any, phone: string, service: "pac" | "sedex") {
  const option = (lead.shipping_quote?.options ?? []).find((o: ShippingOption) => o.service === service) as ShippingOption | undefined;
  if (!option || !lead.quote_id) return;
  const [settings] = await sql`select choice_text from melhoraco.shipping_settings where id = 1`;
  if (!settings?.choice_text) return;
  await sql`update melhoraco.quotes set delivery_fee = ${option.price}, delivery_required = true,
              notes = coalesce(notes, '') || ${`\nFrete ${option.label}: ${option.price} (${lead.shipping_quote.city}/${lead.shipping_quote.uf})`}, updated_at = now()
            where id = ${lead.quote_id}`;
  const [{ total }] = await sql`select melhoraco.quote_total(${lead.quote_id})::float as total`;
  await new Promise((r) => setTimeout(r, 2500));
  const body = renderShippingChoice(settings.choice_text, option, Number(total));
  // Marcado como orçamento do robô: "pix"/"cartão" em seguida fecham com o total já com frete.
  const sent = await sendEvolutionText(sql, phone, body, { automation: "auto_price", shipping: option.service });
  if (sent.ok) await sql`update melhoraco.whatsapp_leads set shipping_choice = ${service} where contact_phone = ${phone}`;
}

/** CEP depois do fechamento: preenche rua, bairro e cidade no pedido (se ainda vazio) e pede número e referência. */
async function addressFromCep(lead: any, phone: string, cep: string, settings: AutomationSettings): Promise<boolean> {
  const [quote] = await sql`select delivery_address, client_id from melhoraco.quotes where id = ${lead.quote_id}`;
  const addr = (quote?.delivery_address ?? "").trim();
  // Atendente já anotou o endereço; o que o robô anotou pelo CEP (sem nº) com o mesmo CEP pode ser refeito.
  if (!quote || (addr && !(parseCep(addr) === cep && !addr.includes(", nº ")))) return false;
  const place = await lookupCep(cep);
  if (!place) return false;
  const endereco = formatAddress(place, cep);
  await sql`update melhoraco.quotes set delivery_address = ${endereco}, updated_at = now() where id = ${lead.quote_id}`;
  if (quote.client_id) {
    await sql`update melhoraco.clients set cep = ${cep}, address = coalesce(nullif(address, ''), ${endereco.split(" – CEP")[0]}), updated_at = now()
              where id = ${quote.client_id}`;
  }
  await new Promise((r) => setTimeout(r, 2500));
  const body = settings.address_reply_text.replace(/\{endereco\}/g, () => endereco);
  const sent = await sendEvolutionText(sql, phone, body, { automation: "address", cep });
  if (sent.ok) await sql`update melhoraco.whatsapp_leads set address_asked_at = now() where contact_phone = ${phone}`;
  return true;
}

/** Número e referência depois do endereço pelo CEP: completa o pedido e o cadastro e confirma. */
async function saveAddressDetails(lead: any, phone: string, d: { number: string; reference: string }, settings: AutomationSettings) {
  const extra = `, nº ${d.number}${d.reference ? ` (${d.reference})` : ""}`;
  const [quote] = await sql`
    update melhoraco.quotes set delivery_address = regexp_replace(coalesce(delivery_address, ''), ' – CEP', ${extra + " – CEP"}), updated_at = now()
    where id = ${lead.quote_id} returning client_id`;
  if (quote?.client_id) {
    await sql`update melhoraco.clients set address_number = ${d.number}, address_complement = ${d.reference || null}, updated_at = now()
              where id = ${quote.client_id}`;
  }
  await sql`update melhoraco.whatsapp_leads set address_done_at = now() where contact_phone = ${phone}`;
  if (!settings.address_done_text?.trim()) return;
  await new Promise((r) => setTimeout(r, 2000));
  await sendEvolutionText(sql, phone, settings.address_done_text, { automation: "address_done" });
}

/** Link curto de pagamento do orçamento (total ou sinal de 50%). */
async function createLinkFor(quoteId: string, kind: "total" | "sinal" = "total"): Promise<string | null> {
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/melhoraco-infinitypay-create-link`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
    body: JSON.stringify({ quoteId, kind, redirectUrl: `https://melhoraco.vercel.app/sistema/pedido/${quoteId}/sucesso` }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out?.url) {
    console.error("payment-link", kind, res.status, out?.error);
    return null;
  }
  return out.short_url || out.url;
}

/** Orçamento de 20/30 cm pelo preço do catálogo (só a primeira casa, enquanto a conversa está com o robô). */
async function autoSizePrice(lead: any, phone: string, numero: string, size: number, quoteMsg: { automation: string | null } | null, settings: AutomationSettings) {
  if ((lead.houses ?? []).length || lead.closing_sent_at) return; // já tem orçamento: é com o atendente
  if (quoteMsg && quoteMsg.automation !== "auto_price") return;
  const [product] = await sql`
    select id, name, price from melhoraco.products
    where coalesce(hidden, false) = false and name ilike ${`%${size} cm%`} and name not ilike '%face%'
    order by sort_order nulls last limit 1`;
  if (!product?.price) return;
  const unit = Number(product.price);
  await new Promise((r) => setTimeout(r, 4000));
  let body = renderSizeQuote(settings.size_quote_text, numero, size, unit);
  if (lead.referral_code) body += `\n\n${referralLine(lead.referral_code, Math.round(numero.length * unit * 90) / 100)}`;
  // Itens primeiro: o link do orçamento tem que abrir com o pedido já certo.
  let itemsOk = false;
  if (lead.quote_id) {
    try {
      await sql.begin(async (tx: any) => {
        await tx`delete from melhoraco.quote_items where quote_id = ${lead.quote_id}`;
        for (const it of digitItems([numero], product.name)) {
          await tx`
            insert into melhoraco.quote_items (quote_id, product_id, product_name, quantity, unit_price)
            values (${lead.quote_id}, ${product.id}, ${it.name}, ${it.quantity}, ${unit})`;
        }
        await tx`
          update melhoraco.quotes set notes = coalesce(notes, '') || ${`\nCasa ${numero} (orçamento automático ${size}cm)`}, updated_at = now()
          where id = ${lead.quote_id}`;
      });
      if (lead.referral_code) await applyReferralDiscount(lead.quote_id, lead.referral_code);
      itemsOk = true;
    } catch (e) {
      console.error("size-price items", e);
    }
  }
  const link = itemsOk ? await quoteLinkFor(lead.quote_id) : null;
  if (link) body = withCheckoutLink(body, link);
  const sent = await sendEvolutionText(sql, phone, body, { automation: "auto_price", numero, size, ...(link ? { link: true } : {}) });
  if (!sent.ok) return console.error("size-price", sent.error);
  await sql`update melhoraco.whatsapp_leads set houses = ${[numero]} where contact_phone = ${phone}`;
  await sendFachadaPreview(phone, numero, size, settings);
}

/**
 * Dúvida fora do roteiro: pergunta à IA (Groq, plano gratuito) com a base de conhecimento da tela de
 * Automação. Só responde quando a IA diz que tem certeza; no máximo 3 respostas por contato em 24h.
 */
async function aiReply(lead: any, phone: string, text: string | null, quoteMsg: { body: string } | null, settings: AutomationSettings) {
  const question = (text ?? "").trim();
  if (question.length < 8 || question.length > 400 || lead.closing_sent_at) return;
  const [{ n }] = await sql`
    select count(*)::int as n from melhoraco.whatsapp_messages
    where contact_phone = ${phone} and direction = 'out' and raw->>'automation' = 'ai' and sent_at > now() - interval '24 hours'`;
  if (n >= 3) return;
  const key = await appSecret(sql, "groq_api_key");
  if (!key) return;
  const history = await sql`
    select direction, body from melhoraco.whatsapp_messages
    where contact_phone = ${phone} and body is not null order by sent_at desc limit 8`;
  const conversa = [...history].reverse().map((m: any) => `${m.direction === "in" ? "Cliente" : "Loja"}: ${String(m.body).slice(0, 300)}`).join("\n");
  const total = quoteMsg ? quoteValues(quoteMsg.body).total : null;
  const system = [
    "Você é atendente da Melhoraço no WhatsApp. Responda em português do Brasil, curto (até 3 frases), simpático.",
    "Regras:",
    "1) Use SOMENTE fatos escritos em INFORMAÇÕES. Nunca deduza, nunca diga que a loja NÃO faz algo que não esteja escrito.",
    "2) Se QUALQUER parte da mensagem não for respondida pelas INFORMAÇÕES, responda confiante=false.",
    "3) Pedido de desconto, negociação de preço, reclamação, saudação, endereço ou dados pessoais: confiante=false.",
    "4) Mais de uma pergunta na mesma mensagem: só confiante=true se TODAS estiverem nas INFORMAÇÕES.",
    "5) Nunca peça dados de cartão.",
    'Responda APENAS com JSON: {"confiante": true|false, "resposta": "texto"}',
    "",
    "INFORMAÇÕES:",
    settings.ai_knowledge,
    total ? `Orçamento atual do cliente: ${total}.` : "",
  ].join("\n");
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "openai/gpt-oss-120b",
        temperature: 0.1,
        max_tokens: 800,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: `Conversa até agora:\n${conversa}\n\nÚltima mensagem do cliente: ${question}` },
        ],
      }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return console.error("ai-reply", res.status, out?.error?.message);
    const answer = parseAiAnswer(out?.choices?.[0]?.message?.content);
    if (!answer) return;
    await new Promise((r) => setTimeout(r, 2500));
    await sendEvolutionText(sql, phone, answer, { automation: "ai", question: question.slice(0, 200) });
  } catch (e) {
    console.error("ai-reply", e);
  }
}

/**
 * Link curto de pagamento (Pix ou cartão) do orçamento do lead, só quando o orçamento do sistema
 * tem o mesmo total da mensagem; senão null (fica com a chave Pix ou com o atendente).
 */
async function paymentLinkFor(lead: any, total: number): Promise<string | null> {
  if (!lead.quote_id) return null;
  // Total do sistema (itens + taxas − desconto de indicação) tem que bater com o da mensagem.
  const [{ sum }] = await sql`select melhoraco.quote_total(${lead.quote_id})::float as sum`;
  if (Math.abs(Number(sum) - total) > 0.01) return null;
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/melhoraco-infinitypay-create-link`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
    body: JSON.stringify({ quoteId: lead.quote_id, redirectUrl: `https://melhoraco.vercel.app/sistema/pedido/${lead.quote_id}/sucesso` }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out?.url) {
    console.error("payment-link", res.status, out?.error);
    return null;
  }
  return out.short_url || out.url;
}

/**
 * Cliente respondeu "pix" ou "cartão" depois do orçamento: manda o fechamento do roteiro.
 * Pix usa o total da mensagem de orçamento; cartão gera o link da InfinityPay só quando o
 * orçamento do sistema tem o mesmo total (senão fica com o atendente).
 */
async function autoClosing(lead: any, phone: string, method: "pix" | "cartao", quoteBody: string, settings: AutomationSettings) {
  const total = brlToNumber(quoteValues(quoteBody).total);
  if (!total) return;
  const link = await paymentLinkFor(lead, total);
  let body: string;
  if (method === "pix") {
    // Pix sempre pelo link (taxa zero e confirmação automática). Sem link, fica com o atendente.
    if (!link) return;
    body = pixLinkClosingMessage(total, link);
  } else {
    if (!link) return;
    body = cardClosingMessage(total, link);
  }
  body = withUpsell(body, settings.closing_upsell_text); // oferta de instalação
  await new Promise((r) => setTimeout(r, 3000));
  const sent = await sendEvolutionText(sql, phone, body, { automation: `closing_${method}` });
  if (sent.ok) {
    await sql`update melhoraco.whatsapp_leads set closing_sent_at = now(), closing_method = ${method} where contact_phone = ${phone}`;
  }
}

/** Áudio vira texto (Groq); foto vai para as fotos do cliente e é conferida como comprovante Pix. */
async function prepareInbound(phone: string, d: any, type: string, text: string | null, media = true): Promise<{ kind: string; body: string | null }> {
  let kind = type;
  let body = text;
  if (type === "audio" && !d.transcript) {
    // Transcreve o áudio e trata como mensagem escrita; sem transcrição, segue como áudio.
    const transcript = await transcribeWhatsAppAudio(sql, { key: d.key, message: d.message }, d.message?.audioMessage?.seconds);
    if (transcript) {
      kind = "text";
      body = transcript;
      await sql`
        update melhoraco.whatsapp_messages
        set body = ${`🎤 ${transcript}`}, raw = raw || ${sql.json({ transcript })}
        where wa_message_id = ${d.key.id}`;
    }
  } else if (type === "audio" && d.transcript) {
    kind = "text";
    body = d.transcript;
  }
  if (type === "image" && media) {
    await saveCustomerPhoto(phone, d.key.id, d.message?.imageMessage?.caption ?? null, { key: d.key, message: d.message }).catch((e) => console.error("photo", e));
    await handlePixReceipt(phone, d.key.id, { key: d.key, message: d.message }).catch((e) => console.error("pix-receipt", e));
  }
  return { kind, body };
}

/**
 * Orçamento em aberto de um contato que ainda não é lead (conversa que o atendente começou): vira
 * lead ligado ao orçamento para o robô continuar. Lead parado só por idade volta a ser acompanhado.
 */
async function adoptLead(phone: string, pushName: string | null): Promise<boolean> {
  const [q] = await sql`
    select q.id, q.client_id from melhoraco.quotes q join melhoraco.clients c on c.id = q.client_id
    where right(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g'), 8) = ${phone.slice(-8)}
      and q.status = 'pendente' and q.created_at > now() - interval '30 days'
    order by q.created_at desc limit 1`;
  if (!q) return false;
  await sql`
    insert into melhoraco.whatsapp_leads (contact_phone, contact_name, first_text, from_ad, client_id, quote_id, auto_reply_at)
    values (${phone}, ${pushName}, '[retomado pelo robô]', false, ${q.client_id}, ${q.id}, now())
    on conflict (contact_phone) do update set stopped_at = null, stop_reason = null,
      quote_id = coalesce(melhoraco.whatsapp_leads.quote_id, excluded.quote_id),
      client_id = coalesce(melhoraco.whatsapp_leads.client_id, excluded.client_id)
    where melhoraco.whatsapp_leads.stop_reason = 'mais de 14 dias' or melhoraco.whatsapp_leads.stopped_at is null`;
  return true;
}

/**
 * Retomada (chamada pelo cron): pega as mensagens do cliente que ficaram sem resposta (depois da
 * última mensagem da loja, até 7 dias) e passa pelo robô como se tivessem acabado de chegar, juntas.
 * Devolve quantas mensagens a loja mandou para o contato durante a retomada.
 */
async function replayUnanswered(phone: string, adopt: boolean): Promise<{ sent: number; messages: number }> {
  const started = new Date().toISOString();
  const burst = await sql`
    select wa_message_id, message_type, body, contact_name, sent_at, raw,
      created_at - sent_at > interval '10 minutes' as late
    from melhoraco.whatsapp_messages
    where contact_phone = ${phone} and direction = 'in' and sent_at > now() - interval '7 days'
      and message_type not in ('reaction', 'protocol')
      and sent_at > coalesce((select max(sent_at) from melhoraco.whatsapp_messages where contact_phone = ${phone} and direction = 'out'), '-infinity')
    order by sent_at`;
  if (!burst.length) return { sent: 0, messages: 0 };
  const texts: string[] = [];
  let kind = "unknown";
  let firstAd: any = null;
  for (const m of burst) {
    const d = m.raw ?? {};
    if (!d.key) d.key = { id: m.wa_message_id };
    // Foto que chegou na hora já foi tratada pelo webhook; só as atrasadas (queda) passam agora.
    const prepared = await prepareInbound(phone, d, m.message_type, m.body, !!m.late);
    if (prepared.body && !/^\[(imagem|vídeo|figurinha|áudio)\]$/.test(prepared.body)) texts.push(prepared.body);
    kind = prepared.kind;
    if (!firstAd && adInfo(d)) firstAd = d;
  }
  const last = burst[burst.length - 1];
  const pushName = [...burst].reverse().find((m: any) => m.contact_name)?.contact_name ?? null;
  if (adopt) await adoptLead(phone, pushName);
  const text = texts.join("\n").slice(0, 1000) || last.body;
  await handleInbound(phone, pushName, text, firstAd ?? last.raw ?? {}, last.wa_message_id, texts.length ? "text" : kind, {
    since: new Date(burst[0].sent_at).toISOString(),
  });
  const [{ n }] = await sql`
    select count(*)::int as n from melhoraco.whatsapp_messages
    where contact_phone = ${phone} and direction = 'out' and sent_at >= ${started}`;
  return { sent: n, messages: burst.length };
}

const STATUS: Record<string, string> = {
  ERROR: "failed", PENDING: "sent", SERVER_ACK: "sent", DELIVERY_ACK: "delivered", READ: "read", PLAYED: "read",
  "0": "failed", "1": "sent", "2": "sent", "3": "delivered", "4": "read", "5": "read",
};

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method !== "POST") return new Response("ok", { status: 200 });
  const expected = await secret("evolution_webhook_secret");
  if (!expected || url.searchParams.get("s") !== expected) return new Response("forbidden", { status: 403 });

  let payload: any;
  try { payload = await req.json(); } catch { return new Response("bad json", { status: 400 }); }

  // Retomada pedida pelo cron (mesmo segredo do webhook). Não entra no log de eventos da Evolution.
  if (payload?.event === "melhoraco.replay") {
    const phone = String(payload.phone ?? "");
    if (!phone || phone.startsWith("lid:")) return new Response(JSON.stringify({ error: "phone" }), { status: 400 });
    try {
      const out = await replayUnanswered(phone, !!payload.adopt);
      return new Response(JSON.stringify({ ok: true, ...out }), { headers: { "Content-Type": "application/json" } });
    } catch (e) {
      console.error("replay", e);
      return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "Content-Type": "application/json" } });
    }
  }

  let error: string | null = null;
  try {
    const event = String(payload.event ?? "").toLowerCase().replace(/_/g, ".");
    const items: any[] = Array.isArray(payload.data) ? payload.data : payload.data ? [payload.data] : [];

    if (event === "messages.upsert") {
      for (const d of items) {
        const phone = phoneFrom(d.key);
        if (!phone || !d.key?.id) continue;
        const { type, text } = bodyOf(d.message);
        if (type === "protocol" || type === "reaction") continue;
        const ts = Number(d.messageTimestamp) || Math.floor(Date.now() / 1000);
        const fromMe = !!d.key.fromMe;
        await sql`
          insert into melhoraco.whatsapp_messages
            (wa_message_id, direction, contact_phone, contact_name, message_type, body, status, sent_at, raw)
          values (${d.key.id}, ${fromMe ? "out" : "in"}, ${phone}, ${fromMe ? null : d.pushName ?? null}, ${type}, ${text},
                  ${fromMe ? "sent" : null}, to_timestamp(${ts}), ${sql.json(d)})
          on conflict (wa_message_id) do nothing`;
        // Só mensagens novas (não as de sincronização) disparam a automação.
        // Mensagens atrasadas (sincronização depois de uma queda) ficam para a retomada do cron.
        if (!fromMe && Date.now() / 1000 - ts < 600) {
          const job = (async () => {
            const { kind, body } = await prepareInbound(phone, d, type, text);
            await handleInbound(phone, d.pushName ?? null, body, d, d.key.id, kind);
          })().catch((e) => console.error("automation", e));
          if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(job); else await job;
        }
      }
    } else if (event === "messages.update") {
      for (const d of items) {
        const id = d.keyId ?? d.key?.id ?? d.messageId;
        const st = STATUS[String(d.status ?? d.update?.status ?? "")];
        if (!id || !st) continue;
        await sql`update melhoraco.whatsapp_messages set status = ${st}, status_updated_at = now() where wa_message_id = ${id}`;
      }
    }
  } catch (e) {
    error = String(e);
  }

  await sql`insert into melhoraco.whatsapp_webhook_events (payload, signature_ok, error) values (${sql.json({ source: "evolution", event: payload.event, instance: payload.instance, data: payload.data })}, true, ${error})`;
  return new Response("ok", { status: 200 });
});
