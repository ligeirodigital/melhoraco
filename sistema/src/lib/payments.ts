import { supabase, FN_PREFIX } from "@/integrations/supabase/client";
import { appUrl } from "@/lib/appUrl";

// Checkout é só InfinitePay. O Pix estático manual (Nubank/Mercado Pago) foi aposentado em 22/12/2026.
export type PaymentProvider = "infinitypay";
export type PaymentStatus = "pending" | "paid" | "expired" | "refunded";

export interface CreatePaymentParams {
  quoteId: string;
  userId: string;
  amount: number;
  provider: PaymentProvider;
  clientName: string;
}

export async function createPaymentLink(params: CreatePaymentParams) {
  const { quoteId, userId, amount, provider, clientName } = params;

  if (provider !== "infinitypay") throw new Error("Pagamento só pela InfinitePay");
  // ============ INFINITYPAY (API oficial - link de checkout) ============
  {
    // O handle vale para a empresa: a função usa o handle salvo nas configurações do dono do orçamento.
    // O cache local é só um atalho; não bloqueamos aqui porque outro navegador pode não tê-lo.
    const handle = localStorage.getItem(`infinitypay_handle_${userId}`) || undefined;
    const sandbox = localStorage.getItem(`infinitypay_sandbox_${userId}`) === "1";

    const { data, error } = await supabase.functions.invoke(`${FN_PREFIX}infinitypay-create-link`, {
      body: {
        handle: handle || undefined,
        quoteId,
        redirectUrl: `${appUrl()}/pedido/${quoteId}/sucesso`,
        sandbox,
      },
    });

    if (error) {
      // A função responde com { error } em JSON; mostramos essa mensagem em vez da genérica do cliente.
      let message = "Não foi possível gerar o link da InfinityPay";
      try {
        const body = await (error as any).context?.json?.();
        if (body?.error) message = String(body.error);
      } catch {
        /* sem corpo JSON: mantém a mensagem genérica */
      }
      throw new Error(message);
    }
    if (!data?.url) throw new Error("Link não retornado pela InfinityPay");

    return {
      provider: "infinitypay",
      quote_id: quoteId,
      // Com pagamento parcial, a função cobra só o restante: o valor certo é o que ela devolve.
      amount: data.amount != null ? Number(data.amount) : amount,
      kind: (data.kind ?? "total") as "total" | "sinal" | "saldo",
      received: data.received != null ? Number(data.received) : 0,
      status: "pending",
      payment_link: data.url,
      checkout_url: data.checkout_url,
      short_url: data.short_url ?? null,
      order_nsu: data.order_nsu,
      invoice_slug: data.invoice_slug,
      qr_code: data.qr_code,
      qr_code_base64: data.qr_code_base64,
      external_id: data.order_nsu || quoteId,
      sandbox,
    };
  }
}

export async function checkPaymentStatus(transactionId: string) {
  // Em uma integração real, isso consultaria a API do provedor ou esperaria o Webhook.
  // Aqui vamos apenas simular uma verificação.
  
  const { data: tx, error } = await supabase
    .from("payment_transactions")
    .select("*, quotes(id)")
    .eq("id", transactionId)
    .single();

  if (error) throw error;
  
  return tx;
}

export async function simulatePaymentSuccess(transactionId: string) {
  const { data: tx, error } = await supabase
    .from("payment_transactions")
    .update({ status: "paid" })
    .eq("id", transactionId)
    .select()
    .single();

  if (error) throw error;

  // Se pago, atualizar orçamento e disparar automações (como baixa de estoque se não foi feita)
  await supabase
    .from("quotes")
    .update({ payment_status: "paid" } as any)
    .eq("id", tx.quote_id);

  return tx;
}
