import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.7.1";
import {
  corsHeaders,
  jsonResponse,
  generateOrderNsu,
  logPaymentEvent,
} from "../_shared/infinitypay.ts";
import { DELIVERY_TOKEN_RE, motoboyBalance, motoboyOrderNsu } from "../_shared/motoboy.ts";

interface CreateLinkBody {
  quoteId: string;
  /** "sinal" = link de 50% do total (o resto é pago na entrega). "parcelas" = parcelas do boleto em aberto. */
  kind?: "total" | "sinal" | "parcelas" | "motoboy";
  /** Motoboy: token do link /entrega/<token> (o pedido e o valor saem do banco, nunca do navegador). */
  deliveryToken?: string;
  /** Parcelas: código curto do pedido (página pública /parcelas/<código>) e as parcelas escolhidas. */
  payCode?: string;
  receivableIds?: string[];
  handle?: string;
  redirectUrl?: string;
  sandbox?: boolean;
}


/**
 * Celular no formato que a InfinitePay aceita (DDD + 9 dígitos, sem +55). Cadastros antigos vêm sem o 9
 * na frente ("(85) 8734-6697"): o celular ganha o 9. Fixo ou número estranho → undefined (vai sem telefone).
 */
function checkoutPhone(raw: unknown): string | undefined {
  let d = String(raw ?? "").replace(/\D/g, "");
  if (d.length >= 12 && d.startsWith("55")) d = d.slice(2);
  if (d.length === 10 && /[6-9]/.test(d[2])) d = `${d.slice(0, 2)}9${d.slice(2)}`;
  return d.length === 11 && d[2] === "9" ? d : undefined;
}

// Endereço base do sistema (ex.: https://melhoraco.vercel.app/sistema).
// Usa o redirectUrl enviado pelo site, cortando o trecho /pedido/... se houver.
function appBase(redirectUrl?: string): string {
  const fallback = (Deno.env.get("MELHORACO_SITE_URL") ?? "https://melhoraco.vercel.app/sistema").replace(/\/+$/, "");
  if (!redirectUrl) return fallback;
  try {
    const u = new URL(redirectUrl);
    const path = u.pathname.replace(/\/pedido\/.*$/, "").replace(/\/+$/, "");
    return `${u.origin}${path}`;
  } catch {
    return fallback;
  }
}

/**
 * Link de pagamento das parcelas do boleto escolhidas pelo cliente na página /parcelas/<código>.
 * O valor vem do banco (só parcelas em aberto do próprio pedido). O aviso de pagamento usa order_nsu …-P<id>.
 */
