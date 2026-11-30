// Follow-up automático do WhatsApp no formato do roteiro /interno (publicado como
// "melhoraco-whatsapp-automation", sem JWT). Chamado pelo pg_cron a cada 10 min com o cabeçalho
// x-cron-secret = app_secrets.automation_cron_secret.
//   Sequência A (não respondeu à abertura): 30 min · dia seguinte (com foto) · 2 dias depois (última)
//   Sequência B (recebeu o orçamento e sumiu): 1 h · dia seguinte (com o total) · 2 dias depois (última)
// Só para leads do WhatsApp; segunda a sábado, 8h–20h de Fortaleza; no máximo 6 mensagens por rodada.
import postgres from "npm:postgres@3.4.4";
import {
  dueStep, fillTemplate, fillVars, firstName, isQuoteMessage, quoteValues, withinSendingHours, withoutPhotoLine,
  type AutomationSettings, type Sequence,
} from "../_shared/whatsappAutomation.ts";
import { appSecret, sendEvolutionMedia, sendEvolutionText } from "../_shared/evolutionSend.ts";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false });
const MAX_PER_RUN = 6;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

function template(s: AutomationSettings, seq: Sequence, step: 1 | 2 | 3): string {
  if (seq === "abertura") return step === 1 ? s.a1_text : step === 2 ? s.a2_text : s.a3_text;
  return step === 1 ? s.b1_text : step === 2 ? s.b2_text : s.b3_text;
}

Deno.serve(async (req) => {
  const expected = await appSecret(sql, "automation_cron_secret");
  if (!expected || req.headers.get("x-cron-secret") !== expected) return json({ error: "forbidden" }, 403);

  const [settings] = await sql`select * from melhoraco.whatsapp_automation where id = 1` as unknown as AutomationSettings[];
  if (!settings?.followup_enabled) return json({ ok: true, skipped: "desligado" });
  if ((await appSecret(sql, "whatsapp_provider")) !== "evolution") return json({ ok: true, skipped: "provider" });
  if (!withinSendingHours()) return json({ ok: true, skipped: "fora do horário" });

  // Para de acompanhar quem já fechou, recusou ou ficou velho demais.
  await sql`
    with s as (
      select l.contact_phone, q.status, l.created_at
      from melhoraco.whatsapp_leads l left join melhoraco.quotes q on q.id = l.quote_id
      where l.stopped_at is null
    )
    update melhoraco.whatsapp_leads l set stopped_at = now(),
      stop_reason = case when s.status = 'aprovado' then 'pedido aprovado'
                         when s.status = 'recusado' then 'orçamento recusado' else 'mais de 14 dias' end
    from s
    where l.contact_phone = s.contact_phone
      and (s.status in ('aprovado', 'recusado') or s.created_at < now() - interval '14 days')`;

  const leads = await sql`
    select l.contact_phone, l.contact_name, l.followup_seq, l.followup_step, l.followup_last_at,
      (select max(sent_at) from melhoraco.whatsapp_messages m where m.contact_phone = l.contact_phone and m.direction = 'in') as last_in,
      (select max(sent_at) from melhoraco.whatsapp_messages m where m.contact_phone = l.contact_phone and m.direction = 'out') as last_out,
      (select min(sent_at) from melhoraco.whatsapp_messages m where m.contact_phone = l.contact_phone and m.direction = 'out') as first_out,
      (select m.sent_at from melhoraco.whatsapp_messages m where m.contact_phone = l.contact_phone and m.direction = 'out'
         and translate(lower(m.body), 'çã', 'ca') like '%seu orcamento melhoraco%' order by m.sent_at desc limit 1) as quote_at,
      (select m.body from melhoraco.whatsapp_messages m where m.contact_phone = l.contact_phone and m.direction = 'out'
         and translate(lower(m.body), 'çã', 'ca') like '%seu orcamento melhoraco%' order by m.sent_at desc limit 1) as quote_body
    from melhoraco.whatsapp_leads l
    where l.stopped_at is null
    order by l.created_at
    limit 300`;

  const results: Array<Record<string, unknown>> = [];
  for (const l of leads) {
    if (results.filter((r) => r.ok).length >= MAX_PER_RUN) break;
    const due = dueStep(
      { followup_seq: l.followup_seq, followup_step: l.followup_step, followup_last_at: iso(l.followup_last_at), stopped_at: null },
      { lastIn: iso(l.last_in), lastOut: iso(l.last_out), firstOut: iso(l.first_out), quoteSentAt: l.quote_body && isQuoteMessage(l.quote_body) ? iso(l.quote_at) : null },
      settings,
    );
    if (!due) continue;

    let text: string | null = fillTemplate(template(settings, due.seq, due.step), firstName(l.contact_name));
    if (due.seq === "orcamento") text = fillVars(text, quoteValues(l.quote_body));
    const photo = due.seq === "abertura" && due.step === 2 ? settings.a2_media_url : null;
    if (text && due.seq === "abertura" && due.step === 2 && !photo) text = withoutPhotoLine(text);

    if (!text) {
      // Faltou valor do orçamento: pula a mensagem e segue o roteiro (o atendente vê na lista).
      await sql`update melhoraco.whatsapp_leads set followup_seq = ${due.seq}, followup_step = ${due.step}, followup_last_at = now() where contact_phone = ${l.contact_phone}`;
      results.push({ phone: l.contact_phone, ...due, ok: false, error: "sem valores do orçamento" });
      continue;
    }
    if (results.some((r) => r.ok)) await sleep(8000 + Math.floor(Math.random() * 7000)); // espaça os envios
    const meta = { automation: `${due.seq}${due.step}` };
    const sent = photo
      ? await sendEvolutionMedia(sql, l.contact_phone, photo, text, meta)
      : await sendEvolutionText(sql, l.contact_phone, text, meta);
    if (sent.ok) {
      await sql`update melhoraco.whatsapp_leads set followup_seq = ${due.seq}, followup_step = ${due.step}, followup_last_at = now() where contact_phone = ${l.contact_phone}`;
    }
    results.push({ phone: l.contact_phone, ...due, ok: sent.ok, error: sent.ok ? undefined : sent.error });
  }
  return json({ ok: true, sent: results });
});
