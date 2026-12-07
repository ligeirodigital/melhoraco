// Envia a fila melhoraco.meta_events para a API de Conversões do Meta (publicado como
// "melhoraco-meta-events", sem JWT; pg_cron a cada 5 min com x-cron-secret = automation_cron_secret).
//   Com ctwa_clid (lead de anúncio de clique para WhatsApp): action_source business_messaging,
//   eventos LeadSubmitted / QualifiedLead / Purchase, ligados ao clique do anúncio.
//   Sem ctwa_clid (cliente que não veio de anúncio): só a Compra, como action_source chat, pelo telefone.
//   Lead do site (quiz) e Compra de quem veio do site: action_source website com o mesmo event_id do Pixel (desduplicação).
// Se o Meta recusar o formato de mensagens comerciais, reenvia como chat (Lead / QualifiedLead / Purchase).
import postgres from "npm:postgres@3.4.4";
import { appSecret } from "../_shared/evolutionSend.ts";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false });
const GRAPH = "https://graph.facebook.com/v25.0";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function sha256(value: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value.trim().toLowerCase()));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

type Row = {
  id: string; event_name: string; event_id: string; event_time: string; contact_phone: string | null;
  ctwa_clid: string | null; value: string | null; attempts: number;
  user_data: Record<string, string> | null; event_source_url: string | null;
};

const HASHED = ["fn", "ln", "ct", "zp", "external_id"] as const;
const RAW = ["fbc", "fbp", "client_user_agent"] as const;

async function buildWebsiteEvent(ev: Row) {
  const u = ev.user_data ?? {};
  const user: Record<string, unknown> = { country: [await sha256("br")] };
  if (ev.contact_phone) user.ph = [await sha256(ev.contact_phone.replace(/\D/g, ""))];
  for (const k of HASHED) if (u[k]) user[k] = [await sha256(u[k])];
  for (const k of RAW) if (u[k]) user[k] = u[k];
  return {
    event_name: ev.event_name,
    event_id: ev.event_id,
    event_time: Math.floor(new Date(ev.event_time).getTime() / 1000),
    action_source: "website",
    ...(ev.event_source_url ? { event_source_url: ev.event_source_url } : {}),
    user_data: user,
    ...(ev.value ? { custom_data: { currency: "BRL", value: Number(ev.value) } } : {}),
  };
}

async function buildEvent(ev: Row, mode: "business_messaging" | "chat", pageId: string) {
  const ph = ev.contact_phone ? [await sha256(ev.contact_phone.replace(/\D/g, ""))] : undefined;
  const base: Record<string, unknown> = {
    event_id: ev.event_id,
    event_time: Math.floor(new Date(ev.event_time).getTime() / 1000),
  };
  const custom = ev.value ? { currency: "BRL", value: Number(ev.value) } : undefined;
  if (mode === "business_messaging") {
    return {
      ...base,
      event_name: ev.event_name,
      action_source: "business_messaging",
      messaging_channel: "whatsapp",
      user_data: { page_id: pageId, ctwa_clid: ev.ctwa_clid, ...(ph ? { ph } : {}) },
      ...(custom ? { custom_data: custom } : {}),
    };
  }
  const name = ev.event_name === "LeadSubmitted" ? "Lead" : ev.event_name;
  return {
    ...base,
    event_name: name,
    action_source: "chat",
    user_data: { ...(ph ? { ph, external_id: ph } : {}), country: [await sha256("br")] },
    ...(custom ? { custom_data: custom } : {}),
  };
}

async function post(datasetId: string, token: string, event: unknown, testCode: string | null) {
  const res = await fetch(`${GRAPH}/${datasetId}/events`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: [event], access_token: token, ...(testCode ? { test_event_code: testCode } : {}) }),
  });
  const out = await res.json().catch(() => ({}));
  return { ok: res.ok && !out?.error, out };
}

// deno-lint-ignore no-explicit-any
async function finish(ev: Row, mode: string, r: { ok: boolean; out: any }) { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (r.ok) {
    await sql`update melhoraco.meta_events set status = 'enviado', sent_at = now(), action_source = ${mode},
      response = ${sql.json(r.out)}, error = null, attempts = attempts + 1 where id = ${ev.id}`;
  } else {
    const msg = r.out?.error?.error_user_msg || r.out?.error?.message || "erro desconhecido";
    await sql`update melhoraco.meta_events set attempts = attempts + 1, error = ${msg}, response = ${sql.json(r.out)},
      status = case when attempts + 1 >= 5 then 'erro' else 'fila' end where id = ${ev.id}`;
  }
}

Deno.serve(async (req) => {
  const expected = await appSecret(sql, "automation_cron_secret");
  if (!expected || req.headers.get("x-cron-secret") !== expected) return json({ error: "forbidden" }, 403);
  const [token, datasetId, pageId, testCode] = await Promise.all([
    appSecret(sql, "meta_capi_token"), appSecret(sql, "meta_dataset_id"), appSecret(sql, "meta_page_id"), appSecret(sql, "meta_test_event_code"),
  ]);
  if (!token || !datasetId || !pageId) return json({ ok: true, skipped: "sem token/dataset/página do Meta" });

  const rows = await sql`
    select id, event_name, event_id, event_time, contact_phone, ctwa_clid, value, attempts, user_data, event_source_url
    from melhoraco.meta_events where status = 'fila' and attempts < 5
    order by created_at limit 30` as unknown as Row[];

  const results: Array<Record<string, unknown>> = [];
  for (const ev of rows) {
    const ageDays = (Date.now() - new Date(ev.event_time).getTime()) / 86_400_000;
    if (ageDays > 6.5) {
      await sql`update melhoraco.meta_events set status = 'ignorado', error = 'evento com mais de 7 dias' where id = ${ev.id}`;
      continue;
    }
    // Lead do site e Compra de cliente que veio do site (tem os dados do navegador): evento "website".
    if (ev.event_name === "Lead" || (!ev.ctwa_clid && ev.user_data)) {
      const r = await post(datasetId, token, await buildWebsiteEvent(ev), testCode);
      await finish(ev, "website", r);
      results.push({ event: ev.event_name, mode: "website", ok: r.ok });
      continue;
    }
    if (!ev.ctwa_clid && ev.event_name !== "Purchase") {
      await sql`update melhoraco.meta_events set status = 'ignorado', error = 'sem clique de anúncio (ctwa_clid)' where id = ${ev.id}`;
      continue;
    }
    let mode: "business_messaging" | "chat" = ev.ctwa_clid ? "business_messaging" : "chat";
    let r = await post(datasetId, token, await buildEvent(ev, mode, pageId), testCode);
    if (!r.ok && mode === "business_messaging") {
      // Formato de mensagens comerciais recusado (permissão/configuração): manda como conversa, pelo telefone.
      const bmError = r.out?.error;
      mode = "chat";
      r = await post(datasetId, token, await buildEvent(ev, mode, pageId), testCode);
      if (r.ok) r.out = { ...r.out, business_messaging_error: bmError };
    }
    await finish(ev, mode, r);
    results.push({ event: ev.event_name, mode, ok: r.ok });
  }
  return json({ ok: true, results });
});
