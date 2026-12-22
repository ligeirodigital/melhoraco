// Envia notificações no celular (Web Push) da Melhoraço.
// Chamada só pelo banco (função melhoraco.notify_push), autenticada pelo header x-push-secret.
// Tipos: sale (venda paga -> investidores), withdrawal_request (pedido de saque -> administradores),
// withdrawal_decided (pedido pago/recusado -> investidor que pediu),
// unpaid_quote (orçamento do site sem pagamento há 2h -> administradores e equipe, com o
// WhatsApp do cliente já com a mensagem e o link do orçamento),
// daily_summary (fim do dia, pelo pg_cron: meta do mês e números de hoje -> administradores),
// waiting_customers (cliente esperando resposta no WhatsApp há N min -> administradores e equipe),
// whatsapp_status (vigia: WhatsApp do sistema parou de receber ou voltou -> administradores),
// pix_receipt (cliente mandou comprovante de Pix: conferir e confirmar -> administradores e equipe),
// pay_on_delivery (cliente escolheu pagar na entrega/retirada pela página do orçamento -> administradores e equipe).
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const brl = (v: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v);
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { db: { schema: "melhoraco" } });

  const { data: secrets } = await db.from("app_secrets").select("key, value").in("key", ["push_secret", "vapid_public", "vapid_private"]);
  const s = Object.fromEntries((secrets ?? []).map((r: { key: string; value: string }) => [r.key, r.value]));
  if (!s.push_secret || req.headers.get("x-push-secret") !== s.push_secret) return json({ error: "unauthorized" }, 401);
  webpush.setVapidDetails("mailto:melhoracooficial@gmail.com", s.vapid_public, s.vapid_private);

  const body = await req.json().catch(() => ({}));
  const kind = String(body.kind ?? "");
  let userIds: string[] = [];
  let message: { title: string; body: string; url: string; tag: string } | null = null;

  if (kind === "sale" && body.quote_id) {
    const { data: q } = await db
      .from("quotes")
      .select("id, payment_amount, delivery_fee, installation_fee, discount_amount, quote_items(quantity, unit_price, product_name, products:product_id(name))")
      .eq("id", body.quote_id)
      .maybeSingle();
    if (!q) return json({ ok: false, reason: "quote_not_found" });
    const items = (q.quote_items ?? []) as Array<{ quantity: number; unit_price: number; product_name?: string; products?: { name?: string } }>;
    const computed = items.reduce((t, i) => t + Number(i.unit_price || 0) * Number(i.quantity || 0), 0)
      + Number(q.delivery_fee || 0) + Number(q.installation_fee || 0) - Number(q.discount_amount || 0);
    const total = Number(q.payment_amount) > 0 ? Number(q.payment_amount) : Math.max(computed, 0);
    const summary = items.slice(0, 2).map((i) => `${i.quantity}× ${i.products?.name ?? i.product_name ?? "item"}`).join(", ");
    const { data: inv } = await db.from("investors").select("user_id").not("user_id", "is", null);
    userIds = (inv ?? []).map((r: { user_id: string }) => r.user_id);
    message = {
      title: `Venda finalizada: ${brl(total)}`,
      body: summary ? `${summary}${items.length > 2 ? " e mais" : ""}. Entra no lucro do mês.` : "Entra no lucro do mês.",
      url: "/sistema/investidor",
      tag: `sale-${q.id}`,
    };
  } else if ((kind === "withdrawal_request" || kind === "withdrawal_decided") && body.request_id) {
    const { data: r } = await db
      .from("withdrawal_requests")
      .select("id, amount, status, requested_by, investors:investor_id(name)")
      .eq("id", body.request_id)
      .maybeSingle();
    if (!r) return json({ ok: false, reason: "request_not_found" });
    const name = (r as { investors?: { name?: string } }).investors?.name ?? "Investidor";
    if (kind === "withdrawal_request") {
      const { data: admins } = await db.from("user_roles").select("user_id").eq("role", "admin");
      userIds = (admins ?? []).map((a: { user_id: string }) => a.user_id);
      message = { title: `Pedido de saque: ${brl(Number(r.amount))}`, body: `${name} pediu um saque. Toque para ver e confirmar o Pix.`, url: "/sistema/dre", tag: `wd-${r.id}` };
    } else {
      userIds = [r.requested_by];
      const paid = r.status === "pago";
      message = {
        title: paid ? `Saque pago: ${brl(Number(r.amount))}` : "Pedido de saque recusado",
        body: paid ? "O valor já saiu do seu saldo. Confira o Pix." : "Abra o painel para ver o motivo.",
        url: "/sistema/investidor",
        tag: `wd-${r.id}`,
      };
    }
  } else if (kind === "unpaid_quote" && body.quote_id) {
    const { data: q } = await db
      .from("quotes")
      .select("id, client_view_token, payment_status, status, delivery_fee, installation_fee, discount_amount, discount_type, clients:client_id(name, phone), quote_items(quantity, unit_price, product_name)")
      .eq("id", body.quote_id)
      .maybeSingle();
    if (!q) return json({ ok: false, reason: "quote_not_found" });
    if (q.payment_status === "paid" || q.status !== "pendente") return json({ ok: true, sent: 0, reason: "already_closed" });
    const client = (q as { clients?: { name?: string; phone?: string } }).clients ?? {};
    const items = (q.quote_items ?? []) as Array<{ quantity: number; unit_price: number; product_name?: string }>;
    const base = items.reduce((t, i) => t + Number(i.unit_price || 0) * Number(i.quantity || 0), 0)
      + Number(q.delivery_fee || 0) + Number(q.installation_fee || 0);
    const disc = q.discount_type === "percent" ? base * Math.min(100, Number(q.discount_amount || 0)) / 100 : Number(q.discount_amount || 0);
    const total = Math.max(0, base - disc);
    const first = (client.name ?? "").trim().split(/\s+/)[0] || "tudo bem";
    const pieces = items.reduce((t, i) => t + Number(i.quantity || 0), 0);
    const size = items[0]?.product_name?.match(/(\d+)\s*cm/i)?.[1];
    const link = `https://melhoraco.vercel.app/sistema/p/q_${q.id}_${q.client_view_token}`;
    const text = `Oi, ${first}! Aqui é da Melhoraço 😊 Vi que você montou o orçamento dos seus números em inox` +
      `${pieces ? ` (${pieces} ${pieces === 1 ? "dígito" : "dígitos"}${size ? ` de ${size} cm` : ""}, ${brl(total)})` : ""}. ` +
      `Ficou alguma dúvida? Se quiser, já dá para finalizar por aqui, com Pix ou cartão em até 3x: ${link}`;
    let phone = String(client.phone ?? "").replace(/\D/g, "");
    if (phone.length === 10 || phone.length === 11) phone = `55${phone}`;
    const { data: team } = await db.from("user_roles").select("user_id").in("role", ["admin", "staff"]);
    userIds = [...new Set((team ?? []).map((a: { user_id: string }) => a.user_id))];
    message = {
      title: `Orçamento sem pagamento: ${client.name?.trim() || "cliente"} · ${brl(total)}`,
      body: "Fez o orçamento pelo site há 2h e ainda não pagou. Toque para chamar no WhatsApp com a mensagem pronta.",
      url: phone ? `https://wa.me/${phone}?text=${encodeURIComponent(text)}` : `/sistema/quotes/${q.id}`,
      tag: `unpaid-${q.id}`,
    };
  } else if (kind === "daily_summary") {
    const { data: g, error } = await db.rpc("sales_goal_summary");
    if (error || !g) return json({ ok: false, reason: error?.message ?? "no_summary" });
    const goal = Number(g.goal) || 0;
    const revenue = Number(g.month_revenue) || 0;
    const missing = Math.max(0, goal - revenue);
    const days = Math.max(1, Number(g.days_left) || 1);
    const { data: admins } = await db.from("user_roles").select("user_id").eq("role", "admin");
    userIds = (admins ?? []).map((a: { user_id: string }) => a.user_id);
    message = {
      title: missing ? `Meta: ${brl(revenue)} de ${brl(goal)} · faltam ${brl(missing)}` : `Meta do mês batida: ${brl(revenue)} 🎉`,
      body: `Hoje: ${g.today_leads} leads, ${g.today_quotes} orçamentos, ${g.today_sales} vendas (${brl(Number(g.today_revenue) || 0)}).` +
        (missing ? ` Ritmo: ${brl(missing / days)}/dia.` : ""),
      url: "/sistema/crm",
      tag: `daily-${new Date().toISOString().slice(0, 10)}`,
    };
  } else if (kind === "waiting_customers") {
    const count = Number(body.count) || 0;
    if (!count) return json({ ok: true, sent: 0 });
    const names = (Array.isArray(body.names) ? body.names : []).map(String).filter(Boolean);
    const { data: team } = await db.from("user_roles").select("user_id").in("role", ["admin", "staff"]);
    userIds = [...new Set((team ?? []).map((a: { user_id: string }) => a.user_id))];
    const who = names.length ? names.join(", ") + (count > names.length ? ` e mais ${count - names.length}` : "") : `${count} clientes`;
    message = {
      title: count === 1 ? `${who} está esperando resposta` : `${count} clientes esperando resposta`,
      body: `${count === 1 ? "Mandou mensagem" : `${who} mandaram mensagem`} há mais de ${Number(body.minutes) || 10} min no WhatsApp. Toque para responder.`,
      url: body.phone ? `/sistema/whatsapp?phone=${encodeURIComponent(String(body.phone))}` : "/sistema/whatsapp",
      tag: "waiting-customers",
    };
  } else if (kind === "whatsapp_status") {
    // Vigia do WhatsApp (melhoraco.whatsapp_watchdog_check): caiu/travou ou voltou -> administradores.
    const { data: admins } = await db.from("user_roles").select("user_id").eq("role", "admin");
    userIds = (admins ?? []).map((a: { user_id: string }) => a.user_id);
    message = body.down
      ? {
        title: "⚠️ WhatsApp do sistema parou de receber",
        body: `${body.reason ? `${String(body.reason)}. ` : ""}O robô está parado. Toque para reconectar pela aba Conexão.`,
        url: "/sistema/whatsapp?tab=conexao",
        tag: "whatsapp-status",
      }
      : { title: "✅ WhatsApp do sistema voltou", body: "As mensagens voltaram a chegar e o robô está respondendo.", url: "/sistema/whatsapp", tag: "whatsapp-status" };
  } else if (kind === "pix_receipt" && body.quote_id) {
    const { data: team } = await db.from("user_roles").select("user_id").in("role", ["admin", "staff"]);
    userIds = [...new Set((team ?? []).map((a: { user_id: string }) => a.user_id))];
    const amount = Number(body.amount) || 0;
    message = {
      title: `🧾 Comprovante de Pix${body.name ? ` de ${String(body.name)}` : ""}`,
      body: `${amount ? brl(amount) : "Valor não lido"}${body.total ? ` · pedido ${brl(Number(body.total))}` : ""}. ${body.matches ? "Confere com o pedido." : "Confira antes de confirmar."} Toque para ver.`,
      url: "/sistema/?comprovantes=1",
      tag: `pix-receipt-${String(body.quote_id)}`,
    };
  } else if (kind === "pay_on_delivery" && body.quote_id) {
    const { data: team } = await db.from("user_roles").select("user_id").in("role", ["admin", "staff"]);
    userIds = [...new Set((team ?? []).map((a: { user_id: string }) => a.user_id))];
    const total = Number(body.total) || 0;
    message = {
      title: `🚚 ${body.name ? String(body.name).trim() : "Cliente"} vai pagar ${String(body.how ?? "na entrega")}`,
      body: `${total ? `Cobrar ${brl(total)}. ` : ""}Pedido escolhido pela página do orçamento: já pode separar. Toque para ver.`,
      url: `/sistema/quotes/${String(body.quote_id)}`,
      tag: `pay-on-delivery-${String(body.quote_id)}`,
    };
  } else if (kind === "backup_alert") {
    // Backup semanal parcial, com falha ou sem cópia externa (melhoraco-weekly-backup) -> administradores.
    const { data: admins } = await db.from("user_roles").select("user_id").eq("role", "admin");
    userIds = (admins ?? []).map((a: { user_id: string }) => a.user_id);
    message = {
      title: "⚠️ Backup semanal precisa de atenção",
      body: String(body.text ?? "Confira o último backup em Configurações → Backups.").slice(0, 180),
      url: "/sistema/settings",
      tag: "backup-alert",
    };
  } else {
    return json({ ok: false, reason: "invalid_kind" }, 400);
  }

  if (!message || userIds.length === 0) return json({ ok: true, sent: 0 });
  const { data: subs } = await db.from("push_subscriptions").select("id, endpoint, p256dh, auth").in("user_id", userIds);
  let sent = 0;
  const expired: string[] = [];
  for (const sub of subs ?? []) {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify(message),
        { TTL: 60 * 60 * 24 },
      );
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) expired.push(sub.id);
      else console.error("[push] falha ao enviar:", code, (e as Error).message);
    }
  }
  if (expired.length) await db.from("push_subscriptions").delete().in("id", expired);
  return json({ ok: true, sent, removed: expired.length });
});
