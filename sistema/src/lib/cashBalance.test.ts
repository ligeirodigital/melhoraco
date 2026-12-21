import { describe, expect, it } from "vitest";
import { buildCardFeeLines, cardFeesCashOut, computeCashBalance, directExpensesCashOut } from "./cashBalance";

describe("saldo de caixa acumulado", () => {
  it("mantém o saldo inicial e desconta despesas diretas", () => {
    const { balance, directCashOut } = computeCashBalance({
      manualBalance: 8000,
      totalIncome: 21048.3,
      totalExpenses: 22450.7,
      directExpenses: [
        { amount: 41.55, expense_date: "2026-12-16", category: "Marketing" },
        { amount: 20, expense_date: "2026-12-18", category: "Logistica" },
      ],
      cashFlowTransactions: [],
    });
    expect(directCashOut).toBeCloseTo(61.55, 2);
    expect(balance).toBeCloseTo(8000 + 21048.3 - 22450.7 - 61.55, 2);
  });

  it("sem despesas diretas, o saldo é o de antes da correção", () => {
    const { balance, directCashOut } = computeCashBalance({
      manualBalance: 8000,
      totalIncome: 1000,
      totalExpenses: 400,
      directExpenses: [],
      cashFlowTransactions: [],
    });
    expect(directCashOut).toBe(0);
    expect(balance).toBe(8600);
  });

  it("não desconta duas vezes despesa direta que já está no fluxo de caixa", () => {
    // Caso real: Meta Ads diário lançado em direct_expenses e no fluxo.
    const directCashOut = directExpensesCashOut(
      [
        { amount: 40.7, expense_date: "2026-11-01", category: "Marketing" },
        { amount: 31.12, expense_date: "2026-11-14", category: "Marketing" },
      ],
      [
        {
          amount: 40.7,
          transaction_date: "2026-11-01T03:00:00.000Z",
          category: "Marketing",
          type: "expense",
          status: "pago",
        },
      ],
    );
    expect(directCashOut).toBeCloseTo(31.12, 2);
  });

  it("pareamento é um-para-um: um lançamento do fluxo cobre uma despesa direta", () => {
    const directCashOut = directExpensesCashOut(
      [
        { amount: 19.1, expense_date: "2026-12-12", category: "Logistica" },
        { amount: 19.1, expense_date: "2026-12-12", category: "Logistica" },
      ],
      [
        {
          amount: 19.1,
          transaction_date: "2026-12-12T03:00:00.000Z",
          category: "Logistica",
          type: "expense",
          status: "pago",
        },
      ],
    );
    expect(directCashOut).toBeCloseTo(19.1, 2);
  });

  it("lançamento pendente ou de entrada no fluxo não cobre a despesa direta", () => {
    const directCashOut = directExpensesCashOut(
      [{ amount: 50, expense_date: "2026-12-10", category: "Marketing" }],
      [
        {
          amount: 50,
          transaction_date: "2026-12-10T03:00:00.000Z",
          category: "Marketing",
          type: "expense",
          status: "pendente",
        },
        {
          amount: 50,
          transaction_date: "2026-12-10T03:00:00.000Z",
          category: "Marketing",
          type: "income",
          status: "pago",
        },
      ],
    );
    expect(directCashOut).toBeCloseTo(50, 2);
  });

  it("categoria com acento/caixa diferente ainda pareia", () => {
    const directCashOut = directExpensesCashOut(
      [{ amount: 28.21, expense_date: "2026-12-14", category: "Logística" }],
      [
        {
          amount: 28.21,
          transaction_date: "2026-12-14T03:00:00.000Z",
          category: "logistica",
          type: "expense",
          status: "pago",
        },
      ],
    );
    expect(directCashOut).toBe(0);
  });

  it("maquininha: venda de R$ 236 com taxa de R$ 10 sobe o saldo R$ 226", () => {
    const { balance, feeCashOut } = computeCashBalance({
      manualBalance: 0,
      totalIncome: 236, // pedido quita e entra pelo bruto
      totalExpenses: 0,
      directExpenses: [],
      cashFlowTransactions: [],
      cardFeePayments: [{ fee_amount: 10, paid_at: "2026-12-20T15:00:00.000Z" }],
    });
    expect(feeCashOut).toBeCloseTo(10, 2);
    expect(balance).toBeCloseTo(226, 2);
  });

  it("maquininha parcelada: a taxa total registrada sai uma vez só", () => {
    const feeCashOut = cardFeesCashOut(
      [{ fee_amount: 14.37, paid_at: "2026-12-20T15:00:00.000Z" }],
      [],
      [],
    );
    expect(feeCashOut).toBeCloseTo(14.37, 2);
  });

  it("sem taxa registrada, o saldo é o de antes", () => {
    const { balance, feeCashOut } = computeCashBalance({
      manualBalance: 8000,
      totalIncome: 236,
      totalExpenses: 0,
      directExpenses: [],
      cashFlowTransactions: [],
      cardFeePayments: [{ fee_amount: null, paid_at: "2026-12-20T15:00:00.000Z" }],
    });
    expect(feeCashOut).toBe(0);
    expect(balance).toBe(8236);
  });

  it("taxa já lançada manualmente como Taxa de cartão não desconta duas vezes", () => {
    const feeCashOut = cardFeesCashOut(
      [{ fee_amount: 10, paid_at: "2026-12-20T15:00:00.000Z" }],
      [
        {
          amount: 10,
          transaction_date: "2026-12-20T03:00:00.000Z",
          category: "Taxa de cartão",
          type: "expense",
          status: "pago",
        },
      ],
      [],
    );
    expect(feeCashOut).toBe(0);
  });

  it("pareamento da taxa é um-para-um e pendente não cobre", () => {
    const feeCashOut = cardFeesCashOut(
      [
        { fee_amount: 10, paid_at: "2026-12-20T15:00:00.000Z" },
        { fee_amount: 10, paid_at: "2026-12-20T16:00:00.000Z" },
      ],
      [
        {
          amount: 10,
          transaction_date: "2026-12-20T03:00:00.000Z",
          category: "Taxa de cartão",
          type: "expense",
          status: "pendente",
        },
      ],
      [{ amount: 10, expense_date: "2026-12-20", category: "Taxa de cartão" }],
    );
    // Uma taxa coberta pela despesa direta; a outra sai pelo fee_amount.
    expect(feeCashOut).toBeCloseTo(10, 2);
  });

  it("fluxo: Heloísa mostra entrada de R$ 227 e saída da taxa de R$ 9,54, saldo inalterado", () => {
    // Caso real 20/12/2026: pedido R$ 227 pago (R$ 177 maquininha 2x +
    // R$ 50 Pix), taxa real R$ 9,54 registrada no pagamento.
    const payments = [
      {
        id: "pay-heloisa-cartao",
        quote_id: "db3c3f3f-0000-0000-0000-000000000000",
        fee_amount: 9.54,
        installments: 2,
        paid_at: "2026-12-20T14:42:00.000Z",
      },
      {
        id: "pay-heloisa-pix",
        quote_id: "db3c3f3f-0000-0000-0000-000000000000",
        fee_amount: null,
        installments: null,
        paid_at: "2026-12-20T14:42:00.000Z",
      },
    ];
    const lines = buildCardFeeLines(payments, [], [], {
      "db3c3f3f-0000-0000-0000-000000000000": "Heloísa Costa",
    });
    expect(lines).toHaveLength(1);
    expect(lines[0].amount).toBeCloseTo(9.54, 2);
    expect(lines[0].category).toBe("Taxa de cartão");
    expect(lines[0].transaction_date).toBe("2026-12-20T14:42:00.000Z");
    expect(lines[0].description).toBe(
      "Taxa da maquininha Orçamento #db3c3f3f - Heloísa Costa (2x)",
    );

    // Entrada sintética do pedido pago (bruto) menos a linha da taxa
    // bate com o saldo líquido que a fórmula já calculava.
    const { balance, feeCashOut } = computeCashBalance({
      manualBalance: 0,
      totalIncome: 227,
      totalExpenses: 0,
      directExpenses: [],
      cashFlowTransactions: [],
      cardFeePayments: payments,
    });
    expect(feeCashOut).toBeCloseTo(9.54, 2);
    expect(balance).toBeCloseTo(227 - lines[0].amount, 2);
    expect(balance).toBeCloseTo(217.46, 2);
  });

  it("fluxo: pagamento sem taxa não gera linha", () => {
    const lines = buildCardFeeLines(
      [
        { id: "p1", quote_id: "q1", fee_amount: null, paid_at: "2026-12-20T14:00:00.000Z" },
        { id: "p2", quote_id: "q2", fee_amount: 0, paid_at: "2026-12-20T14:00:00.000Z" },
      ],
      [],
      [],
    );
    expect(lines).toHaveLength(0);
  });

  it("fluxo: taxa já lançada manualmente não gera segunda saída", () => {
    const payments = [
      {
        id: "pay-1",
        quote_id: "q1",
        fee_amount: 9.54,
        installments: 2,
        paid_at: "2026-12-20T14:42:00.000Z",
      },
    ];
    // Despesa manual paga no fluxo cobre a taxa: nenhuma linha sintética.
    expect(
      buildCardFeeLines(payments, [
        {
          amount: 9.54,
          transaction_date: "2026-12-20T03:00:00.000Z",
          category: "Taxa de cartão",
          type: "expense",
          status: "pago",
        },
      ]),
    ).toHaveLength(0);
    // Idem para despesa direta "Taxa de cartão".
    expect(
      buildCardFeeLines(payments, [], [
        { amount: 9.54, expense_date: "2026-12-20", category: "Taxa de cartão" },
      ]),
    ).toHaveLength(0);
  });
});

