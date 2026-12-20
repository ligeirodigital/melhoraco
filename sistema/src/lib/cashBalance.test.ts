import { describe, expect, it } from "vitest";
import { cardFeesCashOut, computeCashBalance, directExpensesCashOut } from "./cashBalance";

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
});
