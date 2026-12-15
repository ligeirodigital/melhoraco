// Envia uma resposta de texto pelo WhatsApp Cloud API (publicado como "melhoraco-whatsapp-send").
// Só para quem opera o sistema (admin ou editor de pedidos) e só dentro da janela de 24h
// aberta pela última mensagem do cliente — fora dela o Meta exige modelo pago.
import postgres from "npm:postgres@3.4.4";
import { createClient } from "npm:@supabase/supabase-js@2";

const GRAPH_VERSION = "v25.0";
const WINDOW_MS = 24 * 60 * 60 * 1000;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false });

async function secret(key: string): Promise<string | null> {
  const rows = await sql`select value from melhoraco.app_secrets where key = ${key} limit 1`;
  return rows.length ? (rows[0].value as string) : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Método não permitido" }, 405);

  let body: { to?: string; text?: string; quote_id?: string; status_id?: string; force?: boolean };
  try { body = await req.json(); } catch { return json({ error: "Pedido inválido" }, 400); }

  // Chamado pelo banco quando um orçamento manual é salvo (gatilho em quote_items, com o segredo do cron).
  const cronSecret = req.headers.get("x-cron-secret");
  if (cronSecret) {
    const expected = await secret("automation_cron_secret");
    if (!expected || cronSecret !== expected) return json({ error: "forbidden" }, 403);
    // Pagamento confirmado: o banco chama na hora (gatilho em whatsapp_status_queue).
    if (body.status_id) return await sendStatusNow(String(body.status_id));
    if (!body.quote_id) return json({ error: "Informe o orçamento" }, 400);
    return await sendQuote(String(body.quote_id), null);
  }

  const auth = req.headers.get("Authorization") ?? "";
  const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: auth } },
    db: { schema: "melhoraco" },
  });
  const { data: userData } = await userClient.auth.getUser();
  if (!userData?.user) return json({ error: "Faça login novamente" }, 401);
  const [{ data: admin }, { data: editor }] = await Promise.all([
    userClient.rpc("is_admin"),
    userClient.rpc("is_order_editor"),
  ]);
  if (!admin && !editor) return json({ error: "Sem permissão para responder no WhatsApp" }, 403);

  // Orçamento feito à mão: manda o resumo + link da página do orçamento para o telefone do cliente.
  // force: botão "Enviar orçamento no WhatsApp" (reenvia mesmo se já foi mandado antes).
  if (body.quote_id) return await sendQuote(String(body.quote_id), userData.user.id, body.force === true);
  // Conversa do Instagram (contato 'ig:<id>'): responde pelo Direct.
  if (String(body.to ?? "").startsWith("ig:")) return await sendInstagram(String(body.to), String(body.text ?? "").trim(), userData.user.id);
  const to = String(body.to ?? "").replace(/\D/g, "");
  const text = String(body.text ?? "").trim();
  if (!to || !text) return json({ error: "Informe o número e a mensagem" }, 400);
  if (text.length > 4096) return json({ error: "Mensagem longa demais (máx. 4096 caracteres)" }, 400);

  const last = await sql`
    select max(sent_at) as at from melhoraco.whatsapp_messages
    where contact_phone = ${to} and direction = 'in'`;
  const lastIn = last[0]?.at ? new Date(last[0].at as string).getTime() : 0;
  const provider = (await secret("whatsapp_provider")) ?? "cloud";

  if (provider === "evolution") {
    // WhatsApp Web (não oficial): sem janela de 24h, mas só responde quem já falou com a loja.
    if (!lastIn) return json({ error: "Este contato ainda não mandou mensagem para a loja.", code: "no_conversation" }, 409);
    const [base, apiKey, instance] = await Promise.all([secret("evolution_url"), secret("evolution_api_key"), secret("evolution_instance")]);
    if (!base || !apiKey || !instance) return json({ error: "Evolution API ainda não configurada.", code: "not_configured" }, 412);
    const res = await fetch(`${base.replace(/\/+$/, "")}/message/sendText/${encodeURIComponent(instance)}`, {
      method: "POST",
      headers: { apikey: apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ number: to, text }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = out?.response?.message?.[0] ?? out?.message ?? `Erro ${res.status} da Evolution API`;
      return json({ error: typeof msg === "string" ? msg : JSON.stringify(msg), code: "evolution_error" }, 502);
    }
    const waId = out?.key?.id ?? null;
    const [row] = await sql`
      insert into melhoraco.whatsapp_messages
        (wa_message_id, direction, contact_phone, message_type, body, status, status_updated_at, sent_at, raw)
      values (${waId}, 'out', ${to}, 'text', ${text}, 'sent', now(), now(), ${sql.json({ response: out, sent_by: userData.user.id, provider })})
      on conflict (wa_message_id) do update set body = excluded.body
      returning id`;
    return json({ ok: true, id: row?.id ?? null, wa_message_id: waId });
  }

  if (!lastIn || Date.now() - lastIn > WINDOW_MS) {
    return json({
      error: "A janela de 24h fechou. Responda pelo celular ou espere o cliente mandar uma nova mensagem.",
      code: "window_closed",
    }, 409);
  }

  const [token, phoneId] = await Promise.all([secret("whatsapp_access_token"), secret("whatsapp_phone_number_id")]);
  if (!token || !phoneId) {
    return json({ error: "WhatsApp ainda não conectado: falta o token de acesso nas configurações.", code: "not_configured" }, 412);
  }

  const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${phoneId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { body: text, preview_url: false } }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = out?.error?.error_user_msg || out?.error?.message || `Erro ${res.status} do WhatsApp`;
    return json({ error: msg, code: "graph_error" }, 502);
  }

  const waId = out?.messages?.[0]?.id ?? null;
  const [row] = await sql`
    insert into melhoraco.whatsapp_messages
      (wa_message_id, direction, contact_phone, business_phone_number_id, message_type, body, status, status_updated_at, sent_at, raw)
    values (${waId}, 'out', ${to}, ${phoneId}, 'text', ${text}, 'sent', now(), now(), ${sql.json({ response: out, sent_by: userData.user.id })})
    on conflict (wa_message_id) do update set body = excluded.body, sent_at = excluded.sent_at
    returning id`;

  return json({ ok: true, id: row?.id ?? null, wa_message_id: waId });
});

