// Webhook do WhatsApp Cloud API para a Melhoraço.
// GET: verificação do Meta (hub.challenge). POST: grava mensagens e status em melhoraco.whatsapp_messages.
import postgres from "npm:postgres@3.4.4";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false });

async function getSecret(key: string): Promise<string | null> {
  const rows = await sql`select value from melhoraco.app_secrets where key = ${key} limit 1`;
  return rows.length ? (rows[0].value as string) : null;
}

async function validSignature(raw: string, header: string | null, appSecret: string): Promise<boolean> {
  if (!header || !header.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
  const hex = Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("");
  const expected = header.slice(7);
  if (hex.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

function bodyOf(m: any): string | null {
  switch (m.type) {
    case "text": return m.text?.body ?? null;
    case "button": return m.button?.text ?? null;
    case "interactive": return m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? null;
    case "image": case "video": case "document": return m[m.type]?.caption ?? `[${m.type}]`;
    case "audio": return "[áudio]";
    case "location": return `[localização] ${m.location?.latitude},${m.location?.longitude}`;
    default: return `[${m.type}]`;
  }
}

Deno.serve(async (req) => {
  const url = new URL(req.url);

  if (req.method === "GET") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    const expected = await getSecret("whatsapp_verify_token");
    if (mode === "subscribe" && expected && token === expected && challenge) {
      return new Response(challenge, { status: 200 });
    }
    return new Response("forbidden", { status: 403 });
  }

  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });

  const raw = await req.text();
  let payload: any = null;
  try { payload = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }

  const appSecret = await getSecret("whatsapp_app_secret");
  const sigOk = appSecret ? await validSignature(raw, req.headers.get("x-hub-signature-256"), appSecret) : null;
  if (appSecret && !sigOk) {
    await sql`insert into melhoraco.whatsapp_webhook_events (payload, signature_ok, error) values (${sql.json(payload)}, false, 'assinatura inválida')`;
    return new Response("invalid signature", { status: 401 });
  }

  let error: string | null = null;
  try {
    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const v = change.value ?? {};
        const phoneId = v.metadata?.phone_number_id ?? null;
        const bizPhone = v.metadata?.display_phone_number ?? null;
        const names: Record<string, string> = {};
        for (const c of v.contacts ?? []) names[c.wa_id] = c.profile?.name;

        for (const m of v.messages ?? []) {
          await sql`
            insert into melhoraco.whatsapp_messages
              (wa_message_id, direction, contact_phone, contact_name, business_phone_number_id, business_phone, message_type, body, referral, sent_at, raw)
            values (${m.id}, 'in', ${m.from}, ${names[m.from] ?? null}, ${phoneId}, ${bizPhone}, ${m.type}, ${bodyOf(m)},
                    ${m.referral ? sql.json(m.referral) : null}, to_timestamp(${Number(m.timestamp)}), ${sql.json(m)})
            on conflict (wa_message_id) do nothing`;
        }

        // Mensagens enviadas pela empresa (eco do app em coexistência)
        for (const m of v.message_echoes ?? []) {
          await sql`
            insert into melhoraco.whatsapp_messages
              (wa_message_id, direction, contact_phone, business_phone_number_id, business_phone, message_type, body, sent_at, raw)
            values (${m.id}, 'out', ${m.to}, ${phoneId}, ${bizPhone}, ${m.type}, ${bodyOf(m)}, to_timestamp(${Number(m.timestamp)}), ${sql.json(m)})
            on conflict (wa_message_id) do nothing`;
        }

        for (const s of v.statuses ?? []) {
          await sql`
            insert into melhoraco.whatsapp_messages
              (wa_message_id, direction, contact_phone, business_phone_number_id, business_phone, status, status_updated_at, raw)
            values (${s.id}, 'out', ${s.recipient_id}, ${phoneId}, ${bizPhone}, ${s.status}, to_timestamp(${Number(s.timestamp)}), ${sql.json(s)})
            on conflict (wa_message_id) do update set status = excluded.status, status_updated_at = excluded.status_updated_at`;
        }
      }
    }
  } catch (e) {
    error = String(e);
  }

  await sql`insert into melhoraco.whatsapp_webhook_events (payload, signature_ok, error) values (${sql.json(payload)}, ${sigOk}, ${error})`;
  // Sempre 200 para o Meta não reenviar em loop; erros ficam em whatsapp_webhook_events.
  return new Response("ok", { status: 200 });
});
