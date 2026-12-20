import { supabase } from "@/integrations/supabase/client";
import { computeQuoteTotals, roundMoney } from "@/lib/quoteCalculations";

/** Pagamento registrado em um pedido (uma linha por valor recebido). */
export type PaymentKind = "sinal" | "parcial" | "saldo";

export interface QuotePayment {
  id: string;
  quote_id: string;
  kind: PaymentKind;
  amount: number;
  paid_at: string;
  method: string | null;
  note: string | null;
  created_at: string;
}

/** Como o cliente vai pagar o restante (escolhido ao registrar um pagamento parcial). */
export const REMAINING_METHOD_LABEL: Record<string, string> = {
  link: "link (cartão ou Pix)",
  pix: "Pix",
  entrega: "na entrega",
  retirada: "na retirada",
  maquininha: "maquininha",
};

export const PAYMENT_KIND_LABEL: Record<PaymentKind, string> = {
  sinal: "Sinal",
  parcial: "Pagamento parcial",
  saldo: "Saldo",
};

/** Tabela ainda não está no tipo gerado do Supabase: acesso tipado manualmente. */
const table = () => (supabase as any).from("quote_payments");

export function quotePaymentsKey(quoteId: string) {
  return ["quote-payments", quoteId] as const;
}

export async function fetchQuotePayments(quoteId: string): Promise<QuotePayment[]> {
  const { data, error } = await table().select("*").eq("quote_id", quoteId).order("paid_at", { ascending: true });
  if (error) throw new Error(error.message);
  return ((data as QuotePayment[] | null) || []).map((p) => ({ ...p, amount: Number(p.amount) }));
}

/** Todos os pagamentos registrados (para o fluxo de caixa). */
export async function fetchAllQuotePayments(): Promise<QuotePayment[]> {
  const { data, error } = await table().select("*").order("paid_at", { ascending: true });
  if (error) throw new Error(error.message);
  return ((data as QuotePayment[] | null) || []).map((p) => ({ ...p, amount: Number(p.amount) }));
}

export const ALL_QUOTE_PAYMENTS_KEY = ["quote-payments-all"] as const;

/**
 * Pedido ainda não quitado, sem data de sinal/restante, mas com pagamentos lançados
 * em "Pagamentos": cada pagamento vira uma entrada no fluxo de caixa.
 * Pedido pago (ou com as datas de sinal/restante) continua seguindo a regra antiga.
 */
export function usesLedgerForCashFlow(
  quote: { payment_status?: string | null; down_payment_paid_at?: string | null; final_payment_paid_at?: string | null },
  payments: QuotePayment[] | undefined,
): boolean {
  if (!payments || payments.length === 0) return false;
  if (quote.payment_status === "paid") return false;
  return !quote.down_payment_paid_at && !quote.final_payment_paid_at;
}

export async function createQuotePayment(input: {
  quoteId: string;
  kind: PaymentKind;
  amount: number;
  paidAt: string;
  method?: string | null;
  note?: string | null;
}): Promise<void> {
  const { error } = await table().insert({
    quote_id: input.quoteId,
    kind: input.kind,
    amount: roundMoney(input.amount),
    paid_at: input.paidAt,
    method: input.method || null,
    note: input.note || null,
  });
  if (error) throw new Error(error.message);
}

/** Apaga os pagamentos de um pedido com a observação dada (ex.: "Parcela 3/4" lançada pela tela de Cobranças). */
export async function deleteQuotePaymentsByNote(quoteId: string, note: string): Promise<void> {
  const { error } = await table().delete().eq("quote_id", quoteId).eq("note", note);
  if (error) throw new Error(error.message);
}

export async function deleteQuotePayment(id: string): Promise<void> {
  const { error } = await table().delete().eq("id", id);
  if (error) throw new Error(error.message);
}

/**
 * Valor pago online (link da InfinityPay), que não vira lançamento em quote_payments.
 * Pedido marcado como pago conta o valor do pagamento (ou o total, se não houver).
 */
export type OnlinePayInfo = { payment_status?: string | null; payment_amount?: number | string | null; payment_date?: string | null };

export function onlinePaid(quote: OnlinePayInfo, total: number): number {
  if (quote.payment_status !== "paid") return 0;
  return roundMoney(Number(quote.payment_amount) || total);
}

/** Totais de um pedido a partir dos pagamentos registrados (e do pagamento online, se houver). */
export function summarizePayments(payments: QuotePayment[], total: number, online = 0) {
  const ledger = roundMoney(payments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0));
  // O pagamento online e os lançamentos manuais não se somam: o maior deles é o que entrou.
  const received = Math.max(ledger, roundMoney(online));
  const remaining = Math.max(0, roundMoney(total - received));
  return { received, remaining, paid: total > 0 && remaining <= 0 };
}

