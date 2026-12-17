// Instagram da Melhoraço (publicado como "melhoraco-instagram-webhook", sem JWT: a Meta não manda login).
//   GET  ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…  → confirmação do webhook (painel da Meta).
//   POST (Meta, assinado com X-Hub-Signature-256 = HMAC do corpo com o app secret do Instagram):
//     comentário num post → se tiver intenção de compra, responde em público e manda 1 mensagem no Direct;
//     mensagem no Direct → guarda na caixa de conversas (contact_phone 'ig:<id>') e o robô faz o orçamento
//     com o link da página (mesmos textos e preços do WhatsApp).
//   POST ?refresh=1 com x-cron-secret (pg_cron semanal) → renova o token de 60 dias (só no modo login do Instagram).
//   POST ?subscribe=1 com x-cron-secret → inscreve a Página no app (modo login unificado; faz uma vez).
// Chaves em melhoraco.app_secrets: instagram_access_token, instagram_app_secret, instagram_verify_token.
// Dois modos:
//   - login do Instagram (padrão): token do Instagram, graph.instagram.com, envia em me/messages.
//   - login unificado (app novo da Meta, via Facebook): com a chave instagram_page_id preenchida,
//     instagram_access_token é o token do usuário do sistema (não expira); a função pega o token da
//     Página com ele e usa graph.facebook.com, enviando em <page_id>/messages.
// deno-lint-ignore-file no-explicit-any
/* eslint-disable @typescript-eslint/no-explicit-any -- cliente postgres.js e payloads da Meta sem tipos */
import postgres from "npm:postgres@3.4.4";
import { appSecret } from "../_shared/evolutionSend.ts";
import {
  detectSizeUpgrade, detectWantsToClose, digitItems, firstName, fillTemplate, houseNumberInSentence,
  parseHouseNumber, parseSizedHouse, renderHousesQuote, renderSizeQuote, withCheckoutLink, brlShort,
} from "../_shared/whatsappAutomation.ts";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false });
const IG_GRAPH = "https://graph.instagram.com/v25.0";
const FB_GRAPH = "https://graph.facebook.com/v25.0";
const ADMIN_ROLE = "admin";
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

