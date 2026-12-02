// Cotação de frete pelos Correios (PAC/Sedex) via Melhor Envio, para testar na tela de Automação.
// Publicado como "melhoraco-frete". Só admin. POST { cep, digitos?, tamanho? }.
// O token do Melhor Envio fica em app_secrets e nunca volta para o navegador.
/* eslint-disable @typescript-eslint/no-explicit-any -- cliente postgres.js sem tipos aqui */
import postgres from "npm:postgres@3.4.4";
import { createClient } from "npm:@supabase/supabase-js@2";
import { isLocalCity, lookupCep, packageFor, quoteMelhorEnvio, type ShippingSettings } from "../_shared/frete.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    db: { schema: "melhoraco" },
  });
  const { data: userData } = await userClient.auth.getUser();
  if (!userData?.user) return json({ error: "Faça login" }, 401);
  const { data: admin } = await userClient.rpc("is_admin");
  if (!admin) return json({ error: "Só o administrador pode testar o frete" }, 403);

  let body: { cep?: string; digitos?: number; tamanho?: number } = {};
  try { body = await req.json(); } catch { /* vazio */ }
  const cep = String(body.cep ?? "").replace(/\D/g, "");
  if (cep.length !== 8) return json({ error: "CEP inválido" }, 400);

  const [settings] = await sql`select * from melhoraco.shipping_settings where id = 1` as unknown as ShippingSettings[];
  if (!settings?.origin_cep) return json({ error: "Falta o CEP de origem" }, 400);
  const [tok] = await sql`select value from melhoraco.app_secrets where key = 'melhor_envio_token' limit 1`;
  if (!tok?.value) return json({ error: "Falta o token do Melhor Envio" }, 400);

  const place = await lookupCep(cep);
  if (!place) return json({ error: "CEP não encontrado" }, 404);
  const local = isLocalCity(place.city, place.uf);
  const pkg = packageFor(settings, Math.max(1, Number(body.digitos) || 3), Number(body.tamanho) || 15);
  if (!pkg) return json({ ...place, local, error: "Falta a medida da caixa" }, 400);
  const q = await quoteMelhorEnvio(tok.value, settings.origin_cep.replace(/\D/g, ""), cep, pkg, Number(settings.extra_fee) || 0);
  if (!q.ok) return json({ ...place, local, package: pkg, error: q.error }, 502);
  return json({ ...place, local, package: pkg, options: q.options });
});
