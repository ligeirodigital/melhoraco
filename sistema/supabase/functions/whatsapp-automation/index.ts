// Follow-up automático do WhatsApp no formato do roteiro /interno (publicado como
// "melhoraco-whatsapp-automation", sem JWT). Chamado pelo pg_cron a cada 10 min com o cabeçalho
// x-cron-secret = app_secrets.automation_cron_secret.
//   Sequência A (não respondeu à abertura): 30 min · dia seguinte (com foto) · 2 dias depois (última)
//   Sequência B (recebeu o orçamento e sumiu): 1 h · dia seguinte (com o total) · 2 dias depois (última)
// Só para leads do WhatsApp; segunda a sábado, 8h–20h de Fortaleza; 1 follow-up por rodada, no máximo 8
// mensagens automáticas por hora e nenhuma por 60 min depois de o WhatsApp desconectar o aparelho (401).
// O follow-up do "dia seguinte" sai entre 9h e 12h (hora fixa por contato), não todo às 9h.
// Também envia a fila de recuperação/cobrança (whatsapp_outreach): 1 por rodada, ≥35 min entre envios,
// até o limite diário, segunda a sábado 9h–19h. A cobrança/recuperação leva o link curto de pagamento.
// Na mesma janela: pós-venda (24h depois de entrar em "Pós venda": foto, avaliação e cupom de
// indicação) e lembrete de quem abriu o link de pagamento há 2h e não pagou. Um de cada por rodada.
// Também: chama no WhatsApp quem fez pedido pelo site (5 min depois, com o link de pagamento) e avisa no
// celular da equipe quando um cliente espera resposta há mais de N minutos (seg–sáb 8h–19h).
import postgres from "npm:postgres@3.4.4";
import {
  catchupKind, catchupPriority, DEFAULT_CATCHUP_HOLD_TEXT, shouldSendHold, type CatchupKind,
  desiredNumberFromNotes, dueStep, fillTemplate, fillVars, firstName, isQuoteMessage, quoteValues, postsaleDueStep, renderOutreach, renderPostsale, renderPostsaleStep,
  renderSiteFollowup, withinOutreachHours,
  withinSendingHours, withoutPhotoLine, withLink,
  type AutomationSettings, type Sequence,
} from "../_shared/whatsappAutomation.ts";
import { appSecret, sendEvolutionMedia, sendEvolutionText } from "../_shared/evolutionSend.ts";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false });
// Proteção do número (conexão não oficial): poucas mensagens por rodada, teto por hora e pausa depois
// que o WhatsApp desconecta o aparelho (erro 401). Envio em rajada é o que leva a bloqueio.
const MAX_PER_RUN = 1;            // follow-ups por rodada (o cron roda a cada 10 min)
const MAX_PROACTIVE_PER_HOUR = 8; // todas as mensagens que o robô manda por conta própria
const PAUSE_AFTER_LOGOUT_MIN = 60;
const PROACTIVE_RE = "^((abertura|orcamento)[123]|outreach|postsale|pay_reminder|site_followup|status_.*|catchup_hold)$";
let budget = 0; // mensagens que ainda cabem nesta hora (calculado a cada rodada)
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
  if (!settings) return json({ ok: true, skipped: "sem configuração" });
  if ((await appSecret(sql, "whatsapp_provider")) !== "evolution") return json({ ok: true, skipped: "provider" });

  // Conexão instável ou recém-desconectada: o robô não manda nada por conta própria.
  const [guard] = await sql`
    select
      (select status from melhoraco.whatsapp_watchdog where id = 1) as watchdog,
      exists (select 1 from melhoraco.whatsapp_webhook_events
              where payload->>'event' = 'connection.update' and payload#>>'{data,state}' = 'close'
                and payload#>>'{data,statusReason}' = '401'
                and created_at > now() - make_interval(mins => ${PAUSE_AFTER_LOGOUT_MIN}::int)) as logged_out,
      (select count(*)::int from melhoraco.whatsapp_messages
        where direction = 'out' and sent_at > now() - interval '1 hour'
          and raw->>'automation' ~ ${PROACTIVE_RE})
      + (select count(*)::int from melhoraco.whatsapp_catchup
          where handled_at > now() - interval '1 hour' and sent > 0) as last_hour`;
  // Sem orçamento de envio, nenhuma rotina manda mensagem; o aviso de cliente esperando (push) continua.
  const blocked = guard.logged_out ? "pausa após desconexão (401)"
    : guard.watchdog && guard.watchdog !== "ok" ? `conexão ${guard.watchdog}` : null;
  budget = blocked ? 0 : Math.max(0, MAX_PROACTIVE_PER_HOUR - guard.last_hour);
  // Primeiro quem escreveu e ficou sem resposta (queda do WhatsApp, atendente ocupado); depois o resto.
  const catchup = await sendCatchup(settings).catch((e) => ({ error: String(e) }));
  const outreach = await sendOutreach(settings).catch((e) => ({ error: String(e) }));
  const postsale = await sendPostsale(settings).catch((e) => ({ error: String(e) }));
  const payReminder = await sendPayReminder(settings).catch((e) => ({ error: String(e) }));
  const siteFollowup = await sendSiteFollowup(settings).catch((e) => ({ error: String(e) }));
  const waitingAlert = await sendWaitingAlert(settings).catch((e) => ({ error: String(e) }));
  const statusUpdates = await sendStatusUpdates(settings).catch((e) => ({ error: String(e) }));
  Object.assign(outreach, { catchup, postsale, payReminder, siteFollowup, waitingAlert, statusUpdates });
  if (blocked || budget <= 0) return json({ ok: true, skipped: blocked ?? "limite por hora", last_hour: guard.last_hour, outreach });
  if (!settings.followup_enabled) return json({ ok: true, skipped: "follow-up desligado", outreach });
  if (!withinSendingHours()) return json({ ok: true, skipped: "fora do horário", outreach });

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
      and (s.status in ('aprovado', 'recusado') or s.created_at < now() - interval '14 days')
      -- Quem voltou a falar há menos de 14 dias foi reativado pelo webhook: não re-parar.
      and not exists (select 1 from melhoraco.whatsapp_messages m
                      where m.contact_phone = l.contact_phone and m.direction = 'in'
                        and m.sent_at > now() - interval '14 days')`;

  const leads = await sql`
    select l.contact_phone, l.contact_name, l.followup_seq, l.followup_step, l.followup_last_at, l.quote_id,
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

  const localHour = new Date(Date.now() - 3 * 3_600_000).getUTCHours();
  const dueLeads = leads
    .map((l) => ({
      l,
      due: dueStep(
        { followup_seq: l.followup_seq, followup_step: l.followup_step, followup_last_at: iso(l.followup_last_at), stopped_at: null },
        { lastIn: iso(l.last_in), lastOut: iso(l.last_out), firstOut: iso(l.first_out), quoteSentAt: l.quote_body && isQuoteMessage(l.quote_body) ? iso(l.quote_at) : null },
        settings,
      ),
    }))
    // "Dia seguinte" espalhado entre 9h e 12h (cada contato tem a sua hora), em vez de todos às 9h.
    .filter(({ l, due }) => due && (due.step !== 2 || localHour >= 9 + spreadHour(l.contact_phone)))
    // Primeiro as mensagens que têm hora certa (30 min / 1 h depois); as do dia seguinte esperam.
    .sort((a, b) => (a.due!.step === 1 ? 0 : 1) - (b.due!.step === 1 ? 0 : 1));

  const results: Array<Record<string, unknown>> = [];
  for (const { l, due: dueOrNull } of dueLeads) {
    if (results.filter((r) => r.ok).length >= MAX_PER_RUN || budget <= 0) break;
    const due = dueOrNull!;

    let text: string | null = fillTemplate(template(settings, due.seq, due.step), firstName(l.contact_name));
    if (due.seq === "orcamento") text = fillVars(text, quoteValues(l.quote_body));
    // {link}: página do orçamento (link curto). Sem orçamento em aberto, a linha do link sai.
    if (text && text.includes("{link}")) {
      const [row] = l.quote_id
        ? await sql`select case when coalesce(payment_status, '') <> 'paid' and coalesce(status, '') = 'pendente'
                               then melhoraco.quote_page_url(id) end as url
                    from melhoraco.quotes where id = ${l.quote_id}`
        : [];
      text = withLink(text, row?.url ?? null);
    }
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
      budget--;
      await sql`update melhoraco.whatsapp_leads set followup_seq = ${due.seq}, followup_step = ${due.step}, followup_last_at = now() where contact_phone = ${l.contact_phone}`;
    }
    results.push({ phone: l.contact_phone, ...due, ok: sent.ok, error: sent.ok ? undefined : sent.error });
  }
  return json({ ok: true, sent: results, outreach });
});

