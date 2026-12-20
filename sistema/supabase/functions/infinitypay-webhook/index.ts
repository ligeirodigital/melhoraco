import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.7.1";
import {
  corsHeaders,
  jsonResponse,
  confirmPayment,
  logPaymentEvent,
  validateWebhookConsistency,
} from "../_shared/infinitypay.ts";
import { isMotoboyOrderNsu } from "../_shared/motoboy.ts";

// ---------- Autenticidade do webhook ----------
// A InfinitePay NÃO assina o corpo do webhook (não há HMAC nem header de
// assinatura na documentação oficial). A forma recomendada para garantir que
// o evento é legítimo é combinar duas defesas:
//   1) Token secreto embutido na URL configurada como webhook_url
//      (ex.: https://.../infinitypay-webhook?token=XYZ). Só a InfinitePay e
//      nós conhecemos essa URL, então o token funciona como shared secret.
//   2) Reconsulta out-of-band ao endpoint oficial POST /payment_check antes
//      de marcar o pedido como pago. Isso confirma junto à própria InfinitePay
//      que a transação existe, está paga e o valor bate.
//
// Configure o segredo em INFINITYPAY_WEBHOOK_TOKEN e use-o na webhook_url.

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifyWithInfinityPay(params: {
  handle: string;
  orderNsu: string;
  transactionNsu?: string | null;
  invoiceSlug?: string | null;
}): Promise<{ ok: boolean; paid?: boolean; paidAmount?: number; orderAmount?: number; raw?: any; reason?: string }> {
  try {
    const res = await fetch("https://api.checkout.infinitepay.io/payment_check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        handle: params.handle.replace(/^@/, ""),
        order_nsu: params.orderNsu,
        transaction_nsu: params.transactionNsu ?? undefined,
        slug: params.invoiceSlug ?? undefined,
      }),
    });
    const raw = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, reason: `payment_check_http_${res.status}`, raw };
    // API devolve amount/paid_amount em CENTAVOS
    const paid = raw?.paid === true || raw?.success === true;
    const paidAmount = raw?.paid_amount != null ? Number(raw.paid_amount) / 100 : undefined;
    const orderAmount = raw?.amount != null ? Number(raw.amount) / 100 : undefined;
    return { ok: true, paid, paidAmount, orderAmount, raw };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/**
 * Sinal (link de 50%, …-S) ou restante (…-R<centavos já pagos>) pago pelo link: confere com o link,
 * consulta a InfinitePay e lança em quote_payments. O restante que completa o total quita o pedido.
 */
