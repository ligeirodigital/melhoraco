import { describe, it, expect } from "vitest";
import { chargeMessage, daysLate, defaultSelection, groupByQuote, installmentsUrl, matchesFilter, stateOf, type Installment, type PublicInstallment } from "./collections";

const now = new Date(2026, 11, 3, 10, 0); // 03/12/2026, 10h

const parc = (n: number, due: string, status = "pendente", quote = "q1"): Installment => ({
  id: `${quote}-${n}`, quote_id: quote, amount: 250, status, due_date: due, transaction_date: due,
  paid_at: status === "pago" ? due : null, installment_number: n, total_installments: 4,
});

// Pedido do Ricardo: 1 e 2 pagas, 3 e 4 vencidas
const ricardo = [
  parc(1, "2026-09-21T15:00:00Z", "pago"),
  parc(2, "2026-10-11T15:00:00Z", "pago"),
  parc(3, "2026-10-31T15:00:00Z"),
  parc(4, "2026-11-20T15:00:00Z"),
];

describe("cobranças de boleto", () => {
  it("calcula atraso e situação de cada parcela", () => {
    expect(daysLate(ricardo[3], now)).toBe(13);
    expect(stateOf(ricardo[0], now)).toBe("paga");
    expect(stateOf(ricardo[2], now)).toBe("vencida");
    expect(stateOf(parc(1, "2026-12-03T15:00:00Z"), now)).toBe("vence_hoje");
    expect(stateOf(parc(1, "2026-12-10T15:00:00Z"), now)).toBe("a_vencer");
  });

  it("filtra atrasadas, próximas 15 dias, abertas e pagas", () => {
    expect(ricardo.filter((i) => matchesFilter(i, "atrasadas", now)).map((i) => i.installment_number)).toEqual([3, 4]);
    expect(ricardo.filter((i) => matchesFilter(i, "pagas", now))).toHaveLength(2);
    expect(matchesFilter(parc(1, "2026-12-10T15:00:00Z"), "proximas", now)).toBe(true);
    expect(matchesFilter(parc(1, "2027-01-30T15:00:00Z"), "proximas", now)).toBe(false);
    expect(matchesFilter(parc(1, "2027-01-30T15:00:00Z"), "abertas", now)).toBe(true);
  });

  it("agrupa por pedido com totais, o mais atrasado primeiro", () => {
    const outro = [parc(1, "2026-11-30T15:00:00Z", "pendente", "q2")];
    const groups = groupByQuote([...outro, ...ricardo].map((i) => ({ ...i, client: { name: "Ricardo Lima", phone: null } })), now);
    expect(groups.map((g) => g.quoteId)).toEqual(["q1", "q2"]);
    expect(groups[0]).toMatchObject({ overdue: 500, open: 500, maxLate: 33 });
  });

  it("mensagem cita só as vencidas, o total e pede o comprovante", () => {
    const [g] = groupByQuote(ricardo.map((i) => ({ ...i, client: { name: "Ricardo Lima", phone: null } })), now);
    const msg = chargeMessage(g, now);
    expect(msg).toContain("Oi Ricardo!");
    expect(msg).toContain("Parcela 3/4");
    expect(msg).toContain("venceu em 31/10");
    expect(msg).toContain("Parcela 4/4");
    expect(msg).not.toContain("Parcela 1/4");
    expect(msg).toMatch(/Total: R\$\s?500,00/);
    expect(msg).toContain("comprovante");
  });

  it("sem vencidas, lembra da próxima parcela", () => {
    const [g] = groupByQuote([parc(1, "2026-12-10T15:00:00Z")].map((i) => ({ ...i, client: null })), now);
    const msg = chargeMessage(g, now);
    expect(msg).toContain("Oi! Tudo bem?");
    expect(msg).toContain("da próxima parcela");
    expect(msg).toContain("vence em 10/12");
  });
});

describe("checkout de parcelas", () => {
  const pub = (n: number, due: string, paid = false): PublicInstallment => ({
    id: `p${n}`, number: n, total: 4, amount: 250, due_date: due, paid, paid_at: null,
  });

  it("marca as vencidas (inclusive a que vence hoje)", () => {
    const items = [pub(1, "2026-09-21T15:00:00Z", true), pub(3, "2026-10-31T15:00:00Z"), pub(2, "2026-12-03T15:00:00Z"), pub(4, "2026-12-20T15:00:00Z")];
    expect(defaultSelection(items, now).sort()).toEqual(["p2", "p3"]);
  });

  it("sem vencidas, marca só a próxima", () => {
    const items = [pub(2, "2027-01-20T15:00:00Z"), pub(1, "2026-12-20T15:00:00Z")];
    expect(defaultSelection(items, now)).toEqual(["p1"]);
  });

  it("tudo pago, nada marcado", () => {
    expect(defaultSelection([pub(1, "2026-09-21T15:00:00Z", true)], now)).toEqual([]);
  });

  it("monta o link da página", () => {
    expect(installmentsUrl("https://melhoraco.vercel.app/sistema/", "abcd2345")).toBe("https://melhoraco.vercel.app/sistema/parcelas/abcd2345");
  });
});

describe("mensagem com link de pagamento", () => {
  it("inclui o link do checkout quando houver", () => {
    const [g] = groupByQuote(ricardo.map((i) => ({ ...i, client: { name: "Ricardo", phone: null } })), now);
    const msg = chargeMessage(g, now, "https://melhoraco.vercel.app/sistema/parcelas/abcd2345");
    expect(msg).toContain("Pix");
    expect(msg).toContain("https://melhoraco.vercel.app/sistema/parcelas/abcd2345");
    expect(chargeMessage(g, now)).not.toContain("/parcelas/");
  });
});