/** 0, 1 ou 2 horas depois das 9h, fixo por contato (espalha o follow-up do dia seguinte). */
function spreadHour(phone: string): number {
  let h = 0;
  for (const ch of phone) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 3;
}

/** Uma mensagem da fila de recuperação/cobrança, se estiver no horário, no limite e no intervalo. */
async function sendOutreach(settings: AutomationSettings): Promise<Record<string, unknown>> {
  if (budget <= 0) return { skipped: "limite por hora" };
  if (!settings.outreach_enabled) return { skipped: "desligado" };
  if (!withinOutreachHours()) return { skipped: "fora do horário" };
  const [{ today, last }] = await sql`
    select count(*) filter (where (sent_at at time zone 'America/Fortaleza')::date = (now() at time zone 'America/Fortaleza')::date)::int as today,
           max(sent_at) as last
    from melhoraco.whatsapp_outreach where status = 'enviada'`;
  if (today >= settings.outreach_daily_limit) return { skipped: "limite do dia" };
  if (last && Date.now() - new Date(last).getTime() < 35 * 60_000) return { skipped: "intervalo" };

  for (let tries = 0; tries < 5; tries++) {
    const [item] = await sql`
      select o.*, q.status as quote_status, q.payment_status,
        exists (select 1 from melhoraco.quote_payments p where p.quote_id = q.id) as has_payment,
        exists (select 1 from melhoraco.whatsapp_messages m where m.contact_phone = o.contact_phone and m.sent_at > now() - interval '7 days') as talking
      from melhoraco.whatsapp_outreach o join melhoraco.quotes q on q.id = o.quote_id
      where o.status = 'fila'
      order by o.priority desc, q.created_at desc
      limit 1`;
    if (!item) return { skipped: "fila vazia" };
    const stillOpen = item.kind === "reativacao"
      ? true
      : item.kind === "recuperacao"
      ? item.quote_status === "pendente"
      : item.quote_status === "aprovado" && item.payment_status !== "paid" && !item.has_payment;
    const skip = !stillOpen ? "orçamento não está mais em aberto" : item.talking ? "já está conversando com a loja" : null;
    if (skip) {
      await sql`update melhoraco.whatsapp_outreach set status = 'pulada', error = ${skip} where id = ${item.id}`;
      continue;
    }
    let text: string | null;
    let template = item.kind === "cobranca" ? settings.charge_text : settings.recovery_text;
    let link: string | null = null;
    if (item.kind === "reativacao") {
      // Cliente antigo: pede a foto e passa o código de indicação dele.
      template = settings.reactivation_text;
      const [{ code }] = await sql`select melhoraco.ensure_referral_code(${item.quote_id}) as code`;
      text = renderPostsale(template, item.contact_name ?? "", code, settings.review_url);
    } else {
      link = /\{link/.test(template) ? await createPayLink(item.quote_id) : null;
      text = renderOutreach(template, item.contact_name ?? "", item.total == null ? null : Number(item.total), link);
    }
    if (!text) {
      const why = /\{link\}/.test(template) && !link ? "sem link de pagamento" : "sem valor para cobrar";
      await sql`update melhoraco.whatsapp_outreach set status = 'pulada', error = ${why} where id = ${item.id}`;
      continue;
    }
    const sent = await sendEvolutionText(sql, item.contact_phone, text, { automation: "outreach", kind: item.kind, quote_id: item.quote_id });
    if (sent.ok) {
      budget--;
      await sql`update melhoraco.whatsapp_outreach set status = 'enviada', sent_at = now(), error = null where id = ${item.id}`;
      await sql`update melhoraco.quotes set last_follow_up = now() where id = ${item.quote_id}`;
      return { sent: item.kind, quote_id: item.quote_id };
    }
    await sql`update melhoraco.whatsapp_outreach set status = 'falhou', error = ${sent.error} where id = ${item.id}`;
    return { failed: item.kind, error: sent.error };
  }
  return { skipped: "nada enviável" };
}

/** Link curto de pagamento (Pix ou cartão) do orçamento; null se não der para gerar. */
async function createPayLink(quoteId: string): Promise<string | null> {
  try {
    const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/melhoraco-infinitypay-create-link`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
      body: JSON.stringify({ quoteId, redirectUrl: `https://melhoraco.vercel.app/sistema/pedido/${quoteId}/sucesso` }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || !out?.url) {
      console.error("pay-link", res.status, out?.error);
      return null;
    }
    return out.short_url || out.url;
  } catch (e) {
    console.error("pay-link", e);
    return null;
  }
}