async function handleDeposit(supabase: any, kind: "sinal" | "saldo", p: {
  orderNsu: string; amountReais: number | null; paidAmountReais: number | null; invoiceSlug: string | null;
  transactionNsu: string | null; captureMethod: string | null; receiptUrl: string | null; payload: any;
}) {
  const { data: tx } = await supabase
    .from("payment_transactions")
    .select("id, quote_id, amount, status, metadata, user_id")
    .eq("order_nsu", p.orderNsu)
    .eq("provider", "infinitypay")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!tx) return jsonResponse({ ok: false, error: "deposit_not_found" }, 404);
  await logPaymentEvent(supabase, tx.quote_id, "webhook_received", "webhook", p.payload);
  if (tx.status === "paid") return jsonResponse({ ok: true, status: "already_paid" });
  const check = validateWebhookConsistency(
    { amount: Number(tx.amount), invoice_slug: null },
    { amount: p.amountReais, paidAmount: p.paidAmountReais, invoiceSlug: p.invoiceSlug },
  );
  if (!check.ok) {
    await logPaymentEvent(supabase, tx.quote_id, "webhook_rejected", "webhook", { reason: check.reason, payload: p.payload });
    return jsonResponse({ ok: false, error: check.reason }, 409);
  }
  const handle = tx.metadata?.handle as string | undefined;
  if (handle && (p.transactionNsu || p.invoiceSlug)) {
    const verify = await verifyWithInfinityPay({ handle, orderNsu: p.orderNsu, transactionNsu: p.transactionNsu, invoiceSlug: p.invoiceSlug });
    if (!verify.ok || !verify.paid) {
      await logPaymentEvent(supabase, tx.quote_id, "webhook_verification_failed", "webhook", { reason: verify.reason ?? "not_paid_upstream", payload: p.payload });
      return jsonResponse({ ok: false, error: "verification_failed" }, 401);
    }
  }
  const nowIso = new Date().toISOString();
  await supabase.from("payment_transactions").update({
    status: "paid", paid_amount: p.amountReais ?? Number(tx.amount), transaction_nsu: p.transactionNsu, invoice_slug: p.invoiceSlug,
    capture_method: p.captureMethod, confirmed_source: "webhook", checked_at: nowIso, webhook_received_at: nowIso,
    metadata: { ...(tx.metadata || {}), receipt_url: p.receiptUrl, raw: p.payload },
  }).eq("id", tx.id);
  const { data: quote } = await supabase.from("quotes").select("id, user_id").eq("id", tx.quote_id).maybeSingle();
  const how = p.captureMethod === "pix" ? "Pix" : p.captureMethod === "credit_card" ? "Cartão" : (p.captureMethod ?? "pagamento");
  // A trava do banco (quote_payments_cap_at_total) capa no que falta do total
  // e bloqueia lançamento em pedido já quitado, registrando em payment_events.
  const { data: appliedRows } = await supabase.from("quote_payments").insert({
    quote_id: tx.quote_id, user_id: quote?.user_id ?? tx.user_id, kind, amount: Number(tx.amount),
    paid_at: nowIso,
    method: kind === "sinal" ? "sinal_entrega" : how,
    note: kind === "sinal" ? `Sinal pelo link InfinitePay (${p.captureMethod ?? "pagamento"})` : `Restante pelo link InfinitePay (${how})`,
  }).select("amount");
  const appliedAmount = Number(appliedRows?.[0]?.amount ?? 0);
  const excessAmount = Math.round((Number(tx.amount) - appliedAmount) * 100) / 100;
  if (appliedAmount <= 0) {
    return jsonResponse({ ok: true, status: "already_received", excessAmount });
  }
  if (kind === "saldo") {
    const [{ data: total }, { data: received }] = await Promise.all([
      supabase.rpc("quote_total", { p_quote: tx.quote_id }),
      supabase.rpc("quote_received", { p_quote: tx.quote_id }),
    ]);
    const quitado = Number(received) + 0.009 >= Number(total);
    await supabase.from("quotes").update({
      status: "aprovado", updated_at: nowIso,
      ...(quitado ? {
        payment_status: "paid", payment_amount: Number(total), payment_date: nowIso, payment_method: "infinitypay",
        payment_checked_at: nowIso,
        ...(p.transactionNsu ? { payment_transaction_nsu: p.transactionNsu } : {}),
        ...(p.receiptUrl ? { payment_receipt_url: p.receiptUrl } : {}),
      } : {}),
    } as any).eq("id", tx.quote_id);
    await logPaymentEvent(supabase, tx.quote_id, quitado ? "payment_confirmed" : "balance_partial", "webhook", { amount: tx.amount, appliedAmount, excessAmount, transactionNsu: p.transactionNsu, kind });
    return jsonResponse({ ok: true, status: quitado ? "paid" : "balance_partial", appliedAmount, excessAmount });
  }
  const { data: stage } = await supabase.from("pipeline_stages").select("id").eq("name", "Vai pagar na entrega").maybeSingle();
  await supabase.from("quotes")
    .update({ status: "aprovado", updated_at: nowIso, ...(stage?.id ? { pipeline_stage_id: stage.id } : {}) } as any)
    .eq("id", tx.quote_id);
  await logPaymentEvent(supabase, tx.quote_id, "deposit_confirmed", "webhook", { amount: tx.amount, appliedAmount, excessAmount, transactionNsu: p.transactionNsu });
  return jsonResponse({ ok: true, status: "deposit_paid", appliedAmount, excessAmount });
}