async function validSignature(raw: string, header: string | null): Promise<boolean> {
  const secret = await appSecret(sql, "instagram_app_secret");
  if (!secret || !header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  const got = header.slice(7);
  if (got.length !== hex.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

let pageTokenCache: { token: string; at: number } | null = null;

/** Endereço, token e caminho de envio conforme o modo (login do Instagram ou login unificado). */
async function igApi(): Promise<{ base: string; token: string | null; sendPath: string; pageId: string | null }> {
  const token = await appSecret(sql, "instagram_access_token");
  const pageId = await appSecret(sql, "instagram_page_id");
  if (!pageId) return { base: IG_GRAPH, token, sendPath: "me/messages", pageId: null };
  if (!token) return { base: FB_GRAPH, token: null, sendPath: `${pageId}/messages`, pageId };
  if (!pageTokenCache || Date.now() - pageTokenCache.at > 3600_000) {
    const r = await fetch(`${FB_GRAPH}/${pageId}?fields=access_token`, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
    const out = await r?.json().catch(() => ({}));
    if (out?.access_token) pageTokenCache = { token: out.access_token, at: Date.now() };
    else console.error("ig-page-token", JSON.stringify(out?.error ?? out ?? "sem resposta"));
  }
  return { base: FB_GRAPH, token: pageTokenCache?.token ?? null, sendPath: `${pageId}/messages`, pageId };
}

async function graph(path: string, body: Record<string, unknown>) {
  const api = await igApi();
  const token = api.token;
  if (!token) return { ok: false, out: { error: { message: "sem token do Instagram" } } };
  const res = await fetch(`${api.base}/${path === "me/messages" ? api.sendPath : path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  return { ok: res.ok && !out?.error, out };
}

/** Manda texto no Direct (para o usuário ou como resposta privada a um comentário) e guarda na caixa de conversas. */
async function sendDm(recipient: { id: string } | { comment_id: string }, igsid: string, text: string, meta: Record<string, unknown>) {
  const r = await graph("me/messages", { recipient, message: { text } });
  if (!r.ok) {
    console.error("ig-send", JSON.stringify(r.out?.error ?? r.out));
    return { ok: false as const, error: String(r.out?.error?.message ?? "erro do Instagram") };
  }
  const mid = r.out?.message_id ?? null;
  await sql`
    insert into melhoraco.whatsapp_messages
      (wa_message_id, direction, contact_phone, message_type, body, status, status_updated_at, sent_at, raw)
    values (${mid}, 'out', ${`ig:${igsid}`}, 'text', ${text}, 'sent', now(), now(),
            ${sql.json({ channel: "instagram", response: r.out, ...meta })})
    on conflict (wa_message_id) do nothing`;
  return { ok: true as const, mid };
}

function matchesKeywords(text: string, keywords: string): boolean {
  const t = text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (/\d/.test(t)) return true; // número de casa no comentário
  return keywords.split(",").map((k) => k.trim().normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase())
    .filter(Boolean).some((k) => new RegExp(`(^|[^a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(t));
}

// ---------------------------------------------------------------- comentários
async function handleComment(ownId: string, v: any, settings: any) {
  const commentId = String(v?.id ?? "");
  const from = v?.from ?? {};
  const igsid = String(from.id ?? "");
  const text = String(v?.text ?? "");
  if (!commentId || !igsid || igsid === ownId) return; // comentário da própria loja
  if (v?.parent_id) return; // resposta dentro de outro comentário: deixa com a equipe
  const matched = matchesKeywords(text, settings.ig_comment_keywords ?? "");
  const inserted = await sql`
    insert into melhoraco.instagram_comments (comment_id, media_id, igsid, username, text, matched)
    values (${commentId}, ${v?.media?.id ?? null}, ${igsid}, ${from.username ?? null}, ${text}, ${matched})
    on conflict (comment_id) do nothing returning comment_id`;
  if (!inserted.length || !matched) return;

  // Uma conversa por pessoa: quem já foi chamado no Direct nos últimos 7 dias não recebe de novo.
  const [recent] = await sql`
    select 1 from melhoraco.instagram_comments
    where igsid = ${igsid} and private_reply_at > now() - interval '7 days' limit 1`;

  const pub = settings.ig_comment_public_text?.trim();
  if (pub) {
    const r = await graph(`${commentId}/replies`, { message: pub });
    if (r.ok) await sql`update melhoraco.instagram_comments set public_reply_at = now() where comment_id = ${commentId}`;
    else await sql`update melhoraco.instagram_comments set error = ${String(r.out?.error?.message ?? "erro")} where comment_id = ${commentId}`;
  }
  if (recent) return;

  const dm = fillTemplate(settings.ig_comment_private_text ?? "", firstName(from.username ?? ""));
  await sql`
    insert into melhoraco.instagram_threads (igsid, username, from_comment_id) values (${igsid}, ${from.username ?? null}, ${commentId})
    on conflict (igsid) do update set username = coalesce(excluded.username, melhoraco.instagram_threads.username), updated_at = now()`;
  const sent = await sendDm({ comment_id: commentId }, igsid, dm, { automation: "ig_comment", comment_id: commentId });
  await sql`update melhoraco.instagram_comments set private_reply_at = ${sent.ok ? sql`now()` : null},
              error = ${sent.ok ? null : sent.error} where comment_id = ${commentId}`;
}

// ---------------------------------------------------------------- Direct
async function ensureQuote(thread: any): Promise<string | null> {
  if (thread.quote_id) {
    const [q] = await sql`select id from melhoraco.quotes where id = ${thread.quote_id}
                           and coalesce(payment_status, '') <> 'paid' and coalesce(status, '') = 'pendente'`;
    if (q) return q.id;
  }
  const [admin] = await sql`select user_id from melhoraco.user_roles where role = ${ADMIN_ROLE} order by user_id limit 1`;
  if (!admin) return null;
  let clientId = thread.client_id;
  if (!clientId) {
    const [c] = await sql`
      insert into melhoraco.clients (user_id, name, notes)
      values (${admin.user_id}, ${thread.username ? `@${thread.username}` : "Cliente do Instagram"}, ${"Cadastrado automaticamente pelo Instagram"})
      returning id`;
    clientId = c.id;
  }
  const [q] = await sql`
    insert into melhoraco.quotes (user_id, client_id, status, stage, source, lead_origin, is_lead, notes, next_follow_up_at)
    values (${admin.user_id}, ${clientId}, 'pendente', 'pendente', 'instagram', 'Instagram', true,
            ${`Criado automaticamente pela conversa do Instagram${thread.username ? ` (@${thread.username})` : ""}.`},
            (now() at time zone 'America/Fortaleza')::date + 1)
    returning id`;
  await sql`update melhoraco.instagram_threads set client_id = ${clientId}, quote_id = ${q.id}, updated_at = now() where igsid = ${thread.igsid}`;
  return q.id;
}

async function quoteLink(quoteId: string): Promise<string | null> {
  const [r] = await sql`select melhoraco.quote_page_url(${quoteId}) as url`;
  return r?.url ?? null;
}

async function product(size: number) {
  const [p] = await sql`
    select id, name, price, compare_at_price from melhoraco.products
    where coalesce(hidden, false) = false and name ilike ${`%${size} cm%`} and name not ilike '%face%'
    order by sort_order nulls last limit 1`;
  return p ?? null;
}

/** Orçamento de uma casa no tamanho pedido (15 cm na promoção), já com o link da página. */
async function sendQuote(thread: any, numero: string, size: number, settings: any) {
  const p = await product(size);
  if (!p?.price) return;
  const quoteId = await ensureQuote(thread);
  if (!quoteId) return;
  const unit = Number(p.price);
  await sql.begin(async (tx: any) => {
    await tx`delete from melhoraco.quote_items where quote_id = ${quoteId} and product_name ~* '^n[uú]meros de inox (15|20|30)\\s*cm'`;
    for (const it of digitItems([numero], p.name)) {
      await tx`insert into melhoraco.quote_items (quote_id, product_id, product_name, quantity, unit_price)
               values (${quoteId}, ${p.id}, ${it.name}, ${it.quantity}, ${unit})`;
    }
    await tx`update melhoraco.quotes set notes = coalesce(notes, '') || ${`\nCasa ${numero} (orçamento automático ${size}cm, Instagram)`},
               updated_at = now() where id = ${quoteId}`;
  });
  await sql`update melhoraco.instagram_threads set houses = ${[numero]}, updated_at = now() where igsid = ${thread.igsid}`;
  let body: string;
  if (size === 15) {
    const p20 = await product(20);
    body = renderHousesQuote(settings.price_quote_text, [numero], unit, Number(p.compare_at_price ?? p.price), p20?.price ? Number(p20.price) : null);
  } else {
    body = renderSizeQuote(settings.size_quote_text, numero, size, unit);
  }
  const link = await quoteLink(quoteId);
  if (link) body = withCheckoutLink(body, link);
  await sendDm({ id: thread.igsid }, thread.igsid, body, { automation: "auto_price", numero, size, link: !!link, quote_id: quoteId });
}

async function handleDm(ownId: string, ev: any, settings: any) {
  const igsid = String(ev?.sender?.id ?? "");
  const msg = ev?.message ?? {};
  const mid = msg?.mid ? String(msg.mid) : null;
  if (!igsid || !mid) return;
  if (msg.is_echo) {
    // Mensagem da loja (pelo app do Instagram ou pela API): guarda como enviada, sem robô.
    const to = String(ev?.recipient?.id ?? "");
    if (to && to !== ownId) {
      await sql`insert into melhoraco.whatsapp_messages (wa_message_id, direction, contact_phone, message_type, body, status, sent_at, raw)
                values (${mid}, 'out', ${`ig:${to}`}, 'text', ${msg.text ?? "[mídia]"}, 'sent', to_timestamp(${Number(ev.timestamp) / 1000}),
                        ${sql.json({ channel: "instagram", event: ev })})
                on conflict (wa_message_id) do nothing`;
    }
    return;
  }
  if (igsid === ownId) return;
  const text: string | null = msg.text ?? (msg.attachments?.length ? `[${msg.attachments[0]?.type ?? "mídia"}]` : null);

  let [thread] = await sql`select * from melhoraco.instagram_threads where igsid = ${igsid}`;
  if (!thread) {
    let username: string | null = null;
    const api = await igApi();
    if (api.token) {
      const r = await fetch(`${api.base}/${igsid}?fields=username,name`, { headers: { Authorization: `Bearer ${api.token}` } }).catch(() => null);
      const p = await r?.json().catch(() => ({}));
      username = p?.username ?? null;
    }
    [thread] = await sql`insert into melhoraco.instagram_threads (igsid, username) values (${igsid}, ${username})
                         on conflict (igsid) do update set updated_at = now() returning *`;
  }

  const stored = await sql`
    insert into melhoraco.whatsapp_messages (wa_message_id, direction, contact_phone, contact_name, message_type, body, sent_at, raw)
    values (${mid}, 'in', ${`ig:${igsid}`}, ${thread.username ? `@${thread.username}` : null}, ${msg.text ? "text" : "media"}, ${text},
            to_timestamp(${Number(ev.timestamp) / 1000}), ${sql.json({ channel: "instagram", event: ev })})
    on conflict (wa_message_id) do nothing returning id`;
  if (!stored.length || !msg.text || !settings.ig_enabled) return;
  if (Date.now() - Number(ev.timestamp) > 10 * 60_000) return; // mensagem antiga reenviada: só guarda

  // 1) "Quero" depois do orçamento: manda o link para fechar.
  if (thread.quote_id && detectWantsToClose(msg.text)) {
    if (thread.last_link_at && Date.now() - Date.parse(thread.last_link_at) < 30 * 60_000) return;
    const [q] = await sql`select melhoraco.quote_total(id)::float as total from melhoraco.quotes
                          where id = ${thread.quote_id} and coalesce(payment_status, '') <> 'paid' and coalesce(status, '') = 'pendente'`;
    const link = q ? await quoteLink(thread.quote_id) : null;
    if (!link) return;
    await sendDm({ id: igsid }, igsid,
      `Perfeito! 🙌${Number(q.total) > 0 ? ` Total: *${brlShort(Number(q.total))}*.` : ""}\nÉ só abrir o link, escolher entrega ou retirada e pagar no Pix ou no cartão (até 3x sem juros):\n${link}`,
      { automation: "close_link", link: true });
    await sql`update melhoraco.instagram_threads set last_link_at = now() where igsid = ${igsid}`;
    return;
  }

  // 2) Número da casa (com ou sem tamanho): orçamento com link.
  const sized = parseSizedHouse(msg.text);
  const plain = sized ? null : parseHouseNumber(msg.text);
  const inSentence = sized || plain ? null : houseNumberInSentence(msg.text);
  const house = sized ?? (plain ? { numero: plain.numero, size: 15 as const } : inSentence);
  if (house) {
    await new Promise((r) => setTimeout(r, 3000));
    await sendQuote(thread, house.numero, house.size, settings);
    return;
  }

  // 3) Já tem orçamento e pediu 20 ou 30 cm: refaz no tamanho.
  const upgrade = thread.houses?.length === 1 ? detectSizeUpgrade(msg.text) : null;
  if (upgrade) {
    await new Promise((r) => setTimeout(r, 3000));
    await sendQuote(thread, thread.houses[0], upgrade, settings);
  }
  // O resto fica com a equipe (o aviso "cliente esperando" já cobre).
}

// ---------------------------------------------------------------- entrada
async function refreshToken() {
  if (await appSecret(sql, "instagram_page_id")) return json({ ok: true, skipped: "login unificado: token do usuário do sistema não expira" });
  const token = await appSecret(sql, "instagram_access_token");
  if (!token) return json({ ok: true, skipped: "sem token" });
  const res = await fetch(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(token)}`);
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out?.access_token) return json({ ok: false, error: out?.error?.message ?? res.status }, 502);
  await sql`update melhoraco.app_secrets set value = ${out.access_token} where key = 'instagram_access_token'`;
  return json({ ok: true, expires_in: out.expires_in });
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET") {
    const expected = await appSecret(sql, "instagram_verify_token");
    if (url.searchParams.get("hub.mode") === "subscribe" && expected && url.searchParams.get("hub.verify_token") === expected) {
      return new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 });
    }
    return new Response("forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("ok", { status: 200 });

  if (url.searchParams.get("refresh") === "1") {
    const expected = await appSecret(sql, "automation_cron_secret");
    if (!expected || req.headers.get("x-cron-secret") !== expected) return json({ error: "forbidden" }, 403);
    return await refreshToken();
  }
  if (url.searchParams.get("subscribe") === "1") {
    const expected = await appSecret(sql, "automation_cron_secret");
    if (!expected || req.headers.get("x-cron-secret") !== expected) return json({ error: "forbidden" }, 403);
    const api = await igApi();
    if (!api.pageId || !api.token) return json({ ok: false, error: "falta instagram_page_id ou token" }, 400);
    const r = await fetch(`${FB_GRAPH}/${api.pageId}/subscribed_apps?subscribed_fields=messages,feed`, {
      method: "POST", headers: { Authorization: `Bearer ${api.token}` },
    });
    const out = await r.json().catch(() => ({}));
    return json({ ok: r.ok && !out?.error, result: out?.error ? { error: out.error.message } : out }, r.ok ? 200 : 502);
  }

  const raw = await req.text();
  if (!(await validSignature(raw, req.headers.get("x-hub-signature-256")))) return new Response("bad signature", { status: 401 });
  let payload: any;
  try { payload = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }

  const work = (async () => {
    const [settings] = await sql`select * from melhoraco.whatsapp_automation where id = 1`;
    if (!settings) return;
    for (const entry of payload?.entry ?? []) {
      const ownId = String(entry?.id ?? "");
      for (const ch of entry?.changes ?? []) {
        if (ch?.field === "comments" && settings.ig_enabled) await handleComment(ownId, ch.value, settings).catch((e) => console.error("ig-comment", e));
      }
      for (const ev of entry?.messaging ?? []) {
        if (ev?.message) await handleDm(ownId, ev, settings).catch((e) => console.error("ig-dm", e));
      }
    }
  })().catch((e) => console.error("ig-webhook", e));
  // @ts-ignore EdgeRuntime existe no Supabase
  typeof EdgeRuntime !== "undefined" ? EdgeRuntime.waitUntil(work) : await work;
  return new Response("ok", { status: 200 });
});