/** 5585999998888 a partir do telefone do cadastro; null se não parecer celular brasileiro. */
function waPhone(phone: string | null): string | null {
  const d = (phone ?? "").replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) return `55${d}`;
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) return d;
  return null;
}

/** Conversa recente com o contato (qualquer lado): não interrompe. */
async function talkingSince(phone: string, interval: string): Promise<boolean> {
  const [r] = await sql`
    select exists (select 1 from melhoraco.whatsapp_messages where right(contact_phone, 8) = ${phone.slice(-8)}
      and sent_at > now() - ${interval}::interval) as busy`;
  return !!r?.busy;
}

/**
 * Pós-venda em 3 mensagens, contadas de quando o pedido entra em "Pós venda": 1 dia (avaliação no
 * Google), 3 dias (indicação com link próprio /i/<código>) e 15 dias (foto). Uma por rodada.
 */
async function sendPostsale(settings: AutomationSettings): Promise<Record<string, unknown>> {
  if (budget <= 0) return { skipped: "limite por hora" };
  if (!settings.postsale_enabled) return { skipped: "desligado" };
  if (!withinOutreachHours()) return { skipped: "fora do horário" };
  const candidates = await sql`
    select q.id, q.pos_venda_at, q.postsale_step, c.name, c.phone
    from melhoraco.quotes q join melhoraco.clients c on c.id = q.client_id
    where q.pos_venda_at < now() - interval '24 hours' and q.pos_venda_at > now() - interval '25 days'
      and q.postsale_step < 3
      and (q.postsale_step = 0 or q.postsale_sent_at is null or q.postsale_sent_at < now() - interval '1 day') -- 1 dia entre uma e outra
    order by q.pos_venda_at limit 20`;
  for (const q of candidates) {
    const step = postsaleDueStep(Number(q.postsale_step), q.pos_venda_at as string);
    if (!step) continue;
    const phone = waPhone(q.phone);
    if (!phone) {
      await sql`update melhoraco.quotes set postsale_step = 3, postsale_sent_at = coalesce(postsale_sent_at, now()) where id = ${q.id}`; // sem WhatsApp
      continue;
    }
    if (await talkingSince(phone, "6 hours")) continue;
    let link: string | null = null;
    if (step === 2) {
      const [{ code }] = await sql`select melhoraco.ensure_referral_code(${q.id}) as code`;
      link = code ? `https://melhoraco.vercel.app/sistema/i/${code}` : null;
    }
    const text = renderPostsaleStep(step, settings, q.name ?? "", settings.review_url, link);
    if (!text) {
      await sql`update melhoraco.quotes set postsale_step = ${step} where id = ${q.id}`; // sem o necessário: pula esta
      continue;
    }
    const sent = await sendEvolutionText(sql, phone, text, { automation: "postsale", step, quote_id: q.id });
    if (sent.ok) {
      budget--;
      await sql`update melhoraco.quotes set postsale_step = ${step}, postsale_sent_at = now() where id = ${q.id}`; // última enviada
      return { sent: q.id, step };
    }
    return { failed: q.id, step, error: sent.error };
  }
  return { skipped: "nada pendente" };
}