/** Parcelas do boleto pagas pelo checkout /parcelas: confere, consulta a InfinitePay e dá baixa em cada parcela. */
async function handleInstallments(supabase: any, p: {
  orderNsu: string; amountReais: number | null; paidAmountReais: number | null; invoiceSlug: string | null;
  transactionNsu: string | null; captureMethod: string | null; receiptUrl: string | null; payload: any;
}) {
  const { data: tx } = await supabase
    .from("payment_transactions")
    .select("id, quote_id, amount, status, metadata, user_id")
    .eq("order_nsu", p.orderNsu)
    .eq("provider", "infinitypay_parcelas")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!tx) return jsonResponse({ ok: false, error: "installments_not_found" }, 404);
  await logPaymentEvent(supabase, tx.quote_id, "webhook_received", "webhook", p.payload);
  if (tx.status === "paid") return jsonResponse({ ok: true, status: "already_paid" });
  const check = validateWebhookConsistency(
    { amount: Number(tx.amount), invoice_slug: null },
    { amount: p.amountReais, paidAmount: p.paidAmountReais, invoiceSlug: p.invoiceSlug },
  );
  if (!check.ok) {
    await logPaymentEvent(supabase, tx.quote_id, "webhook_rejected", "webhook", { reason: check.reason, payload: p.payload });
    return jsonResponse({ ok: false, error: check.reason }, 409);
  }
  const handle = tx.metadata?.handle as string | undefined;
  if (handle && (p.transactionNsu || p.invoiceSlug)) {
    const verify = await verifyWithInfinityPay({ handle, orderNsu: p.orderNsu, transactionNsu: p.transactionNsu, invoiceSlug: p.invoiceSlug });
    if (!verify.ok || !verify.paid) {
      await logPaymentEvent(supabase, tx.quote_id, "webhook_verification_failed", "webhook", { reason: verify.reason ?? "not_paid_upstream", payload: p.payload });
      return jsonResponse({ ok: false, error: "verification_failed" }, 401);
    }
  }
  const nowIso = new Date().toISOString();
  await supabase.from("payment_transactions").update({
    status: "paid", paid_amount: p.amountReais ?? Number(tx.amount), transaction_nsu: p.transactionNsu, invoice_slug: p.invoiceSlug,
    capture_method: p.captureMethod, confirmed_source: "webhook", checked_at: nowIso, webhook_received_at: nowIso,
    metadata: { ...(tx.metadata || {}), receipt_url: p.receiptUrl, raw: p.payload },
  }).eq("id", tx.id);

  const ids: string[] = Array.isArray(tx.metadata?.receivable_ids) ? tx.metadata.receivable_ids : [];
  const { data: rows } = await supabase
    .from("cash_flow_transactions")
    .select("id, amount, status, installment_number, total_installments")
    .eq("quote_id", tx.quote_id)
    .in("id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]);
  const open = (rows || []).filter((r: any) => r.status !== "pago");
  const { data: quote } = await supabase.from("quotes").select("id, user_id").eq("id", tx.quote_id).maybeSingle();
  const method = p.captureMethod === "pix" ? "Pix" : p.captureMethod === "credit_card" ? "Cartão" : "InfinitePay";
  let appliedTotal = 0;
  for (const r of open) {
    await supabase.from("cash_flow_transactions")
      .update({ status: "pago", paid_at: nowIso, transaction_date: nowIso, updated_at: nowIso })
      .eq("id", r.id);
    const { data: appliedRows } = await supabase.from("quote_payments").insert({
      quote_id: tx.quote_id, user_id: quote?.user_id ?? tx.user_id, kind: "parcial", amount: Number(r.amount),
      paid_at: nowIso, method, note: `Parcela ${r.installment_number}/${r.total_installments}`,
    }).select("amount");
    appliedTotal += Number(appliedRows?.[0]?.amount ?? 0);
  }
  const excessAmount = Math.round((open.reduce((acc: number, r: any) => acc + Number(r.amount), 0) - appliedTotal) * 100) / 100;
  await logPaymentEvent(supabase, tx.quote_id, "installments_paid", "webhook", {
    amount: tx.amount, appliedAmount: appliedTotal, excessAmount, transactionNsu: p.transactionNsu, parcelas: open.map((r: any) => `${r.installment_number}/${r.total_installments}`),
  });
  return jsonResponse({ ok: true, status: appliedTotal > 0 ? "installments_paid" : "already_received", count: open.length, appliedAmount: appliedTotal, excessAmount });
}

/**
 * Cobrança do motoboy na porta (order_nsu …-M<centavos já recebidos>, provedor infinitypay_motoboy).
 * Reconsulta a InfinitePay SEMPRE antes de baixar (sem handle ou sem resposta paga = recusa) e confere o valor.
 * A baixa (quote_payments method 'pix_motoboy' + quitação) é atômica em melhoraco.record_motoboy_payment,
 * que trava a cobrança: webhook repetido não lança duas vezes.
 */
