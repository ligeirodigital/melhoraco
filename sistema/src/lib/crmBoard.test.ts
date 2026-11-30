import { describe, expect, it } from "vitest";
import { columnFor, daysIdle, isOnBoard, STAGES } from "./crmBoard";

const ids = Object.fromEntries(Object.values(STAGES).map((n, i) => [n, `s${i}`]));
const base = { status: "pendente", payment_status: "pending", stage: "pendente", pipeline_stage_id: null, quote_items: [] };

describe("quadro do CRM", () => {
  it("usa a etapa gravada quando existe", () => {
    expect(columnFor({ ...base, pipeline_stage_id: "x" }, ids)).toBe("x");
  });
  it("sugere a coluna pelo estado do orçamento", () => {
    expect(columnFor(base, ids)).toBe(ids[STAGES.contato]);
    expect(columnFor({ ...base, quote_items: [{}] }, ids)).toBe(ids[STAGES.orcamento]);
    expect(columnFor({ ...base, status: "aprovado" }, ids)).toBe(ids[STAGES.entrega]);
    expect(columnFor({ ...base, status: "aprovado", payment_status: "paid" }, ids)).toBe(ids[STAGES.pago]);
    expect(columnFor({ ...base, status: "aprovado", payment_status: "paid", stage: "entregue" }, ids)).toBe(ids[STAGES.posVenda]);
    expect(columnFor({ ...base, status: "recusado" }, ids)).toBe(ids[STAGES.perdido]);
  });
  it("mostra abertos e só os fechados recentes", () => {
    const now = Date.parse("2026-12-01T12:00:00Z");
    const old = "2026-09-01T12:00:00Z";
    expect(isOnBoard({ ...base, created_at: "2026-11-20T12:00:00Z" }, now)).toBe(true);
    expect(isOnBoard({ ...base, status: "recusado", created_at: old, updated_at: old }, now)).toBe(false);
    expect(isOnBoard({ ...base, status: "recusado", created_at: old, updated_at: "2026-11-25T12:00:00Z" }, now)).toBe(true);
    expect(daysIdle("2026-11-28T12:00:00Z", old, now)).toBe(3);
  });
});
