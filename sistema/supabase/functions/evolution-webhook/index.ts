// Recebe eventos da Evolution API (WhatsApp Web, não oficial) e grava em melhoraco.whatsapp_messages.
// Publicado como "melhoraco-evolution-webhook" sem JWT; exige ?s=<evolution_webhook_secret>.
/* eslint-disable @typescript-eslint/no-explicit-any -- payloads da Evolution API não têm tipos */
import postgres from "npm:postgres@3.4.4";
import {
  adInfo, fillQuoteTemplate, fillTemplate, firstName, isStopRequest, matchesKeywords, parseHouseNumber, QUOTE_MARKER,
  type AutomationSettings,
} from "../_shared/whatsappAutomation.ts";
import { sendEvolutionMedia, sendEvolutionText } from "../_shared/evolutionSend.ts";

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

/**
 * Lead novo pelo WhatsApp: primeira mensagem de alguém que não é cliente, vinda de anúncio
 * ou com palavra de interesse. Registra o lead, cria o orçamento e manda a resposta automática
 * (cada parte só se estiver ligada na tela de Automação).
 */
async function handleInbound(phone: string, pushName: string | null, text: string | null, raw: any, waId: string) {
  if (phone.startsWith("lid:")) return;
  const [settings] = await sql`select * from melhoraco.whatsapp_automation where id = 1` as unknown as AutomationSettings[];
  if (!settings) return;

  const [lead] = await sql`select contact_phone, stopped_at, quote_id from melhoraco.whatsapp_leads where contact_phone = ${phone}`;
  if (lead) {
    if (lead.stopped_at) return;
    if (isStopRequest(text)) {
      await sql`update melhoraco.whatsapp_leads set stopped_at = now(), stop_reason = 'cliente pediu para parar' where contact_phone = ${phone}`;
      return;
    }
    if (settings.auto_price_enabled) await autoPrice(phone, text, lead.quote_id, settings);
    return;
  }

  const [{ n }] = await sql`select count(*)::int as n from melhoraco.whatsapp_messages where contact_phone = ${phone} and wa_message_id <> ${waId}`;
  if (n > 0) return; // já conversava antes: não é lead novo
  const key = phone.slice(-8);
  const [known] = await sql`select id from melhoraco.clients where right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 8) = ${key} limit 1`;
  if (known) return; // cliente cadastrado: atendimento humano

  const ad = adInfo(raw);
  if (!ad && !matchesKeywords(text, settings.lead_keywords)) return;

  const inserted = await sql`
    insert into melhoraco.whatsapp_leads (contact_phone, contact_name, first_text, from_ad, ad_info)
    values (${phone}, ${pushName}, ${text}, ${!!ad}, ${ad ? sql.json(ad) : null})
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

  if (settings.auto_reply_enabled) {
    // Como no roteiro: o vídeo/foto primeiro, depois o texto da abertura.
    if (settings.opening_media_url) {
      const media = await sendEvolutionMedia(sql, phone, settings.opening_media_url, "", { automation: "opening_media" });
      if (!media.ok) console.error("opening-media", media.error);
    }
    const body = fillTemplate(settings.auto_reply_text, firstName(pushName));
    const sent = await sendEvolutionText(sql, phone, body, { automation: "auto_reply" });
    if (sent.ok) await sql`update melhoraco.whatsapp_leads set auto_reply_at = now() where contact_phone = ${phone}`;
    else console.error("auto-reply", sent.error);
  }
}

/**
 * Orçamento na hora: lead respondeu com o número da casa e ainda não recebeu orçamento.
 * Calcula 15cm inox (preço e "de" do catálogo), manda a mensagem do /interno e lança o item no orçamento.
 */
async function autoPrice(phone: string, text: string | null, quoteId: string | null, settings: AutomationSettings) {
  const house = parseHouseNumber(text);
  if (!house) return;
  const [already] = await sql`
    select 1 from melhoraco.whatsapp_messages
    where contact_phone = ${phone} and direction = 'out'
      and translate(lower(coalesce(body, '')), 'çã', 'ca') like ${"%" + QUOTE_MARKER + "%"} limit 1`;
  if (already) return; // já recebeu orçamento: segue com o atendente
  const [product] = await sql`
    select id, name, price, compare_at_price from melhoraco.products
    where coalesce(hidden, false) = false and name ilike '%15 cm%' and name not ilike '%face%'
    order by sort_order nulls last limit 1`;
  if (!product?.price) return;
  const unit = Number(product.price);
  const full = Number(product.compare_at_price ?? product.price);
  await new Promise((r) => setTimeout(r, 4000)); // tempo de "calcular"
  const body = fillQuoteTemplate(settings.price_quote_text, house.numero, house.digitos, unit, full);
  const sent = await sendEvolutionText(sql, phone, body, { automation: "auto_price", numero: house.numero });
  if (!sent.ok) return console.error("auto-price", sent.error);
  if (quoteId) {
    try {
      const [{ n }] = await sql`select count(*)::int as n from melhoraco.quote_items where quote_id = ${quoteId}`;
      if (n === 0) {
        await sql`
          insert into melhoraco.quote_items (quote_id, product_id, product_name, quantity, unit_price)
          values (${quoteId}, ${product.id}, ${product.name}, ${house.digitos}, ${unit})`;
        await sql`
          update melhoraco.quotes set notes = coalesce(notes, '') || ${`\nNúmero da casa: ${house.numero} (orçamento automático 15cm)`}, updated_at = now()
          where id = ${quoteId}`;
      }
    } catch (e) {
      console.error("auto-price item", e);
    }
  }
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
        if (!fromMe && Date.now() / 1000 - ts < 600) {
          const job = handleInbound(phone, d.pushName ?? null, text, d, d.key.id).catch((e) => console.error("automation", e));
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
