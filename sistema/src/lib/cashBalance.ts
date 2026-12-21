/**
 * Saldo de caixa acumulado do dashboard.
 *
 * Fórmula: saldo inicial/manual + entradas pagas − saídas pagas do fluxo
 * de caixa − despesas diretas (direct_expenses) que ainda não saíram
 * − taxas reais de maquininha registradas nos pagamentos (fee_amount).
 *
 * As despesas diretas (marketing diário, logística/motoboy) alimentam a DRE
 * e o lucro real, mas historicamente nunca reduziam o caixa — o saldo ficava
 * maior que o dinheiro real. Elas não têm status: todo lançamento é uma
 * despesa já realizada.
 *
 * Trava contra desconto duplo: parte das despesas diretas também foi lançada
 * no fluxo de caixa (ex.: Meta Ads diário de 01–13/11/2026 nos dois lugares,
 * Uber de 12/12/2026). Uma despesa direta que já tem par pago no fluxo de
 * caixa — mesmo valor, mesma data e mesma categoria — já saiu do caixa pelo
 * fluxo e não desconta de novo. O pareamento é um-para-um: um lançamento do
 * fluxo cobre no máximo uma despesa direta.
 */

export interface DirectExpenseLike {
  amount: number;
  expense_date: string;
  category: string;
}

export interface CashFlowExpenseLike {
  amount: number;
  transaction_date: string;
  category: string;
  type?: string;
  status?: string;
}