/** Abriu o link de pagamento há 2h (até 2 dias) e não pagou: um lembrete só. */
async function sendPayReminder(settings: AutomationSettings): Promise<Record<string, unknown>> {
  if (budget <= 0) return { skipped: "limite por hora" };
  if (!settings.pay_reminder_enabled) return { skipped: "desligado" };
  if (!withinOutreachHours()) return { skipped: "fora do horário" };
  const candidates = await sql`
    select q.id, q.pay_code, c.name, c.phone from melhoraco.quotes q join melhoraco.clients c on c.id = q.client_id
    where q.pay_link_opened_at < now() - interval '2 hours' and q.pay_link_opened_at > now() - interval '2 days'
      and q.pay_reminder_sent_at is null and q.payment_status is distinct from 'paid'
      and coalesce(q.status, '') not in ('recusado', 'cancelado')
    order by q.pay_link_opened_at limit 5`;
  for (const q of candidates) {
    const phone = waPhone(q.phone);
    if (!phone || !q.pay_code) {
      await sql`update melhoraco.quotes set pay_reminder_sent_at = now() where id = ${q.id}`;
      continue;
    }
    if (await talkingSince(phone, "1 hour")) continue;
    const link = `https://melhoraco.vercel.app/sistema/pagar/${q.pay_code}`;
    const text = fillTemplate(settings.pay_reminder_text, firstName(q.name)).replace(/\{link\}/g, () => link);
    const sent = await sendEvolutionText(sql, phone, text, { automation: "pay_reminder", quote_id: q.id });
    if (sent.ok) {
      budget--;
      await sql`update melhoraco.quotes set pay_reminder_sent_at = now() where id = ${q.id}`;
      return { sent: q.id };
    }
    return { failed: q.id, error: sent.error };
  }
  return { skipped: "nada pendente" };
}

