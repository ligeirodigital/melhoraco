import { describe, it, expect, vi } from "vitest";

// Só regras puras são testadas aqui: o cliente do Supabase não precisa existir.
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
import { capPaymentAtTotal, receivedUpTo, summarizePayments, usesLedgerForCashFlow, type QuotePayment } from "./quotePayments";
import { toInvestorSale } from "./investorSales";

const pay = (id: string, kind: QuotePayment["kind"], amount: number, paid_at: string): QuotePayment => ({
  id, quote_id: "q1", kind, amount, paid_at, method: null, note: null, created_at: paid_at,
});

const ledger = [
  pay("a", "sinal", 1500, "2026-10-14T15:00:00Z"),
  pay("b", "parcial", 500, "2026-10-20T15:00:00Z"),
  pay("c", "saldo", 991, "2026-11-02T15:00:00Z"),
];

describe("pagamentos do pedido", () => {
  it("soma o recebido e informa o que falta", () => {
    expect(summarizePayments(ledger, 2991)).toEqual({ received: 2991, remaining: 0, paid: true });
    expect(summarizePayments(ledger.slice(0, 2), 2991)).toEqual({ received: 2000, remaining: 991, paid: false });
  });

  it("recibo parcial mostra o recebido até a data daquele pagamento", () => {
    expect(receivedUpTo(ledger, ledger[0])).toBe(1500);
    expect(receivedUpTo(ledger, ledger[1])).toBe(2000);
    expect(receivedUpTo(ledger, ledger[2])).toBe(2991);
  });

  it("investidor vê o pedido parcial e o pedido quitado a partir dos pagamentos", () => {
    const base = {
      id: "q1", sale_date: "2026-10-14T15:00:00Z", client_name: "Bosque", delivery_fee: 0, installation_fee: 0,
      discount_type: "fixed", discount_amount: 0, down_payment: 1500, remaining_balance: 1491,
      payment_status: "pending", down_payment_paid_at: null, final_payment_paid_at: null, payment_date: null,
      items: [{ product_name: "Armário (1)", quantity: 1, unit_price: 2991, unit_discount: null, unit_discount_type: null }],
    };
    const parcial = toInvestorSale({ ...base, payments: [{ kind: "sinal", amount: 1500, paid_at: "2026-10-14T15:00:00Z" }] } as any);
    expect(parcial.payment).toBe("parcial");
    expect(parcial.received).toBe(1500);
    expect(parcial.toReceive).toBe(1491);

    const quitado = toInvestorSale({ ...base, payments: [
      { kind: "sinal", amount: 1500, paid_at: "2026-10-14T15:00:00Z" },
      { kind: "saldo", amount: 1491, paid_at: "2026-11-02T15:00:00Z" },
    ] } as any);
    expect(quitado.payment).toBe("pago");
    expect(quitado.toReceive).toBe(0);
  });
});

describe("pagamento online", () => {
  it("pedido pago pela InfinityPay conta como recebido, sem somar com lançamentos", async () => {
    const { onlinePaid, summarizePayments } = await import("./quotePayments");
    expect(onlinePaid({ payment_status: "paid", payment_amount: "360" }, 360)).toBe(360);
    expect(onlinePaid({ payment_status: "pending", payment_amount: "360" }, 360)).toBe(0);
    expect(summarizePayments([], 360, 360)).toEqual({ received: 360, remaining: 0, paid: true });
    expect(summarizePayments([], 360, 0)).toEqual({ received: 0, remaining: 360, paid: false });
  });
});

describe("fluxo de caixa a partir dos pagamentos", () => {
  const sinal = [pay("w", "sinal", 180, "2026-12-02T15:00:00Z")];

  it("sinal lançado em Pagamentos, sem data de sinal no pedido, entra no caixa", () => {
    expect(usesLedgerForCashFlow({ payment_status: "pending" }, sinal)).toBe(true);
  });

  it("pedido pago ou com datas de sinal/restante segue a regra antiga (sem duplicar)", () => {
    expect(usesLedgerForCashFlow({ payment_status: "paid" }, sinal)).toBe(false);
    expect(usesLedgerForCashFlow({ payment_status: "pending", down_payment_paid_at: "2026-12-02" }, sinal)).toBe(false);
    expect(usesLedgerForCashFlow({ payment_status: "pending", final_payment_paid_at: "2026-12-02" }, sinal)).toBe(false);
  });

  it("sem pagamentos lançados não muda nada", () => {
    expect(usesLedgerForCashFlow({ payment_status: "pending" }, [])).toBe(false);
    expect(usesLedgerForCashFlow({ payment_status: "pending" }, undefined)).toBe(false);
  });
});

describe("trava contra recebimento acima do total (item 5)", () => {
  it("pedido já pago integralmente: nova confirmação de R$ 256 não soma nada", () => {
    // Caso MEL-20261217-0C0737: total 256, recebido 256, cobrança pendente de 256.
    expect(capPaymentAtTotal({ total: 256, received: 256, amount: 256 }))
      .toEqual({ appliedAmount: 0, excessAmount: 256, blocked: true });
    const payments = [pay("x", "saldo", 256, "2026-12-17T20:37:00Z")];
    expect(summarizePayments(payments, 256, 256)).toEqual({ received: 256, remaining: 0, paid: true });
  });

  it("pagamento parcial legítimo continua funcionando", () => {
    expect(capPaymentAtTotal({ total: 500, received: 0, amount: 200 }))
      .toEqual({ appliedAmount: 200, excessAmount: 0, blocked: false });
    expect(capPaymentAtTotal({ total: 500, received: 200, amount: 300 }))
      .toEqual({ appliedAmount: 300, excessAmount: 0, blocked: false });
  });

  it("excesso parcial entra só até o que falta", () => {
    expect(capPaymentAtTotal({ total: 500, received: 400, amount: 256 }))
      .toEqual({ appliedAmount: 100, excessAmount: 156, blocked: false });
  });

  it("recebido exibido nunca passa do total, mesmo com lançamento antigo acima", () => {
    const payments = [pay("y", "saldo", 512, "2026-12-17T20:37:00Z")];
    expect(summarizePayments(payments, 256)).toEqual({ received: 256, remaining: 0, paid: true });
  });
});