import { adSpendMarketingTotal, parseLocalDate, withoutCashFlowDuplicates } from "./cashBalance";

describe("correções dos cards de lucro (21/12/2026)", () => {
  it("expense_date do dia 1º fica no próprio mês (data local)", () => {
    const d = parseLocalDate("2026-12-01");
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(11);
    expect(d.getDate()).toBe(1);
  });

  it("DRE não conta despesa direta que já está no fluxo (Uber 12/12)", () => {
    const kept = withoutCashFlowDuplicates(
      [
        { amount: 19.1, expense_date: "2026-12-12", category: "Logistica" },
        { amount: 28.21, expense_date: "2026-12-14", category: "Logistica" },
      ],
      [
        {
          amount: 19.1,
          transaction_date: "2026-12-12T15:00:00.000Z",
          category: "Logistica",
          type: "expense",
          status: "pago",
        },
      ],
    );
    expect(kept).toHaveLength(1);
    expect(kept[0].amount).toBe(28.21);
  });

  it("marketing do diário entra com imposto da Meta, igual ao ad_spend", () => {
    const total = adSpendMarketingTotal(
      [
        { day: "2026-12-01", channel: "meta", spend: 37.96 },
        { day: "2026-12-17", channel: "meta", spend: 3.53 },
        { day: "2026-11-30", channel: "meta", spend: 99 },
      ],
      { meta_tax_pct: 12.15, google_tax_pct: 0 },
      new Date(2026, 11, 1),
      new Date(2026, 11, 31, 23, 59),
    );
    expect(total).toBeCloseTo((37.96 + 3.53) * 1.1215, 2);
  });

  it("sem diário no período, marketing retorna null (fonte anterior)", () => {
    expect(
      adSpendMarketingTotal([], { meta_tax_pct: 12.15 }, new Date(2026, 10, 1), new Date(2026, 10, 30)),
    ).toBeNull();
  });
});
