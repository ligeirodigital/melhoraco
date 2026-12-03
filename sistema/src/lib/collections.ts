// Cobranças: parcelas no boleto (contas a receber) agrupadas por cliente, com a mensagem de cobrança.
import { roundMoney } from "@/lib/quoteCalculations";

export interface Installment {
  id: string;
  quote_id: string | null;
  amount: number;
  status: string | null;
  due_date: string | null;
  transaction_date: string;
  paid_at: string | null;
  installment_number: number | null;
  total_installments: number | null;
}

export interface CollectionClient {
  name: string | null;
  phone: string | null;
}

export type InstallmentState = "paga" | "vencida" | "vence_hoje" | "a_vencer";

const DAY = 86_400_000;

/** Data local (meia-noite) de um timestamp ou de "aaaa-mm-dd". */
function dayOf(iso: string): number {
  const d = new Date(iso);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function dueOf(i: Installment): string {
  return i.due_date ?? i.transaction_date;
}

/** Dias de atraso (positivo) ou que faltam para vencer (negativo). */
export function daysLate(i: Installment, now = new Date()): number {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((today - dayOf(dueOf(i))) / DAY);
}

export function stateOf(i: Installment, now = new Date()): InstallmentState {
  if (i.status === "pago") return "paga";
  const d = daysLate(i, now);
  if (d > 0) return "vencida";
  if (d === 0) return "vence_hoje";
  return "a_vencer";
}

export type CollectionFilter = "atrasadas" | "proximas" | "abertas" | "pagas";

/** Parcela entra no filtro? "Próximas" = vence hoje ou nos próximos 15 dias. */
export function matchesFilter(i: Installment, filter: CollectionFilter, now = new Date()): boolean {
  const s = stateOf(i, now);
  if (filter === "pagas") return s === "paga";
  if (filter === "abertas") return s !== "paga";
  if (filter === "atrasadas") return s === "vencida";
  return (s === "vence_hoje" || s === "a_vencer") && daysLate(i, now) >= -15;
}

export interface CollectionGroup {
  quoteId: string;
  client: CollectionClient | null;
  installments: Installment[];
  /** Soma das parcelas vencidas em aberto. */
  overdue: number;
  /** Soma de todas as parcelas em aberto. */
  open: number;
  /** Maior atraso entre as parcelas em aberto (0 se nenhuma vencida). */
  maxLate: number;
}

/** Agrupa por pedido, com os mais atrasados primeiro. */
export function groupByQuote(
  rows: Array<Installment & { client?: CollectionClient | null }>,
  now = new Date(),
): CollectionGroup[] {
  const map = new Map<string, CollectionGroup>();
  for (const r of rows) {
    if (!r.quote_id) continue;
    const g = map.get(r.quote_id) ?? { quoteId: r.quote_id, client: r.client ?? null, installments: [], overdue: 0, open: 0, maxLate: 0 };
    g.installments.push(r);
    if (stateOf(r, now) !== "paga") {
      g.open = roundMoney(g.open + Number(r.amount || 0));
      const late = daysLate(r, now);
      if (late > 0) {
        g.overdue = roundMoney(g.overdue + Number(r.amount || 0));
        g.maxLate = Math.max(g.maxLate, late);
      }
    }
    map.set(r.quote_id, g);
  }
  const groups = [...map.values()];
  groups.forEach((g) => g.installments.sort((a, b) => (a.installment_number ?? 0) - (b.installment_number ?? 0)));
  return groups.sort((a, b) => b.maxLate - a.maxLate || b.overdue - a.overdue || b.open - a.open);
}

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const ddmm = (iso: string) => new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });

/**
 * Mensagem de cobrança das parcelas vencidas (ou, se não houver, das que vencem em breve).
 * Pede o comprovante caso o cliente já tenha pago.
 */
export function chargeMessage(group: CollectionGroup, now = new Date()): string {
  const first = group.client?.name?.trim().split(/\s+/)[0];
  const open = group.installments.filter((i) => stateOf(i, now) !== "paga");
  const overdue = open.filter((i) => stateOf(i, now) === "vencida");
  const list = overdue.length ? overdue : open;
  const lines = list.map((i) => {
    const late = daysLate(i, now);
    const when = late > 0 ? `venceu em ${ddmm(dueOf(i))}` : late === 0 ? "vence hoje" : `vence em ${ddmm(dueOf(i))}`;
    return `• Parcela ${i.installment_number}/${i.total_installments}: ${brl(Number(i.amount))} (${when})`;
  });
  const total = roundMoney(list.reduce((acc, i) => acc + Number(i.amount || 0), 0));
  const intro = overdue.length
    ? `passando para lembrar ${list.length > 1 ? "das parcelas do seu pedido que estão em aberto" : "da parcela do seu pedido que está em aberto"}:`
    : `passando para lembrar ${list.length > 1 ? "das próximas parcelas do seu pedido" : "da próxima parcela do seu pedido"}:`;
  return [
    `Oi${first ? ` ${first}` : ""}! Tudo bem? Aqui é a Melhoraço 👋`,
    "",
    `Estou ${intro}`,
    ...lines,
    "",
    `Total: ${brl(total)}`,
    "",
    "Se já pagou, me manda o comprovante por aqui que eu dou baixa. Obrigado!",
  ].join("\n");
}