async function createInstallmentsLink(supabase: any, body: CreateLinkBody, supabaseUrl: string) {
  const code = String(body.payCode ?? "");
  const ids = Array.isArray(body.receivableIds) ? body.receivableIds.map(String).slice(0, 24) : [];
  if (!/^[a-z0-9]{8}$/.test(code) || ids.length === 0) return jsonResponse({ error: "Escolha ao menos uma parcela" }, 400);

  const { data: quote } = await supabase
    .from("quotes")
    .select("id, user_id, order_nsu, clients:client_id ( name, phone )")
    .eq("pay_code", code)
    .maybeSingle();
  if (!quote) return jsonResponse({ error: "Pedido não encontrado" }, 404);

  const { data: rows } = await supabase
    .from("cash_flow_transactions")
    .select("id, amount, status, installment_number, total_installments")
    .eq("quote_id", quote.id)
    .eq("type", "income")
    .not("installment_number", "is", null)
    .in("id", ids);
  const open = (rows || []).filter((r: any) => r.status !== "pago");
  if (open.length !== ids.length) return jsonResponse({ error: "Alguma parcela já foi paga. Atualize a página." }, 409);

  const amount = Math.round(open.reduce((s: number, r: any) => s + Number(r.amount || 0), 0) * 100) / 100;
  if (amount <= 0) return jsonResponse({ error: "Valor inválido" }, 400);

  const { data: bs } = await supabase
    .from("business_settings")
    .select("infinitypay_handle")
    .eq("user_id", quote.user_id)
    .maybeSingle();
  const cleanHandle = String(bs?.infinitypay_handle || "").trim().replace(/^[@$]+/, "");
  if (!cleanHandle) return jsonResponse({ error: "handle da InfinityPay não configurado" }, 400);

  let orderNsu = quote.order_nsu as string | null;
  if (!orderNsu) {
    orderNsu = generateOrderNsu(quote.id);
    await supabase.from("quotes").update({ order_nsu: orderNsu }).eq("id", quote.id);
  }
  const linkNsu = `${orderNsu}-P${Date.now().toString(36).toUpperCase()}`;
  const labels = open
    .sort((a: any, b: any) => a.installment_number - b.installment_number)
    .map((r: any) => `${r.installment_number}/${r.total_installments}`);
  const description = `Parcela${labels.length > 1 ? "s" : ""} ${labels.join(", ")} - Melhoraço`.substring(0, 100);

  const webhookToken = Deno.env.get("MELHORACO_INFINITYPAY_WEBHOOK_TOKEN") ?? "";
  const webhookUrl =
    `${supabaseUrl}/functions/v1/melhoraco-infinitypay-webhook` +
    (webhookToken ? `?token=${encodeURIComponent(webhookToken)}` : "");
  const client = quote.clients || {};
  const payload: Record<string, unknown> = {
    handle: cleanHandle,
    order_nsu: linkNsu,
    redirect_url: `${appBase(body.redirectUrl)}/parcelas/${code}?pago=1`,
    webhook_url: webhookUrl,
    items: [{ quantity: 1, price: Math.round(amount * 100), description }],
    customer: { name: client.name || "Cliente", phone_number: checkoutPhone(client.phone) },
  };
  const call = async () => {
    const res = await fetch("https://api.checkout.infinitepay.io/links", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return { res, json: await res.json().catch(() => ({})) };
  };
  let { res, json } = await call();
  if (res.status === 422 && json?.errors?.customer) {
    delete payload.customer;
    ({ res, json } = await call());
  }
  if (!res.ok) {
    await logPaymentEvent(supabase, quote.id, "checkout_failed", "create_link", { status: res.status, details: json, kind: "parcelas" });
    return jsonResponse({ error: "Falha ao gerar link InfinityPay", status: res.status }, 502);
  }
  const checkoutUrl: string =
    json?.url || json?.checkout_url || json?.data?.url ||
    (json?.slug ? `https://checkout.infinitepay.io/${cleanHandle}/${json.slug}` : "");
  if (!checkoutUrl) return jsonResponse({ error: "Resposta InfinityPay sem URL" }, 502);
  const invoiceSlug: string | null = json?.slug || json?.invoice_slug || json?.data?.slug || null;

  await supabase.from("payment_transactions").insert({
    user_id: quote.user_id,
    quote_id: quote.id,
    // Provedor próprio: as rotinas do pagamento do pedido (total/sinal) só olham "infinitypay".
    provider: "infinitypay_parcelas",
    external_id: linkNsu,
    order_nsu: linkNsu,
    invoice_slug: invoiceSlug,
    amount,
    status: "pending",
    payment_link: checkoutUrl,
    checkout_url: checkoutUrl,
    metadata: { handle: cleanHandle, mode: "api_links", kind: "parcelas", receivable_ids: open.map((r: any) => r.id), response: json },
  });
  await logPaymentEvent(supabase, quote.id, "checkout_created", "create_link", { amount, kind: "parcelas", orderNsu: linkNsu, parcelas: labels });
  return jsonResponse({ url: checkoutUrl, checkout_url: checkoutUrl, amount });
}

/**
 * Cobrança do motoboy na porta (/entrega/<token>): checkout da InfinitePay só do saldo do pedido.
 * Idempotente: o mesmo saldo reaproveita a cobrança pendente (identificador …-M<centavos já recebidos>).
 * Não mexe no valor esperado do pagamento total nem nos links do cliente (provedor próprio).
 */
async function createMotoboyLink(supabase: any, body: CreateLinkBody, supabaseUrl: string) {
  const token = String(body.deliveryToken ?? "");
  if (!DELIVERY_TOKEN_RE.test(token)) return jsonResponse({ error: "Link do motoboy inválido" }, 400);

  const { data: link } = await supabase
    .from("delivery_links")
    .select("quote_id, revoked_at, expires_at")
    .eq("token", token)
    .maybeSingle();
  if (!link) return jsonResponse({ error: "Link do motoboy não encontrado" }, 404);
  if (link.revoked_at) return jsonResponse({ error: "Link do motoboy revogado", status: "revoked" }, 410);
  if (Date.parse(link.expires_at) <= Date.now()) return jsonResponse({ error: "Link do motoboy expirado", status: "expired" }, 410);

  const quoteId = link.quote_id as string;
  const { data: quote } = await supabase
    .from("quotes")
    .select("id, user_id, order_nsu, payment_status, clients:client_id ( name, phone )")
    .eq("id", quoteId)
    .maybeSingle();
  if (!quote) return jsonResponse({ error: "Pedido não encontrado" }, 404);
  if (quote.payment_status === "paid") return jsonResponse({ error: "Este pedido já está pago", status: "paid" }, 409);

  const [{ data: dbTotal, error: totalErr }, { data: dbReceived }] = await Promise.all([
    supabase.rpc("quote_total", { p_quote: quoteId }),
    supabase.rpc("quote_received", { p_quote: quoteId }),
  ]);
  if (totalErr) return jsonResponse({ error: "Não foi possível calcular o total" }, 500);
  const received = Math.round(Math.max(0, Number(dbReceived) || 0) * 100) / 100;
  const amount = motoboyBalance(Number(dbTotal) || 0, received);
  if (amount <= 0) return jsonResponse({ error: "Este pedido já está quitado", status: "paid" }, 409);

  let orderNsu = quote.order_nsu as string | null;
  if (!orderNsu) {
    orderNsu = generateOrderNsu(quote.id);
    await supabase.from("quotes").update({ order_nsu: orderNsu }).eq("id", quote.id);
  }
  const linkNsu = motoboyOrderNsu(orderNsu, received);

  // Já existe cobrança pendente deste saldo: devolve a mesma (sem criar outra na InfinitePay).
  const pending = async () => {
    const { data } = await supabase
      .from("payment_transactions")
      .select("id, amount, checkout_url, payment_link")
      .eq("provider", "infinitypay_motoboy")
      .eq("order_nsu", linkNsu)
      .eq("status", "pending")
      .maybeSingle();
    return data && Math.abs(Number(data.amount) - amount) < 0.01 ? data : null;
  };
  const existing = await pending();
  if (existing) {
    return jsonResponse({ checkout_url: existing.checkout_url || existing.payment_link, amount, reused: true });
  }

  const { data: bs } = await supabase
    .from("business_settings")
    .select("infinitypay_handle")
    .eq("user_id", quote.user_id)
    .maybeSingle();
  const cleanHandle = String(bs?.infinitypay_handle || "").trim().replace(/^[@$]+/, "");
  if (!cleanHandle) return jsonResponse({ error: "handle da InfinityPay não configurado" }, 400);

  const webhookToken = Deno.env.get("MELHORACO_INFINITYPAY_WEBHOOK_TOKEN") ?? "";
  const webhookUrl =
    `${supabaseUrl}/functions/v1/melhoraco-infinitypay-webhook` +
    (webhookToken ? `?token=${encodeURIComponent(webhookToken)}` : "");
  const client = quote.clients || {};
  const payload: Record<string, unknown> = {
    handle: cleanHandle,
    order_nsu: linkNsu,
    // Quem paga é o cliente (escaneou o QR): volta para a página de pedido, não para a do motoboy.
    redirect_url: `${appBase(body.redirectUrl)}/pedido/${quoteId}/sucesso`,
    webhook_url: webhookUrl,
    items: [{ quantity: 1, price: Math.round(amount * 100), description: "Pagamento na entrega - Melhoraço" }],
    customer: { name: client.name || "Cliente", phone_number: checkoutPhone(client.phone) },
  };
  const call = async () => {
    const res = await fetch("https://api.checkout.infinitepay.io/links", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return { res, json: await res.json().catch(() => ({})) };
  };
  let { res, json } = await call();
  if (res.status === 422 && json?.errors?.customer) {
    delete payload.customer;
    ({ res, json } = await call());
  }
  if (!res.ok) {
    await logPaymentEvent(supabase, quoteId, "checkout_failed", "create_link", { status: res.status, details: json, kind: "motoboy" });
    return jsonResponse({ error: "Falha ao gerar link InfinityPay", status: res.status }, 502);
  }
  const checkoutUrl: string =
    json?.url || json?.checkout_url || json?.data?.url ||
    (json?.slug ? `https://checkout.infinitepay.io/${cleanHandle}/${json.slug}` : "");
  if (!checkoutUrl) return jsonResponse({ error: "Resposta InfinityPay sem URL" }, 502);
  const invoiceSlug: string | null = json?.slug || json?.invoice_slug || json?.data?.slug || null;

  // Cobrança do motoboy de um saldo antigo deixa de valer.
  await supabase
    .from("payment_transactions")
    .update({ status: "replaced" })
    .eq("quote_id", quoteId)
    .eq("provider", "infinitypay_motoboy")
    .eq("status", "pending")
    .neq("order_nsu", linkNsu);

  const { error: insErr } = await supabase.from("payment_transactions").insert({
    user_id: quote.user_id,
    quote_id: quoteId,
    provider: "infinitypay_motoboy",
    external_id: linkNsu,
    order_nsu: linkNsu,
    invoice_slug: invoiceSlug,
    amount,
    status: "pending",
    payment_link: checkoutUrl,
    checkout_url: checkoutUrl,
    metadata: { handle: cleanHandle, mode: "api_links", kind: "motoboy", received, response: json },
  });
  if (insErr) {
    // Dois toques ao mesmo tempo: o índice único deixa só uma cobrança; devolve a que ficou.
    const winner = await pending();
    if (winner) return jsonResponse({ checkout_url: winner.checkout_url || winner.payment_link, amount, reused: true });
    return jsonResponse({ error: "Não foi possível salvar a cobrança" }, 500);
  }
  await logPaymentEvent(supabase, quoteId, "checkout_created", "create_link", { amount, kind: "motoboy", orderNsu: linkNsu, invoiceSlug });
  return jsonResponse({ checkout_url: checkoutUrl, amount, reused: false });
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const supabase = createClient(supabaseUrl, serviceKey, { db: { schema: "melhoraco" } });

  try {
    const body = (await req.json()) as CreateLinkBody;
    if (body.kind === "parcelas") return await createInstallmentsLink(supabase, body, supabaseUrl);
    if (body.kind === "motoboy") return await createMotoboyLink(supabase, body, supabaseUrl);
    const { quoteId, handle, redirectUrl, sandbox } = body;
    const isDeposit = body.kind === "sinal";

    if (!quoteId) {
      return jsonResponse({ error: "quoteId é obrigatório" }, 400);
    }

    // 1) Buscar orçamento + cliente + itens (fonte da verdade no banco)
    const { data: quote, error: qErr } = await supabase
      .from("quotes")
      .select(
        `id, user_id, client_id, delivery_fee, installation_fee, discount_amount, discount_type, down_payment,
         delivery_value, installation_value, order_nsu,
         clients:client_id ( name, phone, cnpj_cpf, address, address_number,
           address_complement, cep ),
         quote_items ( unit_price, quantity, product_id, products:product_id (name) )`,
      )
      .eq("id", quoteId)
      .maybeSingle();

    if (qErr || !quote) {
      return jsonResponse({ error: "Orçamento não encontrado", details: qErr?.message }, 404);
    }

    // 1.1) Buscar configurações de InfinityPay do dono do orçamento
    const { data: bs } = await supabase
      .from("business_settings")
      .select("infinitypay_handle, infinitypay_sandbox")
      .eq("user_id", quote.user_id)
      .maybeSingle();

    const effectiveHandle = (handle && String(handle).trim()) || (bs?.infinitypay_handle || null);
    const effectiveSandbox = sandbox ?? Boolean(bs?.infinitypay_sandbox);

    // 2) Total: o mesmo do banco (melhoraco.quote_total), com a regra da página: itens + entrega
    //    (R$0 com frete grátis) + instalação, menos o desconto (% sobre tudo isso ou valor fixo).
    const { data: dbTotal, error: totalErr } = await supabase.rpc("quote_total", { p_quote: quoteId });
    if (totalErr) return jsonResponse({ error: "Não foi possível calcular o total", details: totalErr.message }, 500);
    const fullAmount = Math.round(Math.max(0, Number(dbTotal) || 0) * 100) / 100;
    // Já entrou parte (sinal, Pix, parcial)? O link cobra só o restante ("saldo").
    const { data: dbReceived } = await supabase.rpc("quote_received", { p_quote: quoteId });
    const received = isDeposit ? 0 : Math.round(Math.max(0, Number(dbReceived) || 0) * 100) / 100;
    const isBalance = !isDeposit && received > 0;
    if (isBalance && received >= fullAmount) return jsonResponse({ error: "Este pedido já está quitado" }, 409);
    const kind: "sinal" | "saldo" | "total" = isDeposit ? "sinal" : isBalance ? "saldo" : "total";
    // Sinal: o valor combinado no orçamento (down_payment); sem valor combinado, 50% do total.
    const combinedDeposit = Number(quote.down_payment);
    const depositAmount = combinedDeposit > 0 ? Math.min(combinedDeposit, fullAmount) : fullAmount * 0.5;
    const amount = isDeposit
      ? Math.round(depositAmount * 100) / 100
      : Math.round((fullAmount - received) * 100) / 100;

    if (amount <= 0) return jsonResponse({ error: "Valor total inválido" }, 400);

    // 3) Garantir order_nsu persistido
    let orderNsu = quote.order_nsu as string | null;
    if (!orderNsu) {
      orderNsu = generateOrderNsu(quote.id);
      await supabase.from("quotes").update({ order_nsu: orderNsu }).eq("id", quote.id);
    }

    // Sinal (…-S) e restante (…-R<valor já pago>) têm identificador próprio: o aviso de pagamento
    // não se confunde com o total, e cada restante novo (depois de outro pagamento) é um link novo.
    const linkNsu = isDeposit ? `${orderNsu}-S` : isBalance ? `${orderNsu}-R${Math.round(received * 100)}` : orderNsu;

    const client = (quote as any).clients || {};
    const clientName = client.name || "Cliente";
    const description = (isDeposit ? "Sinal 50% - " : isBalance ? "Restante - " : "") + (
      quote.quote_items?.[0]?.products?.name
        ? `${quote.quote_items[0].products.name}${(quote.quote_items?.length || 0) > 1 ? " e outros" : ""}`
        : `Orçamento ${orderNsu}`
    ).substring(0, 100);

    // ============ SANDBOX MODE ============
    if (effectiveSandbox) {
      const sandboxUrl = `${appBase(redirectUrl)}/sandbox/pay/${quoteId}?amount=${amount}`;

      await supabase.from("payment_transactions").insert({
        user_id: quote.user_id,
        quote_id: quoteId,
        provider: "infinitypay",
        external_id: `sandbox_${quoteId}`,
        order_nsu: orderNsu,
        amount,
        status: "pending",
        payment_link: sandboxUrl,
        checkout_url: sandboxUrl,
        metadata: { sandbox: true, handle: handle || "sandbox" },
      });
      await supabase
        .from("quotes")
        .update({ payment_status: "pending", payment_method: "infinitypay" } as any)
        .eq("id", quoteId);

      await logPaymentEvent(supabase, quoteId, "checkout_created", "sandbox", {
        amount,
        orderNsu,
      });

      return jsonResponse({
        url: sandboxUrl,
        checkout_url: sandboxUrl,
        order_nsu: orderNsu,
        sandbox: true,
      });
    }

    // ============ MODO REAL ============
    if (!effectiveHandle) {
      return jsonResponse(
        { error: "handle da InfinityPay não configurado. Configure em Configurações." },
        400,
      );
    }

    const webhookToken = Deno.env.get("MELHORACO_INFINITYPAY_WEBHOOK_TOKEN") ?? "";
    const webhookUrl =
      `${supabaseUrl}/functions/v1/melhoraco-infinitypay-webhook` +
      (webhookToken ? `?token=${encodeURIComponent(webhookToken)}` : "");
    const priceInCents = Math.round(amount * 100);
    const cleanHandle = String(effectiveHandle).trim().replace(/^[@$]+/, "");

    const successUrl = `${appBase(redirectUrl)}/pedido/${quoteId}/sucesso`;

    // ============ API oficial: POST /links ============
    // https://api.checkout.infinitepay.io/links
    const payload: Record<string, unknown> = {
      handle: cleanHandle,
      order_nsu: linkNsu,
      redirect_url: successUrl,
      webhook_url: webhookUrl,
      items: [{ quantity: 1, price: priceInCents, description: description }],
    };
    payload.customer = { name: clientName, phone_number: checkoutPhone(client.phone) };

    const callLinks = async () => {
      const res = await fetch("https://api.checkout.infinitepay.io/links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      return { res, body: await res.json().catch(() => ({})) };
    };
    let { res: apiRes, body: apiBody } = await callLinks();
    // Dado do cliente recusado (telefone/nome): o link sai sem eles; o cliente preenche no checkout.
    if (apiRes.status === 422 && apiBody?.errors?.customer) {
      console.warn("infinitypay /links: customer recusado, tentando sem", JSON.stringify(apiBody.errors.customer));
      delete payload.customer;
      ({ res: apiRes, body: apiBody } = await callLinks());
    }
    if (!apiRes.ok) {
      console.error("infinitypay /links error:", apiRes.status, apiBody);
      await logPaymentEvent(supabase, quoteId, "checkout_failed", "create_link", {
        status: apiRes.status,
        details: apiBody,
      });
      return jsonResponse(
        { error: "Falha ao gerar link InfinityPay", status: apiRes.status, details: apiBody },
        502,
      );
    }

    // Resposta pode vir como { url, slug } ou aninhada; tentamos ambos.
    const checkoutUrl: string =
      apiBody?.url ||
      apiBody?.checkout_url ||
      apiBody?.data?.url ||
      (apiBody?.slug ? `https://checkout.infinitepay.io/${cleanHandle}/${apiBody.slug}` : "");
    const invoiceSlug: string | null =
      apiBody?.slug || apiBody?.invoice_slug || apiBody?.data?.slug || null;

    if (!checkoutUrl) {
      return jsonResponse(
        { error: "Resposta InfinityPay sem URL", details: apiBody },
        502,
      );
    }

    // Checkout anterior do mesmo tipo (total ou sinal) deixa de valer: o novo tem o valor atual.
    await supabase
      .from("payment_transactions")
      .update({ status: "replaced" })
      .eq("quote_id", quoteId)
      .eq("provider", "infinitypay")
      .eq("status", "pending")
      .eq("order_nsu", linkNsu);

    await supabase.from("payment_transactions").insert({
      user_id: quote.user_id,
      quote_id: quoteId,
      provider: "infinitypay",
      external_id: linkNsu,
      order_nsu: linkNsu,
      invoice_slug: invoiceSlug,
      amount,
      status: "pending",
      payment_link: checkoutUrl,
      checkout_url: checkoutUrl,
      metadata: { handle: cleanHandle, mode: "api_links", response: apiBody, kind, received },
    });

    // Os links de sinal e de restante não mexem no valor esperado do pagamento total.
    if (kind === "total") {
      await supabase
        .from("quotes")
        .update({
          payment_status: "pending",
          payment_method: "infinitypay",
          payment_invoice_slug: invoiceSlug,
          payment_amount: amount,
        } as any)
        .eq("id", quoteId);
    }

    await logPaymentEvent(supabase, quoteId, "checkout_created", "create_link", {
      amount,
      kind,
      orderNsu: linkNsu,
      invoiceSlug,
      url: checkoutUrl,
    });

    // Link curto nosso (/pagar/<código>) que leva ao checkout acima: cabe bem numa mensagem de WhatsApp.
    const { data: payCode } = await supabase.rpc("ensure_pay_code", { p_quote: quoteId });
    const shortUrl = payCode ? `${appBase(redirectUrl)}/pagar/${payCode}` : null;

    return jsonResponse({
      // "url" é o link que vai para o cliente (WhatsApp, lembretes): o curto quando houver.
      url: shortUrl ?? checkoutUrl,
      checkout_url: checkoutUrl,
      short_url: shortUrl,
      order_nsu: orderNsu,
      invoice_slug: invoiceSlug,
      amount,
      kind,
      received,
    });

  } catch (e) {
    const msg = (e as Error).message;
    console.error("create-link error:", msg);
    return jsonResponse({ error: msg }, 500);
  }
});
