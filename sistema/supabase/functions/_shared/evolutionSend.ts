// Envio de texto pela Evolution API (WhatsApp do celular) e registro em melhoraco.whatsapp_messages.
// deno-lint-ignore-file no-explicit-any
/* eslint-disable @typescript-eslint/no-explicit-any -- cliente postgres.js sem tipos aqui */

export async function appSecret(sql: any, key: string): Promise<string | null> {
  const r = await sql`select value from melhoraco.app_secrets where key = ${key} limit 1`;
  return r.length ? (r[0].value as string) : null;
}

export async function sendEvolutionText(
  sql: any,
  to: string,
  text: string,
  meta: Record<string, unknown>,
): Promise<{ ok: true; waId: string | null } | { ok: false; error: string }> {
  const [base, apiKey, instance] = await Promise.all([
    appSecret(sql, "evolution_url"),
    appSecret(sql, "evolution_api_key"),
    appSecret(sql, "evolution_instance"),
  ]);
  if (!base || !apiKey || !instance) return { ok: false, error: "Evolution API não configurada" };
  // "delay" faz o WhatsApp mostrar "digitando..." antes de enviar.
  const res = await fetch(`${base.replace(/\/+$/, "")}/message/sendText/${encodeURIComponent(instance)}`, {
    method: "POST",
    headers: { apikey: apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ number: to, text, delay: 2500 }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = out?.response?.message?.[0] ?? out?.message ?? `Erro ${res.status}`;
    return { ok: false, error: typeof msg === "string" ? msg : JSON.stringify(msg) };
  }
  const waId = out?.key?.id ?? null;
  await sql`
    insert into melhoraco.whatsapp_messages
      (wa_message_id, direction, contact_phone, message_type, body, status, status_updated_at, sent_at, raw)
    values (${waId}, 'out', ${to}, 'text', ${text}, 'sent', now(), now(), ${sql.json({ response: out, provider: "evolution", ...meta })})
    on conflict (wa_message_id) do update set raw = melhoraco.whatsapp_messages.raw || excluded.raw`;
  return { ok: true, waId };
}

/** Envia foto ou vídeo por link (ex.: arquivo público no Storage), com legenda opcional. */
export async function sendEvolutionMedia(
  sql: any,
  to: string,
  url: string,
  caption: string,
  meta: Record<string, unknown>,
): Promise<{ ok: true; waId: string | null } | { ok: false; error: string }> {
  const [base, apiKey, instance] = await Promise.all([
    appSecret(sql, "evolution_url"),
    appSecret(sql, "evolution_api_key"),
    appSecret(sql, "evolution_instance"),
  ]);
  if (!base || !apiKey || !instance) return { ok: false, error: "Evolution API não configurada" };
  const isVideo = /\.(mp4|mov|3gp|webm)(\?|$)/i.test(url);
  const fileName = url.split("?")[0].split("/").pop() || (isVideo ? "video.mp4" : "foto.jpg");
  const res = await fetch(`${base.replace(/\/+$/, "")}/message/sendMedia/${encodeURIComponent(instance)}`, {
    method: "POST",
    headers: { apikey: apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ number: to, mediatype: isVideo ? "video" : "image", media: url, caption, fileName, delay: 1500 }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = out?.response?.message?.[0] ?? out?.message ?? `Erro ${res.status}`;
    return { ok: false, error: typeof msg === "string" ? msg : JSON.stringify(msg) };
  }
  const waId = out?.key?.id ?? null;
  await sql`
    insert into melhoraco.whatsapp_messages
      (wa_message_id, direction, contact_phone, message_type, body, status, status_updated_at, sent_at, raw)
    values (${waId}, 'out', ${to}, ${isVideo ? "video" : "image"}, ${caption || (isVideo ? "[vídeo]" : "[imagem]")}, 'sent', now(), now(),
            ${sql.json({ response: out, provider: "evolution", media: url, ...meta })})
    on conflict (wa_message_id) do update set raw = melhoraco.whatsapp_messages.raw || excluded.raw`;
  return { ok: true, waId };
}