const brl = (v: number) => {
  const cents = Math.round(v * 100);
  const whole = cents % 100 === 0;
  return `R$${(cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
};

/** Telefone do cadastro → número do WhatsApp (55 + DDD + número). */
function waNumber(raw: string | null): string | null {
  let d = String(raw ?? "").replace(/\D/g, "");
  if (d.startsWith("0")) d = d.replace(/^0+/, "");
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  return d.length >= 12 && d.length <= 13 ? d : null;
}

/** Texto do orçamento: itens agrupados, total, prazo e o link da página (onde escolhe entrega e paga). */
export function quoteMessage(q: { name: string | null; total: number; deadline: string | null; link: string },
  items: Array<{ product_name: string | null; quantity: number | null }>): string {
  const groups = new Map<string, { pieces: number; numbers: string[] }>();
  for (const it of items) {
    const name = String(it.product_name ?? "Item");
    const base = name.replace(/\s*\([^)]*\)\s*$/, "").trim();
    const num = name.match(/\(([^)]*)\)\s*$/)?.[1];
    const g = groups.get(base) ?? { pieces: 0, numbers: [] };
    g.pieces += Number(it.quantity || 1);
    if (num) g.numbers.push(num);
    groups.set(base, g);
  }
  const lines = [...groups].map(([base, g]) => {
    // Um dígito por item: até 5 é uma casa só ("1", "2", "5" → 125); mais que isso são várias casas
    // e juntar viraria "125125A125B" — aí mostra só a quantidade de peças.
    const singles = g.numbers.length > 0 && g.numbers.every((n) => n.length === 1);
    const nums = !g.numbers.length || (singles && g.numbers.length > 5) ? "" : singles ? g.numbers.join("") : g.numbers.join(", ");
    return `▫️ ${base}${nums ? ` · nº ${nums}` : ""} (${g.pieces} ${g.pieces === 1 ? "peça" : "peças"})`;
  });
  // Só nome de verdade (letras); nome de WhatsApp com emoji ou número fica de fora ("Olá!").
  const word = (q.name ?? "").trim().split(/\s+/)[0] ?? "";
  const first = /^[A-Za-zÀ-ÖØ-öø-ÿ]{2,20}$/.test(word) ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase() : "";
  const prazo = q.deadline?.trim()
    ? `\n⏱️ Prazo: ${/^24\s*h/i.test(q.deadline.trim()) ? "pronto em 24 horas" : q.deadline.trim()}` : "";
  return `Olá${first ? `, ${first}` : ""}! Aqui é a Melhoraço 👋\n\nSeu orçamento Melhoraço ✅\n${lines.join("\n")}\n\nTotal: por *${brl(q.total)}*\n💳 ou 3x de ${brl(q.total / 3)} sem juros no cartão${prazo}\n\n👉 Veja os detalhes e feche pelo link (Pix ou cartão, entrega ou retirada):\n${q.link}`;
}

async function sendQuote(quoteId: string, userId: string | null, force = false) {
  const [q] = await sql`
    select q.id, q.client_view_token, q.deadline, q.status, q.payment_status, c.name, c.phone,
           melhoraco.quote_total(q.id)::float as total
    from melhoraco.quotes q left join melhoraco.clients c on c.id = q.client_id
    where q.id = ${quoteId}`;
  if (!q) return json({ error: "Orçamento não encontrado" }, 404);
  const to = waNumber(q.phone as string | null);
  if (!to) return json({ error: "Cliente sem WhatsApp válido no cadastro", code: "no_phone" }, 422);
  if (!(Number(q.total) > 0) || !q.client_view_token) return json({ error: "Orçamento sem valor", code: "no_total" }, 422);
  const provider = (await secret("whatsapp_provider")) ?? "cloud";
  if (provider !== "evolution") return json({ error: "Envio automático só pelo WhatsApp do celular (Evolution)", code: "not_supported" }, 412);
  const [base, apiKey, instance] = await Promise.all([secret("evolution_url"), secret("evolution_api_key"), secret("evolution_instance")]);
  if (!base || !apiKey || !instance) return json({ error: "Evolution API ainda não configurada.", code: "not_configured" }, 412);

  // Uma vez só por orçamento (o banco e a tela podem pedir ao mesmo tempo).
  const claimed = force
    ? await sql`update melhoraco.quotes set manual_quote_sent_at = now() where id = ${quoteId} returning id`
    : await sql`
    update melhoraco.quotes set manual_quote_sent_at = now()
    where id = ${quoteId} and manual_quote_sent_at is null returning id`;
  if (!claimed.length) return json({ ok: true, skipped: "already_sent" });

  const items = await sql`select product_name, quantity from melhoraco.quote_items where quote_id = ${quoteId} order by created_at`;
  const [{ url: link }] = await sql`select melhoraco.quote_page_url(${quoteId}) as url`;
  const text = quoteMessage({ name: q.name as string | null, total: Number(q.total), deadline: q.deadline as string | null, link }, items as never);

  const res = await fetch(`${base.replace(/\/+$/, "")}/message/sendText/${encodeURIComponent(instance)}`, {
    method: "POST",
    headers: { apikey: apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ number: to, text, delay: 1500 }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    await sql`update melhoraco.quotes set manual_quote_sent_at = null where id = ${quoteId}`;
    const msg = out?.response?.message?.[0] ?? out?.message ?? `Erro ${res.status} da Evolution API`;
    console.error("manual-quote", quoteId, res.status, msg);
    return json({ error: typeof msg === "string" ? msg : JSON.stringify(msg), code: "evolution_error" }, 502);
  }
  const waId = out?.key?.id ?? null;
  await sql`
    insert into melhoraco.whatsapp_messages
      (wa_message_id, direction, contact_phone, message_type, body, status, status_updated_at, sent_at, raw)
    values (${waId}, 'out', ${to}, 'text', ${text}, 'sent', now(), now(),
            ${sql.json({ response: out, sent_by: userId, provider, automation: "manual_quote", quote_id: quoteId })})
    on conflict (wa_message_id) do update set body = excluded.body`;
  return json({ ok: true, wa_message_id: waId, to });
}

/** Resposta no Direct do Instagram: só dentro de 24h da última mensagem do cliente (regra da Meta). */
async function sendInstagram(contact: string, text: string, userId: string) {
  const igsid = contact.slice(3).replace(/\D/g, "");
  if (!igsid || !text) return json({ error: "Informe a mensagem" }, 400);
  if (text.length > 1000) return json({ error: "Mensagem longa demais para o Instagram (máx. 1000 caracteres)" }, 400);
  const [last] = await sql`
    select max(sent_at) as at from melhoraco.whatsapp_messages where contact_phone = ${contact} and direction = 'in'`;
  const lastIn = last?.at ? new Date(last.at as string).getTime() : 0;
  if (!lastIn || Date.now() - lastIn > WINDOW_MS) {
    return json({ error: "A janela de 24h do Instagram fechou: só dá para responder quando o cliente mandar mensagem de novo.", code: "window_closed" }, 409);
  }
  const token = await secret("instagram_access_token");
  if (!token) return json({ error: "Instagram ainda não conectado.", code: "not_configured" }, 412);
  const res = await fetch("https://graph.instagram.com/v25.0/me/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ recipient: { id: igsid }, message: { text } }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || out?.error) return json({ error: out?.error?.message ?? `Erro ${res.status} do Instagram`, code: "instagram_error" }, 502);
  const mid = out?.message_id ?? null;
  const [row] = await sql`
    insert into melhoraco.whatsapp_messages
      (wa_message_id, direction, contact_phone, message_type, body, status, status_updated_at, sent_at, raw)
    values (${mid}, 'out', ${contact}, 'text', ${text}, 'sent', now(), now(), ${sql.json({ channel: "instagram", response: out, sent_by: userId })})
    on conflict (wa_message_id) do update set body = excluded.body
    returning id`;
  return json({ ok: true, id: row?.id ?? null, wa_message_id: mid });
}

/** Mesmo {nome} do robô: " Ana" antes de pontuação/espaço; some quando não há nome. */
function fillName(template: string, rawName: string | null): string {
  const word = (rawName ?? "").trim().split(/\s+/)[0] ?? "";
  const name = /^[A-Za-zÀ-ÖØ-öø-ÿ]{2,20}$/.test(word) ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase() : "";
  return template
    .replace(/\{nome\}([!,.?])/g, (_m, p) => (name ? ` ${name}${p}` : p))
    .replace(/\{nome\}/g, name ? ` ${name}` : "")
    .replace(/^\s+/, "");
}

/**
 * Aviso de pagamento confirmado na hora (antes esperava a rotina de 10 em 10 minutos).
 * Pega o item da fila para si; se o WhatsApp estiver fora do ar ou o envio falhar, devolve para a
 * fila e a rotina tenta de novo.
 */
async function sendStatusNow(statusId: string) {
  const [it] = await sql`
    update melhoraco.whatsapp_status_queue s set status = 'enviando'
    from melhoraco.quotes q left join melhoraco.clients c on c.id = q.client_id
    where s.id = ${statusId} and s.quote_id = q.id and s.status = 'fila' and s.event = 'paid'
      and s.created_at > now() - interval '1 hour'
    returning s.id, s.quote_id, c.name, c.phone`;
  if (!it) return json({ ok: true, skipped: "não está na fila" });
  const release = async (why: string) => {
    await sql`update melhoraco.whatsapp_status_queue set status = 'fila', error = ${why} where id = ${it.id} and status = 'enviando'`;
    return json({ ok: true, skipped: why });
  };
  const [cfg] = await sql`select status_notify_enabled, status_paid_text from melhoraco.whatsapp_automation where id = 1`;
  if (!cfg?.status_notify_enabled || !String(cfg.status_paid_text ?? "").trim()) return release("aviso desligado");
  if ((await secret("whatsapp_provider")) !== "evolution") return release("provider");
  const [guard] = await sql`
    select (select status from melhoraco.whatsapp_watchdog where id = 1) as watchdog,
      exists (select 1 from melhoraco.whatsapp_webhook_events
              where payload->>'event' = 'connection.update' and payload#>>'{data,state}' = 'close'
                and payload#>>'{data,statusReason}' = '401' and created_at > now() - interval '60 minutes') as logged_out`;
  if (guard?.logged_out || (guard?.watchdog && guard.watchdog !== "ok")) return release("conexão instável");
  const to = waNumber(it.phone as string | null);
  if (!to) {
    await sql`update melhoraco.whatsapp_status_queue set status = 'pulada', error = 'sem WhatsApp' where id = ${it.id}`;
    return json({ ok: true, skipped: "sem WhatsApp" });
  }
  const [base, apiKey, instance] = await Promise.all([secret("evolution_url"), secret("evolution_api_key"), secret("evolution_instance")]);
  if (!base || !apiKey || !instance) return release("Evolution não configurada");
  const text = fillName(String(cfg.status_paid_text), it.name as string | null);
  try {
    return await deliverStatus(it, to, text, base, apiKey, instance, release);
  } catch (e) {
    return release(String(e).slice(0, 200));
  }
}

async function deliverStatus(
  it: Record<string, unknown>, to: string, text: string, base: string, apiKey: string, instance: string,
  release: (why: string) => Promise<Response>,
) {
  const res = await fetch(`${base.replace(/\/+$/, "")}/message/sendText/${encodeURIComponent(instance)}`, {
    method: "POST",
    headers: { apikey: apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ number: to, text, delay: 1500 }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) return release(String(out?.response?.message?.[0] ?? out?.message ?? `Erro ${res.status}`).slice(0, 200));
  const waId = out?.key?.id ?? null;
  await sql`
    insert into melhoraco.whatsapp_messages
      (wa_message_id, direction, contact_phone, message_type, body, status, status_updated_at, sent_at, raw)
    values (${waId}, 'out', ${to}, 'text', ${text}, 'sent', now(), now(),
            ${sql.json({ response: out, provider: "evolution", automation: "status_paid", quote_id: String(it.quote_id), immediate: true })})
    on conflict (wa_message_id) do update set raw = melhoraco.whatsapp_messages.raw || excluded.raw`;
  await sql`update melhoraco.whatsapp_status_queue set status = 'enviada', sent_at = now(), error = null where id = ${String(it.id)}`;
  return json({ ok: true, sent: true, to });
}
