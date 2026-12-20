import { describe, expect, it } from "vitest";
import { computeCashBalance, directExpensesCashOut } from "./cashBalance";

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
});