/** Avisos de andamento do pedido (pago, em produção, entregue), da fila preenchida pelo banco. */
async function sendStatusUpdates(settings: AutomationSettings): Promise<Record<string, unknown>> {
  if (budget <= 0) return { skipped: "limite por hora" };
  if (!settings.status_notify_enabled) return { skipped: "desligado" };
  if (!withinSendingHours()) return { skipped: "fora do horário" };
  // Mudanças antigas (mais de 3 dias) ou de pedidos antigos não viram mensagem.
  await sql`
    update melhoraco.whatsapp_status_queue s set status = 'pulada', error = 'antigo'
    from melhoraco.quotes q
    where s.quote_id = q.id and s.status = 'fila'
      and (s.created_at < now() - interval '3 days' or q.created_at < now() - interval '60 days')`;
  const items = await sql`
    select s.id, s.event, s.quote_id, c.name, c.phone
    from melhoraco.whatsapp_status_queue s
    join melhoraco.quotes q on q.id = s.quote_id
    left join melhoraco.clients c on c.id = q.client_id
    where s.status = 'fila'
    order by s.created_at limit 3`;
  let sentCount = 0;
  for (const it of items) {
    const phone = waPhone(it.phone);
    const template = it.event === "paid" ? settings.status_paid_text
      : it.event === "production" ? settings.status_production_text : settings.status_delivered_text;
    if (!phone || !template?.trim()) {
      await sql`update melhoraco.whatsapp_status_queue set status = 'pulada', error = ${phone ? "sem texto" : "sem WhatsApp"} where id = ${it.id}`;
      continue;
    }
    const sent = await sendEvolutionText(sql, phone, fillTemplate(template, firstName(it.name)), { automation: `status_${it.event}`, quote_id: it.quote_id });
    await sql`update melhoraco.whatsapp_status_queue set status = ${sent.ok ? "enviada" : "falhou"}, sent_at = now(),
      error = ${sent.ok ? null : sent.error} where id = ${it.id}`;
    if (sent.ok) { sentCount++; budget--; }
    if (budget <= 0) break;
    await sleep(5000);
  }
  return { sent: sentCount };
}