/** Recebido até (inclusive) um pagamento, na ordem cronológica. */
export function receivedUpTo(payments: QuotePayment[], payment: QuotePayment): number {
  const ordered = [...payments].sort((a, b) => a.paid_at.localeCompare(b.paid_at));
  let acc = 0;
  for (const p of ordered) {
    acc += Number(p.amount) || 0;
    if (p.id === payment.id) break;
  }
  return roundMoney(acc);
}

/**
 * Espelha os botões de "recebido" (sinal, saldo, quitação) nos lançamentos.
 * Marcar cria o lançamento do tipo, se ainda não existir; desmarcar remove os lançamentos do tipo.
 * O saldo considera o que já foi recebido em outros lançamentos (sinal e parciais).
 */
export async function syncLedgerKind(quoteId: string, kind: "sinal" | "saldo", paidAt: string | null): Promise<void> {
  if (!paidAt) {
    const { error } = await table().delete().eq("quote_id", quoteId).eq("kind", kind);
    if (error) throw new Error(error.message);
    return;
  }

  const existing = await fetchQuotePayments(quoteId);
  if (existing.some((p) => p.kind === kind)) return;

  const { data: quote, error: quoteError } = await (supabase as any)
    .from("quotes")
    .select("*, quote_items(*)")
    .eq("id", quoteId)
    .single();
  if (quoteError) throw new Error(quoteError.message);

  const totals = computeQuoteTotals({ ...quote, items: quote.quote_items } as any);
  const others = existing.filter((p) => p.kind !== "saldo").reduce((acc, p) => acc + Number(p.amount), 0);
  const amount = kind === "sinal" ? totals.downPayment : Math.max(0, roundMoney(totals.total - others));
  if (amount <= 0) return;

  await createQuotePayment({ quoteId, kind, amount, paidAt, method: null });
}

/**
 * Recebido documentado e a receber do pedido — espelho da regra do banco
 * (migration 20261220120000_remaining_balance_a_receber.sql), que mantém
 * quotes.remaining_balance atualizado por trigger a cada pagamento.
 *
 * Recebido documentado:
 * - havendo lançamentos em quote_payments: o maior entre a soma deles e o
 *   pagamento online (pedido pago) — os dois não se somam;
 * - sem lançamentos e pedido pago: payment_amount (ou o total);
 * - sem lançamentos, saldo marcado como recebido com sinal recebido (ou sem
 *   sinal): total; só sinal marcado: down_payment;
 * - sem sinal e com payment_date: total; senão 0.
 *
 * Vale para pedido aprovado, pago ou com pagamento lançado. Orçamento
 * pendente/recusado sem pagamento guarda o saldo planejado da tela, não o
 * a receber — por isso o backfill e os triggers respeitam esse escopo.
 */
export interface DocumentedPaymentState {
  status?: string | null;
  payment_status?: string | null;
  payment_amount?: number | string | null;
  payment_date?: string | null;
  down_payment?: number | string | null;
  down_payment_paid_at?: string | null;
  final_payment_paid_at?: string | null;
}

export function documentedReceived(
  quote: DocumentedPaymentState,
  payments: QuotePayment[],
  total: number,
): number {
  const ledger = roundMoney(payments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0));
  const down = Math.max(0, roundMoney(Number(quote.down_payment) || 0));
  let received: number;
  if (payments.length > 0) {
    received = Math.max(ledger, onlinePaid(quote, total));
  } else if (quote.payment_status === "paid") {
    received = onlinePaid(quote, total);
  } else if (quote.final_payment_paid_at && (down === 0 || quote.down_payment_paid_at)) {
    received = total;
  } else if (quote.down_payment_paid_at) {
    received = Math.min(total, down);
  } else if (down === 0 && quote.payment_date) {
    received = total;
  } else {
    received = 0;
  }
  return Math.max(0, roundMoney(received));
}

/** A receber: total - recebido documentado, nunca negativo nem acima do total. */
export function outstandingBalance(
  quote: DocumentedPaymentState,
  payments: QuotePayment[],
  total: number,
): number {
  const safeTotal = Math.max(0, roundMoney(total));
  return Math.min(safeTotal, Math.max(0, roundMoney(safeTotal - documentedReceived(quote, payments, safeTotal))));
}

/** O remaining_balance gravado é "a receber" só neste escopo; fora dele é saldo planejado. */
export function remainingBalanceIsOutstanding(
  quote: DocumentedPaymentState,
  payments: QuotePayment[],
): boolean {
  return quote.status === "aprovado" || quote.payment_status === "paid" || payments.length > 0;
}
