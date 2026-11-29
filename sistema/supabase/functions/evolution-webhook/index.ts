// Recebe eventos da Evolution API (WhatsApp Web, não oficial) e grava em melhoraco.whatsapp_messages.
// Publicado como "melhoraco-evolution-webhook" sem JWT; exige ?s=<evolution_webhook_secret>.
import postgres from "npm:postgres@3.4.4";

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