/** Pedido feito no site (quiz/LP) sem conversa no WhatsApp: 5 min depois, o robô chama com o link de pagamento. */
async function sendSiteFollowup(settings: AutomationSettings): Promise<Record<string, unknown>> {
  if (budget <= 0) return { skipped: "limite por hora" };
  if (!settings.site_followup_enabled) return { skipped: "desligado" };
  if (!withinSendingHours()) return { skipped: "fora do horário" };
  const candidates = await sql`
    select q.id, q.client_id, q.notes, q.created_at, c.name, c.phone, melhoraco.quote_total(q.id) as total
    from melhoraco.quotes q join melhoraco.clients c on c.id = q.client_id
    where q.source = 'lp' and q.site_followup_at is null and q.status = 'pendente'
      and q.payment_status is distinct from 'paid'
      and q.created_at < now() - interval '5 minutes' and q.created_at > now() - interval '24 hours'
    order by q.created_at limit 3`;
  for (const q of candidates) {
    const phone = waPhone(q.phone);
    const [talked] = phone ? await sql`
      select exists (select 1 from melhoraco.whatsapp_messages where right(contact_phone, 8) = ${phone.slice(-8)}
        and sent_at > ${q.created_at}) as yes` : [{ yes: false }];
    if (!phone || talked?.yes) {
      // Sem telefone, ou o cliente já chamou no WhatsApp: fica com o atendimento normal.
      await sql`update melhoraco.quotes set site_followup_at = now() where id = ${q.id}`;
      continue;
    }
    const link = await createPayLink(q.id);
    const text = renderSiteFollowup(settings.site_followup_text, q.name ?? "", desiredNumberFromNotes(q.notes), Number(q.total) || null, link);
    if (!text) {
      await sql`update melhoraco.quotes set site_followup_at = now() where id = ${q.id}`;
      continue;
    }
    const sent = await sendEvolutionText(sql, phone, text, { automation: "site_followup", quote_id: q.id });
    await sql`update melhoraco.quotes set site_followup_at = now() where id = ${q.id}`;
    if (!sent.ok) return { failed: q.id, error: sent.error };
    budget--;
    // Número como o WhatsApp devolve (muitos sem o 9 extra), para o robô reconhecer a resposta.
    const [jid] = await sql`
      select split_part(raw->'response'->'key'->>'remoteJid', '@', 1) as phone from melhoraco.whatsapp_messages
      where wa_message_id = ${sent.waId}`;
    const leadPhone = jid?.phone || phone;
    await sql`
      insert into melhoraco.whatsapp_leads (contact_phone, contact_name, first_text, from_ad, client_id, quote_id, auto_reply_at)
      values (${leadPhone}, ${q.name}, '[pedido pelo site]', false, ${q.client_id}, ${q.id}, now())
      on conflict (contact_phone) do nothing`;
    return { sent: q.id };
  }
  return { skipped: "nada pendente" };
}

/**
 * Cliente esperando resposta há mais de N minutos (seg–sáb 8h–19h): aviso no celular da equipe, uma vez
 * por mensagem. Olha os últimos 3 dias: mensagem da noite, do domingo ou que chegou atrasada depois de
 * uma queda do WhatsApp também avisa.
 */
