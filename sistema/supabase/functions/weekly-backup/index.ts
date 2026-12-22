// Backup automático semanal (pg_cron toda segunda 03:00 UTC). Versão 2:
// - exporta TODAS as tabelas do schema melhoraco (menos app_secrets e o log bruto whatsapp_webhook_events;
//   de whatsapp_messages sai sem a coluna raw),
//   lendo direto do Postgres em lotes, sem o limite de 1.000 linhas da API;
// - confere cada tabela com count(*) e grava manifest.json no zip; diferença ou erro = backup "parcial";
// - guarda no bucket privado melhoraco-backups (8 últimos) e, se configurada, faz cópia externa
//   S3-compatível (Cloudflare R2, Backblaze B2, AWS) com as chaves backup_s3_* de melhoraco.app_secrets;
// - backup parcial ou cópia externa com erro/não configurada → push para os admins + linha em webhook_logs.
// Autenticação: header x-cron-secret (MELHORACO_CRON_SECRET, ou app_secrets.cron_secret) ou admin logado.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.7.1";
import JSZip from "https://esm.sh/jszip@3.10.1";
import { AwsClient } from "https://esm.sh/aws4fetch@1.0.20";
import postgres from "npm:postgres@3.4.4";
import { alertText, buildManifest, columnsToExport, csvHeader, csvRow, needsAlert, tablesToExport, type Manifest, type TableResult } from "../_shared/backup.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const KEEP_LAST = 8;
const BATCH = 1000;
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const supabase = createClient(supabaseUrl, serviceKey, { db: { schema: "melhoraco" } });
  const secret = async (key: string) =>
    ((await supabase.from("app_secrets").select("value").eq("key", key).maybeSingle()).data?.value as string | undefined) ?? "";

  // Autorização: segredo do cron OU admin autenticado (igual à versão anterior).
  const cronSecret = Deno.env.get("MELHORACO_CRON_SECRET") || (await secret("cron_secret"));
  let authorized = !!cronSecret && (req.headers.get("x-cron-secret") ?? "") === cronSecret;
  if (!authorized) {
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (token) {
      const { data: userData } = await supabase.auth.getUser(token);
      if (userData?.user) {
        const { data: profile } = await supabase.from("profiles").select("role").eq("id", userData.user.id).maybeSingle();
        authorized = profile?.role === "admin";
      }
    }
  }
  if (!authorized) return json({ error: "unauthorized" }, 401);

  const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false });
  try {
    const zip = new JSZip();
    const all = await sql<{ table_name: string }[]>`
      select table_name from information_schema.tables where table_schema = 'melhoraco' and table_type = 'BASE TABLE'`;
    const results: TableResult[] = [];

    for (const { table, sinceDays } of tablesToExport(all.map((r) => r.table_name))) {
      const res: TableResult = { table, expected: 0, written: 0, sinceDays };
      try {
        const where = sinceDays ? sql`where created_at >= now() - make_interval(days => ${sinceDays})` : sql``;
        const [{ n }] = await sql<{ n: string }[]>`select count(*)::bigint as n from melhoraco.${sql(table)} ${where}`;
        res.expected = Number(n);
        const cols = (await sql<{ column_name: string }[]>`
          select column_name from information_schema.columns
           where table_schema = 'melhoraco' and table_name = ${table} order by ordinal_position`).map((c) => c.column_name);
        const allCols = cols.slice();
        cols.splice(0, cols.length, ...columnsToExport(table, allCols));
        if (cols.length < allCols.length) res.omittedColumns = allCols.filter((c) => !cols.includes(c));
        const lines: string[] = [csvHeader(cols)];
        // Cursor em lotes: nada de limite de 1.000 linhas da API REST.
        await sql`select ${sql(cols)} from melhoraco.${sql(table)} ${where}`.cursor(BATCH, (rows: Record<string, unknown>[]) => {
          for (const r of rows) lines.push(csvRow(cols, r));
          res.written += rows.length;
        });
        zip.file(`${table}.csv`, lines.join("\n"));
      } catch (e) {
        res.error = (e as Error).message.slice(0, 200);
      }
      results.push(res);
    }

    // Manifesto provisório (a cópia externa ainda não aconteceu) vai junto no zip.
    const now = new Date();
    const p2 = (n: number) => String(n).padStart(2, "0");
    const filename = `backup_${now.getUTCFullYear()}-${p2(now.getUTCMonth() + 1)}-${p2(now.getUTCDate())}_${p2(now.getUTCHours())}${p2(now.getUTCMinutes())}.zip`;
    zip.file("manifest.json", JSON.stringify(buildManifest(results, { status: "nao_configurada", detail: "preenchido após o envio" }), null, 2));
    const zipBlob = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });

    const { error: upErr } = await supabase.storage.from("melhoraco-backups")
      .upload(filename, zipBlob, { contentType: "application/zip", upsert: false });
    if (upErr) throw upErr;

    // Cópia externa (S3-compatível). Sem as chaves, fica "nao_configurada" e avisa.
    let external: Manifest["external"] = { status: "nao_configurada" };
    const [endpoint, bucket, accessKeyId, secretAccessKey, region] = await Promise.all(
      ["backup_s3_endpoint", "backup_s3_bucket", "backup_s3_access_key", "backup_s3_secret_key", "backup_s3_region"].map(secret));
    if (endpoint && bucket && accessKeyId && secretAccessKey) {
      try {
        const aws = new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region: region || "auto" });
        const r = await aws.fetch(`${endpoint.replace(/\/+$/, "")}/${bucket}/melhoraco/${filename}`, {
          method: "PUT", body: zipBlob, headers: { "Content-Type": "application/zip" },
        });
        external = r.ok ? { status: "ok" } : { status: "erro", detail: `HTTP ${r.status}` };
      } catch (e) {
        external = { status: "erro", detail: (e as Error).message.slice(0, 120) };
      }
    }
    const manifest = buildManifest(results, external);

    // Mantém os 8 mais recentes no bucket.
    const { data: list } = await supabase.storage.from("melhoraco-backups").list("", { limit: 100 });
    if (list && list.length > KEEP_LAST) {
      const toDelete = [...list].sort((a, b) => (a.created_at! < b.created_at! ? 1 : -1)).slice(KEEP_LAST).map((f) => f.name);
      if (toDelete.length) await supabase.storage.from("melhoraco-backups").remove(toDelete);
    }

    await supabase.from("webhook_logs").insert({
      provider: "backup",
      status: needsAlert(manifest) ? `alerta: ${manifest.status}/${manifest.external.status}` : "ok",
      payload: { filename, bytes: zipBlob.byteLength, status: manifest.status, external: manifest.external, problems: manifest.problems,
                 tables: manifest.tables.length, rows: manifest.tables.reduce((s, t) => s + t.written, 0) },
    });
    if (needsAlert(manifest)) {
      const pushSecret = await secret("push_secret");
      await fetch(`${supabaseUrl}/functions/v1/melhoraco-push`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-push-secret": pushSecret },
        body: JSON.stringify({ kind: "backup_alert", text: alertText(manifest) }),
      }).catch((e) => console.error("[weekly-backup] push", e));
    }

    return json({ ok: true, filename, bytes: zipBlob.byteLength, status: manifest.status, external: manifest.external.status,
                  problems: manifest.problems, tables: manifest.tables.length });
  } catch (e) {
    console.error("[weekly-backup]", e);
    // Falha total também avisa.
    try {
      await supabase.from("webhook_logs").insert({ provider: "backup", status: "erro", payload: { error: (e as Error).message } });
      const pushSecret = await secret("push_secret");
      await fetch(`${supabaseUrl}/functions/v1/melhoraco-push`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-push-secret": pushSecret },
        body: JSON.stringify({ kind: "backup_alert", text: `Backup semanal falhou: ${(e as Error).message.slice(0, 120)}` }),
      });
    } catch { /* sem mais o que fazer */ }
    return json({ error: (e as Error).message }, 500);
  } finally {
    await sql.end({ timeout: 5 }).catch(() => {});
  }
});
