// Conexão do WhatsApp da loja com a Evolution API (publicado como "melhoraco-whatsapp-connection").
// Só admin. POST { action }:
//   status  → estado da conexão (open/connecting/close), número e quando caiu
//   qr      → QR code atual (imagem base64) para ler no celular
//   code    → código de 8 letras para "Conectar com número de telefone" (body.number opcional)
//   restart → reinicia a instância
//   reset   → apaga e recria a instância (quando ela trava em "conectando" sem gerar QR)
// Usa a chave da Evolution guardada em app_secrets; nada sensível volta para o navegador.
/* eslint-disable @typescript-eslint/no-explicit-any -- respostas da Evolution API não têm tipos */
import postgres from "npm:postgres@3.4.4";
import { createClient } from "npm:@supabase/supabase-js@2";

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

type Evo = { base: string; apiKey: string; instance: string };

async function evo(cfg: Evo, method: string, path: string, body?: unknown) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25_000);
  try {
    const res = await fetch(`${cfg.base}${path}`, {
      method,
      headers: { apikey: cfg.apiKey, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    const out = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, out };
  } catch (e) {
    return { ok: false, status: 0, out: { message: ctrl.signal.aborted ? "O servidor do WhatsApp demorou para responder" : String(e) } };
  } finally {
    clearTimeout(timer);
  }
}

const errMsg = (out: any, fallback: string) => {
  const m = out?.response?.message?.[0] ?? out?.message ?? fallback;
  return typeof m === "string" ? m : JSON.stringify(m);
};

async function status(cfg: Evo) {
  const r = await evo(cfg, "GET", `/instance/fetchInstances?instanceName=${encodeURIComponent(cfg.instance)}`);
  if (!r.ok) return { state: "unknown", error: errMsg(r.out, `Erro ${r.status}`) };
  const inst = Array.isArray(r.out) ? r.out[0] : null;
  if (!inst) return { state: "missing" };
  // fetchInstances pode ficar desatualizado; o connectionState é o estado real do socket.
  const live = await evo(cfg, "GET", `/instance/connectionState/${encodeURIComponent(cfg.instance)}`);
  const state = live.ok ? live.out?.instance?.state ?? inst.connectionStatus : inst.connectionStatus;
  const [last] = await sql`select max(sent_at) as at from melhoraco.whatsapp_messages where direction = 'in'`;
  // Vigia (whatsapp_watchdog_check): "open" na Evolution não garante que está recebendo.
  const [watch] = await sql`select status, reason, since from melhoraco.whatsapp_watchdog where id = 1`;
  return {
    state,
    receiving: !watch || watch.status === "ok",
    watchdog: watch ? { status: watch.status, reason: watch.reason, since: watch.since } : null,
    number: inst.number ?? null,
    profileName: inst.profileName ?? null,
    disconnectedAt: inst.disconnectionAt ?? null,
    disconnectionCode: inst.disconnectionReasonCode ?? null,
    lastMessageAt: last?.at ?? null,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Método não permitido" }, 405);

  const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    db: { schema: "melhoraco" },
  });
  const { data: userData } = await userClient.auth.getUser();
  if (!userData?.user) return json({ error: "Faça login novamente" }, 401);
  const { data: admin } = await userClient.rpc("is_admin");
  if (!admin) return json({ error: "Só o administrador pode mexer na conexão do WhatsApp" }, 403);

  let body: { action?: string; number?: string } = {};
  try { body = await req.json(); } catch { /* corpo vazio = status */ }

  const [base, apiKey, instance] = await Promise.all([secret("evolution_url"), secret("evolution_api_key"), secret("evolution_instance")]);
  if (!base || !apiKey || !instance) return json({ error: "Evolution API não configurada" }, 412);
  const cfg: Evo = { base: base.replace(/\/+$/, ""), apiKey, instance };
  const inst = encodeURIComponent(instance);

  switch (body.action ?? "status") {
    case "status":
      return json(await status(cfg));

    case "qr": {
      const r = await evo(cfg, "GET", `/instance/connect/${inst}`);
      if (!r.ok) return json({ error: errMsg(r.out, `Erro ${r.status}`) }, 502);
      if (r.out?.instance?.state === "open") return json({ connected: true });
      const img = typeof r.out?.base64 === "string" ? r.out.base64 : null;
      // {"count":0}: a Evolution ainda não gerou o QR (ou travou; aí o botão "Recriar" resolve).
      return json({ qr: img, waiting: !img });
    }

    case "code": {
      const number = String(body.number ?? (await status(cfg)).number ?? "").replace(/\D/g, "");
      if (number.length < 12) return json({ error: "Informe o número da loja com DDI e DDD (ex.: 5585999998888)" }, 400);
      const r = await evo(cfg, "GET", `/instance/connect/${inst}?number=${number}`);
      if (!r.ok) return json({ error: errMsg(r.out, `Erro ${r.status}`) }, 502);
      return json({ code: r.out?.pairingCode ?? null, qr: typeof r.out?.base64 === "string" ? r.out.base64 : null });
    }

    case "restart": {
      const r = await evo(cfg, "POST", `/instance/restart/${inst}`, {});
      if (!r.ok) return json({ error: errMsg(r.out, `Erro ${r.status}`) }, 502);
      return json({ ok: true });
    }

    case "reset": {
      // Apaga a instância travada e cria de novo com o mesmo nome (o webhook é global no servidor).
      await evo(cfg, "DELETE", `/instance/logout/${inst}`);
      const del = await evo(cfg, "DELETE", `/instance/delete/${inst}`);
      if (!del.ok && del.status !== 404) return json({ error: errMsg(del.out, `Erro ${del.status} ao apagar`) }, 502);
      await new Promise((r) => setTimeout(r, 2000));
      // Com o número, a Evolution já devolve o código de 8 letras ("Conectar com número de telefone").
      const number = String(body.number ?? "").replace(/\D/g, "");
      const created = await evo(cfg, "POST", "/instance/create", {
        instanceName: instance, integration: "WHATSAPP-BAILEYS", qrcode: true, ...(number.length >= 12 ? { number } : {}),
      });
      if (!created.ok) return json({ error: errMsg(created.out, `Erro ${created.status} ao criar`) }, 502);
      await sql`update melhoraco.whatsapp_watchdog set status = 'ok', reason = null, since = null, alerted_at = null where id = 1`;
      return json({
        ok: true,
        qr: typeof created.out?.qrcode?.base64 === "string" ? created.out.qrcode.base64 : null,
        code: created.out?.qrcode?.pairingCode ?? null,
      });
    }

    default:
      return json({ error: "Ação desconhecida" }, 400);
  }
});