async function sendWaitingAlert(settings: AutomationSettings): Promise<Record<string, unknown>> {
  if (!settings.waiting_alert_enabled) return { skipped: "desligado" };
  if (!withinSendingHours() || new Date(Date.now() - 3 * 3_600_000).getUTCHours() >= 19) return { skipped: "fora do horário" };
  const minutes = Math.max(5, Number(settings.waiting_alert_minutes) || 10);
  const waiting = await sql`
    with last as (
      select distinct on (contact_phone) contact_phone, direction, sent_at, contact_name
      from melhoraco.whatsapp_messages
      where sent_at > now() - interval '3 days' and contact_phone not like 'lid:%'
        and message_type not in ('reaction', 'protocol')
      order by contact_phone, sent_at desc
    )
    select l.contact_phone, l.sent_at,
      coalesce((select c.name from melhoraco.clients c
                where right(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g'), 8) = right(l.contact_phone, 8) limit 1),
               (select m.contact_name from melhoraco.whatsapp_messages m where m.contact_phone = l.contact_phone
                  and m.contact_name is not null order by m.sent_at desc limit 1)) as name
    from last l
    left join melhoraco.whatsapp_wait_alerts a on a.contact_phone = l.contact_phone
    where l.direction = 'in' and l.sent_at < now() - make_interval(mins => ${minutes}::int)
      and (a.last_in_at is null or a.last_in_at < l.sent_at)
    order by l.sent_at`;
  if (!waiting.length) return { skipped: "ninguém esperando" };
  const names = waiting.map((w: { name?: string | null }) => (w.name ?? "").trim().split(/\s+/)[0] || "cliente");
  await sql`select melhoraco.notify_push('waiting_customers', ${sql.json({
    count: waiting.length, minutes, names: names.slice(0, 3), phone: waiting[0].contact_phone,
  })})`;
  for (const w of waiting) {
    await sql`
      insert into melhoraco.whatsapp_wait_alerts (contact_phone, last_in_at, alerted_at) values (${w.contact_phone}, ${w.sent_at}, now())
      on conflict (contact_phone) do update set last_in_at = excluded.last_in_at, alerted_at = now()`;
  }
  return { alerted: waiting.length };
}

/**
 * Retomada: cliente que escreveu e está sem resposta há 15 min ou mais (até 7 dias). O robô passa as
 * mensagens pelo atendimento automático como se tivessem acabado de chegar (webhook, modo replay):
 * lead continua o roteiro, contato novo recebe a abertura, conversa do atendente com orçamento pendente
 * vira lead. Se o robô não souber responder (ou for pedido em andamento), manda "vi sua mensagem" e
 * avisa a equipe no celular. Contato pessoal (sem lead nem orçamento) fica de fora.
 * Um contato por rodada, dentro do limite por hora, nunca logo depois de uma queda (401).
 */