async function handleMotoboy(supabase: any, p: {
  orderNsu: string; amountReais: number | null; paidAmountReais: number | null; invoiceSlug: string | null;
  transactionNsu: string | null; captureMethod: string | null; receiptUrl: string | null; payload: any;
}) {
  const { data: tx } = await supabase
    .from("payment_transactions")
    .select("id, quote_id, amount, status, metadata")
    .eq("order_nsu", p.orderNsu)
    .eq("provider", "infinitypay_motoboy")
    .in("status", ["pending", "paid"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!tx) {
    await logPaymentEvent(supabase, null, "webhook_received_orphan", "webhook", p.payload);
    return jsonResponse({ ok: false, error: "motoboy_charge_not_found" }, 404);
  }
  await logPaymentEvent(supabase, tx.quote_id, "webhook_received", "webhook", p.payload);
  if (tx.status === "paid") return jsonResponse({ ok: true, status: "already_paid" });

  const rawStatus = String(p.payload?.status ?? p.payload?.payment_status ?? p.payload?.event ?? "").toLowerCase();
  if (["refused", "failed", "declined", "denied", "canceled", "cancelled", "rejected", "expired", "error"].some((k) => rawStatus.includes(k))) {
    // Recusa no checkout do motoboy: só a cobrança muda; o pedido segue como estava (o motoboy gera outro QR).
    await supabase.from("payment_transactions").update({ status: "refused" }).eq("id", tx.id).eq("status", "pending");
    await logPaymentEvent(supabase, tx.quote_id, "payment_refused", "webhook", { rawStatus, kind: "motoboy", payload: p.payload });
    return jsonResponse({ ok: true, status: "refused" });
  }

  const check = validateWebhookConsistency(
    { amount: Number(tx.amount), invoice_slug: null },
    { amount: p.amountReais, paidAmount: p.paidAmountReais, invoiceSlug: p.invoiceSlug },
  );
  if (!check.ok) {
    await logPaymentEvent(supabase, tx.quote_id, "webhook_rejected", "webhook", { reason: check.reason, kind: "motoboy", payload: p.payload });
    return jsonResponse({ ok: false, error: check.reason }, 409);
  }

  const handle = tx.metadata?.handle as string | undefined;
  if (!handle) {
    await logPaymentEvent(supabase, tx.quote_id, "webhook_verification_failed", "webhook", { reason: "sem_handle", kind: "motoboy", payload: p.payload });
    return jsonResponse({ ok: false, error: "verification_failed" }, 401);
  }
  const verify = await verifyWithInfinityPay({ handle, orderNsu: p.orderNsu, transactionNsu: p.transactionNsu, invoiceSlug: p.invoiceSlug });
  if (!verify.ok || !verify.paid) {
    await logPaymentEvent(supabase, tx.quote_id, "webhook_verification_failed", "webhook", {
      reason: verify.reason ?? "not_paid_upstream", upstream: verify.raw, kind: "motoboy", payload: p.payload,
    });
    return jsonResponse({ ok: false, error: "verification_failed" }, 401);
  }
  // Valor do pedido na InfinitePay (amount); paid_amount pode ter juros do cartão parcelado.
  const upstreamAmount = verify.orderAmount ?? verify.paidAmount;
  if (upstreamAmount != null && Math.abs(upstreamAmount - Number(tx.amount)) > 0.01) {
    await logPaymentEvent(supabase, tx.quote_id, "webhook_amount_mismatch", "webhook", {
      expected: tx.amount, upstream: upstreamAmount, kind: "motoboy", payload: p.payload,
    });
    return jsonResponse({ ok: false, error: "amount_mismatch_upstream" }, 409);
  }

  const { data: result, error } = await supabase.rpc("record_motoboy_payment", {
    p_tx: tx.id,
    p_transaction_nsu: p.transactionNsu,
    p_invoice_slug: p.invoiceSlug,
    p_capture_method: p.captureMethod,
    p_receipt_url: p.receiptUrl,
    p_raw: p.payload,
  });
  if (error) {
    await logPaymentEvent(supabase, tx.quote_id, "webhook_error", "webhook", { reason: error.message, kind: "motoboy" });
    return jsonResponse({ ok: false, error: "record_failed" }, 500);
  }
  // already_received: pedido já quitado; record_motoboy_payment já registrou
  // payment_over_total_blocked com o excedente para conferência/estorno.
  if (result?.status !== "already_paid" && result?.status !== "already_received") {
    await logPaymentEvent(supabase, tx.quote_id, result?.status === "paid" ? "payment_confirmed" : "balance_partial", "webhook", {
      amount: tx.amount, appliedAmount: result?.applied_amount, excessAmount: result?.excess_amount,
      transactionNsu: p.transactionNsu, kind: "motoboy", method: "pix_motoboy",
    });
  }
  return jsonResponse({ ok: true, status: result?.status ?? "paid", channel: "motoboy", appliedAmount: result?.applied_amount, excessAmount: result?.excess_amount });
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    { db: { schema: "melhoraco" } },
  );

  const rawBody = await req.text();

  // 1) Token secreto na URL — defesa contra chamadas anônimas
  const expectedToken = Deno.env.get("MELHORACO_INFINITYPAY_WEBHOOK_TOKEN");
  if (expectedToken) {
    const url = new URL(req.url);
    const provided =
      url.searchParams.get("token") ??
      req.headers.get("x-webhook-token") ??
      "";
    if (!provided || !timingSafeEqual(provided, expectedToken)) {
      await supabase.from("webhook_logs").insert({
        provider: "infinitypay",
        payload: { raw: rawBody.slice(0, 500) },
        status: "invalid_token",
      });
      return jsonResponse({ error: "invalid_token" }, 401);
    }
  }

  let payload: any = null;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }

  await supabase
    .from("webhook_logs")
    .insert({ provider: "infinitypay", payload, status: "received" });

  try {
    const orderNsu: string | null = payload.order_nsu ?? null;
    // InfinityPay envia valores em CENTAVOS.
    const paidAmountReais =
      payload.paid_amount != null ? Number(payload.paid_amount) / 100 : null;
    const amountReais = payload.amount != null ? Number(payload.amount) / 100 : null;
    const invoiceSlug: string | null = payload.invoice_slug ?? payload.slug ?? null;
    const transactionNsu: string | null = payload.transaction_nsu ?? null;
    const captureMethod: string | null = payload.capture_method ?? null;
    const installments: number | null = payload.installments ?? null;
    const receiptUrl: string | null = payload.receipt_url ?? null;

    if (!orderNsu) {
      return jsonResponse({ error: "order_nsu ausente" }, 400);
    }

    // Cobrança do motoboy na entrega (order_nsu …-M<centavos>): baixa como pix_motoboy.
    if (isMotoboyOrderNsu(orderNsu)) {
      return await handleMotoboy(supabase, {
        orderNsu, amountReais, paidAmountReais, invoiceSlug, transactionNsu, captureMethod, receiptUrl, payload,
      });
    }

    // Parcelas do boleto pagas pela página /parcelas (order_nsu …-P<id>).
    if (/^MEL-\d{8}-[A-Z0-9]{6}-P[A-Z0-9]+$/.test(orderNsu)) {
      return await handleInstallments(supabase, {
        orderNsu, amountReais, paidAmountReais, invoiceSlug, transactionNsu, captureMethod, receiptUrl, payload,
      });
    }

    // Sinal de 50% (order_nsu terminado em -S): registra como pagamento parcial, não como pago.
    if (orderNsu.endsWith("-S")) {
      return await handleDeposit(supabase, "sinal", {
        orderNsu, amountReais, paidAmountReais, invoiceSlug, transactionNsu, captureMethod, receiptUrl, payload,
      });
    }

    // Restante depois de um pagamento parcial (order_nsu terminado em -R<centavos>): lança o saldo.
    if (/-R\d+$/.test(orderNsu)) {
      return await handleDeposit(supabase, "saldo", {
        orderNsu, amountReais, paidAmountReais, invoiceSlug, transactionNsu, captureMethod, receiptUrl, payload,
      });
    }

    // 2) Localizar orçamento por order_nsu (com fallback a UUID se ainda houver legacy)
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      orderNsu,
    );
    let q = supabase
      .from("quotes")
      .select("id, payment_status, payment_amount, payment_invoice_slug");
    q = isUuid ? q.or(`order_nsu.eq.${orderNsu},id.eq.${orderNsu}`) : q.eq("order_nsu", orderNsu);
    const { data: quote } = await q.maybeSingle();

    if (!quote) {
      await logPaymentEvent(supabase, null, "webhook_received_orphan", "webhook", payload);
      return jsonResponse({ ok: false, error: "quote_not_found" }, 404);
    }

    await logPaymentEvent(supabase, quote.id, "webhook_received", "webhook", payload);

    // 3) Idempotência antes de validar
    if (quote.payment_status === "paid") {
      await logPaymentEvent(supabase, quote.id, "payment_duplicate_blocked", "webhook", {
        amount: amountReais ?? paidAmountReais, transactionNsu, invoiceSlug, captureMethod,
      });
      return jsonResponse({ ok: true, status: "already_paid" });
    }

    // 3.1) Detectar recusa/cancelamento
    const rawStatus = String(
      payload.status ?? payload.payment_status ?? payload.event ?? "",
    ).toLowerCase();
    const isFailure = [
      "refused", "failed", "declined", "denied", "canceled", "cancelled",
      "rejected", "expired", "error", "payment_failed", "payment_refused",
    ].some((k) => rawStatus.includes(k));

    if (isFailure) {
      const newStatus =
        rawStatus.includes("cancel") ? "canceled"
        : rawStatus.includes("expir") ? "expired"
        : "refused";

      await supabase
        .from("quotes")
        .update({ payment_status: newStatus } as any)
        .eq("id", quote.id);

      await supabase
        .from("payment_transactions")
        .update({ status: newStatus })
        .eq("quote_id", quote.id)
        .neq("status", "paid");

      await logPaymentEvent(supabase, quote.id, "payment_" + newStatus, "webhook", {
        rawStatus, payload,
      });

      return jsonResponse({ ok: true, status: newStatus });
    }

    // 4) Validar consistência (valores em reais).
    //    Usa APENAS o valor esperado do orçamento; sem fallback para o próprio payload,
    //    caso contrário a checagem vira tautologia.
    const check = validateWebhookConsistency(
      { amount: quote.payment_amount, invoice_slug: quote.payment_invoice_slug },
      { amount: amountReais, paidAmount: paidAmountReais, invoiceSlug },
    );

    if (!check.ok) {
      await logPaymentEvent(supabase, quote.id, "webhook_rejected", "webhook", {
        reason: check.reason,
        payload,
      });
      return jsonResponse({ ok: false, error: check.reason }, 409);
    }

    // 4.1) Verificação out-of-band: reconsulta a InfinitePay para confirmar
    // que o pagamento é real. Isso é a validação de autenticidade efetiva —
    // um atacante que forje o payload não consegue fabricar um transaction_nsu
    // que a API oficial retorne como paid=true com o mesmo handle+order_nsu.
    const { data: tx } = await supabase
      .from("payment_transactions")
      .select("metadata")
      .eq("quote_id", quote.id)
      .eq("provider", "infinitypay")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const handle = (tx?.metadata as any)?.handle as string | undefined;

    if (handle && (transactionNsu || invoiceSlug)) {
      const verify = await verifyWithInfinityPay({
        handle,
        orderNsu,
        transactionNsu,
        invoiceSlug,
      });
      if (!verify.ok || !verify.paid) {
        await logPaymentEvent(supabase, quote.id, "webhook_verification_failed", "webhook", {
          reason: verify.reason ?? "not_paid_upstream",
          upstream: verify.raw,
          payload,
        });
        return jsonResponse({ ok: false, error: "verification_failed" }, 401);
      }
      // Confere o valor do pedido (amount); paid_amount pode ter juros do parcelamento.
      const upstreamAmount = verify.orderAmount ?? verify.paidAmount;
      if (
        upstreamAmount != null &&
        quote.payment_amount != null &&
        Math.abs(upstreamAmount - Number(quote.payment_amount)) > 0.01
      ) {
        await logPaymentEvent(supabase, quote.id, "webhook_amount_mismatch", "webhook", {
          expected: quote.payment_amount, upstream: upstreamAmount, payload,
        });
        return jsonResponse({ ok: false, error: "amount_mismatch_upstream" }, 409);
      }
    }


    // 5) Confirmar (idempotente)
    const result = await confirmPayment(supabase, {
      quoteId: quote.id,
      orderNsu,
      source: "webhook",
      // Valor do pedido (sem juros do parcelamento), para relatórios e para a Compra no Meta.
      paidAmount: amountReais ?? paidAmountReais,
      receiptUrl,
      transactionNsu,
      invoiceSlug,
      captureMethod,
      installments,
      rawPayload: payload,
    });

    return jsonResponse({ ok: true, ...result });
  } catch (e) {
    const msg = (e as Error).message;
    console.error("webhook error:", msg);
    return jsonResponse({ ok: false, error: msg }, 500);
  }
});
