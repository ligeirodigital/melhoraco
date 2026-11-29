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

  let body: { to?: string; text?: string };
  try { body = await req.json(); } catch { return json({ error: "Pedido inválido" }, 400); }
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