async function sendCatchup(settings: AutomationSettings): Promise<Record<string, unknown>> {
  if (settings.catchup_enabled === false) return { skipped: "desligado" };
  if (budget <= 0) return { skipped: "limite por hora" };
  if (!withinSendingHours()) return { skipped: "fora do horário" };
  const rows = await sql`
    with last as (
      select distinct on (contact_phone) contact_phone, direction, sent_at, body, message_type
      from melhoraco.whatsapp_messages
      where sent_at > now() - interval '7 days' and contact_phone not like 'lid:%'
        and message_type not in ('reaction', 'protocol')
      order by contact_phone, sent_at desc
    )
    select l.contact_phone, l.sent_at as last_in, l.body as last_text, l.message_type as last_type,
      (select max(sent_at) from melhoraco.whatsapp_messages m where m.contact_phone = l.contact_phone and m.direction = 'out') as last_out,
      wl.contact_phone is not null as is_lead, wl.stop_reason, wl.stopped_at, wl.contact_name as lead_name,
      exists (select 1 from melhoraco.whatsapp_messages m where m.contact_phone = l.contact_phone
              and (m.direction = 'out' or m.sent_at < now() - interval '72 hours')) as had_before,
      exists (select 1 from melhoraco.clients c
              where right(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g'), 8) = right(l.contact_phone, 8)) as known_client,
      (select q.status from melhoraco.quotes q join melhoraco.clients c on c.id = q.client_id
        where right(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g'), 8) = right(l.contact_phone, 8)
          and ((q.status = 'pendente' and q.created_at > now() - interval '30 days')
            or (q.status = 'aprovado' and q.created_at > now() - interval '60 days' and q.pos_venda_at is null))
        order by (q.status = 'aprovado') desc, q.created_at desc limit 1) as open_quote,
      (select m.contact_name from melhoraco.whatsapp_messages m where m.contact_phone = l.contact_phone
         and m.contact_name is not null order by m.sent_at desc limit 1) as push_name,
      c.last_in_at as handled_in, c.hold_at
    from last l
    left join melhoraco.whatsapp_leads wl on wl.contact_phone = l.contact_phone
    left join melhoraco.whatsapp_catchup c on c.contact_phone = l.contact_phone
    where l.direction = 'in' and l.sent_at < now() - interval '15 minutes'
    order by l.sent_at
    limit 200`;
  const due = rows
    .map((r) => ({
      r,
      kind: catchupKind({
        lastIn: iso(r.last_in)!, lastOut: iso(r.last_out), handledIn: iso(r.handled_in),
        isLead: r.is_lead, leadStopReason: r.stopped_at ? (r.stop_reason ?? "parado") : null,
        hadBefore: r.had_before, knownClient: r.known_client, openQuote: r.open_quote ?? null,
        lastText: r.last_text ?? null, lastType: r.last_type ?? null,
      }),
    }))
    .filter((x): x is { r: typeof rows[number]; kind: CatchupKind } => !!x.kind)
    .sort((a, b) => catchupPriority(a.kind) - catchupPriority(b.kind));
  if (!due.length) return { skipped: "ninguém sem resposta" };

  const { r, kind } = due[0];
  const phone: string = r.contact_phone;
  // Marca antes de tentar: se der erro, não fica repetindo o mesmo contato a cada rodada.
  await sql`
    insert into melhoraco.whatsapp_catchup (contact_phone, last_in_at, handled_at, kind, sent)
    values (${phone}, ${r.last_in}, now(), ${kind}, 0)
    on conflict (contact_phone) do update set last_in_at = excluded.last_in_at, handled_at = now(), kind = excluded.kind, sent = 0, result = null`;

  let sent = 0;
  let result = "";
  if (kind !== "pedido") {
    const replay = await callReplay(phone, kind === "orcamento");
    sent = replay.sent ?? 0;
    result = replay.error ? `erro: ${replay.error}` : `robô respondeu ${sent}`;
  }
  if (sent === 0 && kind !== "novo") {
    // O robô não soube responder: avisa que viu (no máximo 1 vez por dia) e chama a equipe.
    // Só avisa o cliente se a mensagem é das últimas 24h (dias depois, "já te respondo" soa estranho);
    // no máximo 1 aviso por dia. A equipe recebe o push de qualquer forma.
    const recentHold = r.hold_at && Date.now() - new Date(r.hold_at).getTime() < 24 * 3_600_000;
    if (!recentHold && shouldSendHold(iso(r.last_in)!)) {
      const text = fillTemplate(settings.catchup_hold_text?.trim() || DEFAULT_CATCHUP_HOLD_TEXT, firstName(r.lead_name ?? r.push_name));
      const hold = await sendEvolutionText(sql, phone, text, { automation: "catchup_hold", kind });
      if (hold.ok) {
        sent = 1;
        await sql`update melhoraco.whatsapp_catchup set hold_at = now() where contact_phone = ${phone}`;
      }
      result += hold.ok ? " · avisou que viu" : ` · aviso falhou: ${hold.error}`;
    }
    const name = (r.lead_name ?? r.push_name ?? "").trim().split(/\s+/)[0] || "cliente";
    await sql`select melhoraco.notify_push('waiting_customers', ${sql.json({ count: 1, minutes: 15, names: [name], phone })})`;
  }
  if (sent > 0) budget--;
  await sql`update melhoraco.whatsapp_catchup set sent = ${sent}, result = ${result.trim()} where contact_phone = ${phone}`;
  return { phone, kind, sent, result: result.trim(), waiting: due.length };
}

/** Chama o webhook em modo replay (é lá que mora o atendimento automático). */
async function callReplay(phone: string, adopt: boolean): Promise<{ sent?: number; error?: string }> {
  const s = await appSecret(sql, "evolution_webhook_secret");
  if (!s) return { error: "sem segredo do webhook" };
  try {
    const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/melhoraco-evolution-webhook?s=${encodeURIComponent(s)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event: "melhoraco.replay", phone, adopt }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return { error: out?.error ?? `HTTP ${res.status}` };
    return { sent: Number(out.sent) || 0 };
  } catch (e) {
    return { error: String(e) };
  }
}