const normalizeCategory = (category: string) =>
  (category || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();

const dayOf = (date: string) => (date || "").slice(0, 10);

const cents = (amount: number) => Math.round((Number(amount) || 0) * 100);

const matchKey = (amount: number, date: string, category: string) =>
  `${cents(amount)}|${dayOf(date)}|${normalizeCategory(category)}`;

/**
 * Quanto das despesas diretas ainda precisa sair do caixa, já descontadas
 * as que têm par pago no fluxo de caixa (duplicidade).
 */
export function directExpensesCashOut(
  directExpenses: DirectExpenseLike[],
  cashFlowTransactions: CashFlowExpenseLike[],
): number {
  const paidCashFlowByKey = new Map<string, number>();
  for (const t of cashFlowTransactions || []) {
    if (t.type !== "expense" || t.status !== "pago") continue;
    const key = matchKey(t.amount, t.transaction_date, t.category);
    paidCashFlowByKey.set(key, (paidCashFlowByKey.get(key) || 0) + 1);
  }

  let totalCents = 0;
  for (const expense of directExpenses || []) {
    const key = matchKey(expense.amount, expense.expense_date, expense.category);
    const available = paidCashFlowByKey.get(key) || 0;
    if (available > 0) {
      // Já saiu pelo fluxo de caixa: consome o par e não desconta de novo.
      paidCashFlowByKey.set(key, available - 1);
      continue;
    }
    totalCents += cents(expense.amount);
  }
  return totalCents / 100;
}


export interface CardFeePaymentLike {
  id?: string;
  quote_id?: string;
  /** Taxa real da maquininha registrada no pagamento (quote_payments.fee_amount). */
  fee_amount?: number | string | null;
  /** Parcelas da venda na maquininha, quando informado. */
  installments?: number | null;
  paid_at: string;
}

const isCardFeeCategory = (category: string) =>
  normalizeCategory(category).startsWith("taxa de cartao");

/**
 * Quanto das taxas reais de maquininha ainda precisa sair do caixa.
 *
 * A venda na maquininha entra no caixa pelo valor bruto (o pedido quita pelo
 * bruto); a taxa registrada no pagamento sai aqui, sem lançamento separado.
 * Trava contra desconto duplo: se a mesma taxa já foi lançada manualmente
 * como despesa paga "Taxa de cartão" no fluxo de caixa (ou em despesas
 * diretas, que também saem do caixa) — mesmo valor e mesma data — ela já
 * saiu e não desconta de novo. Pareamento um-para-um.
 */
/**
 * Pagamentos cuja taxa real ainda não saiu por lançamento manual
 * "Taxa de cartão" (fluxo de caixa pago ou despesa direta).
 * Pareamento um-para-um por valor + data, como em cardFeesCashOut.
 */
export function uncoveredCardFeePayments(
  payments: CardFeePaymentLike[],
  cashFlowTransactions: CashFlowExpenseLike[],
  directExpenses: DirectExpenseLike[] = [],
): CardFeePaymentLike[] {
  const manualByKey = new Map<string, number>();
  const addManual = (amount: number, date: string) => {
    const key = `${cents(amount)}|${dayOf(date)}`;
    manualByKey.set(key, (manualByKey.get(key) || 0) + 1);
  };
  for (const t of cashFlowTransactions || []) {
    if (t.type === "expense" && t.status === "pago" && isCardFeeCategory(t.category)) {
      addManual(t.amount, t.transaction_date);
    }
  }
  for (const e of directExpenses || []) {
    if (isCardFeeCategory(e.category)) addManual(e.amount, e.expense_date);
  }

  const uncovered: CardFeePaymentLike[] = [];
  for (const payment of payments || []) {
    const fee = Number(payment.fee_amount) || 0;
    if (fee <= 0) continue;
    const key = `${cents(fee)}|${dayOf(payment.paid_at)}`;
    const available = manualByKey.get(key) || 0;
    if (available > 0) {
      manualByKey.set(key, available - 1);
      continue;
    }
    uncovered.push(payment);
  }
  return uncovered;
}

export function cardFeesCashOut(
  payments: CardFeePaymentLike[],
  cashFlowTransactions: CashFlowExpenseLike[],
  directExpenses: DirectExpenseLike[] = [],
): number {
  const totalCents = uncoveredCardFeePayments(
    payments,
    cashFlowTransactions,
    directExpenses,
  ).reduce((acc, payment) => acc + cents(Number(payment.fee_amount) || 0), 0);
  return totalCents / 100;
}

export interface CardFeeLine {
  /** Id sintético da linha no fluxo (não é lançamento gravado). */
  id: string;
  quote_id?: string;
  amount: number;
  transaction_date: string;
  description: string;
  category: "Taxa de cartão";
}

/**
 * Linhas sintéticas de saída para exibir no fluxo de caixa cada taxa real
 * de maquininha que a fórmula do saldo já desconta (fee_amount).
 *
 * É só exibição do desconto que já existe: quem soma as linhas do fluxo
 * não pode descontar feeCashOut de novo. Taxa já lançada manualmente como
 * "Taxa de cartão" não gera linha — a saída manual já está na lista.
 */
export function buildCardFeeLines(
  payments: CardFeePaymentLike[],
  cashFlowTransactions: CashFlowExpenseLike[],
  directExpenses: DirectExpenseLike[] = [],
  clientNameByQuoteId: Record<string, string | undefined> = {},
): CardFeeLine[] {
  return uncoveredCardFeePayments(
    payments,
    cashFlowTransactions,
    directExpenses,
  ).map((payment) => {
    const quoteId = payment.quote_id || "";
    const clientName = quoteId ? clientNameByQuoteId[quoteId] : undefined;
    const installments = Number(payment.installments) || 0;
    const description =
      `Taxa da maquininha Orçamento #${quoteId.slice(0, 8)}` +
      (clientName ? ` - ${clientName}` : "") +
      (installments > 1 ? ` (${installments}x)` : "");
    return {
      id: `card-fee-${payment.id || quoteId}`,
      quote_id: payment.quote_id,
      amount: cents(Number(payment.fee_amount) || 0) / 100,
      transaction_date: payment.paid_at,
      description,
      category: "Taxa de cartão",
    };
  });
}

export interface CashBalanceInput {
  /** Saldo inicial/manual (business_settings.manual_balance). */
  manualBalance: number;
  /** Entradas pagas (pedidos, fluxo de caixa, aportes de investidor). */
  totalIncome: number;
  /** Saídas pagas do fluxo de caixa e retiradas de investidor. */
  totalExpenses: number;
  directExpenses: DirectExpenseLike[];
  cashFlowTransactions: CashFlowExpenseLike[];
  /** Pagamentos com taxa real de maquininha (quote_payments). */
  cardFeePayments?: CardFeePaymentLike[];
}

export function computeCashBalance(input: CashBalanceInput): {
  balance: number;
  directCashOut: number;
  feeCashOut: number;
} {
  const directCashOut = directExpensesCashOut(
    input.directExpenses,
    input.cashFlowTransactions,
  );
  const feeCashOut = cardFeesCashOut(
    input.cardFeePayments || [],
    input.cashFlowTransactions,
    input.directExpenses,
  );
  const balance =
    (Number(input.manualBalance) || 0) +
    (Number(input.totalIncome) || 0) -
    (Number(input.totalExpenses) || 0) -
    directCashOut -
    feeCashOut;
  return { balance, directCashOut, feeCashOut };
}
