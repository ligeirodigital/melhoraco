import { describe, expect, it } from "vitest";
import { metaExpenseDay, spendWarnings } from "./marketingMetrics";

const meta = (day: string, spend: number) => ({ day, channel: "meta", spend });

describe("conferência do gasto diário", () => {
  it("compara a despesa lançada com imposto com o diário + 12,15%", () => {
    const ok = spendWarnings({
      daily: [meta("2026-12-20", 36.52)], metaExpenses: [{ day: "2026-12-20", amount: 40.96 }],
      today: "2026-12-28", googleActive: false, metaTaxPct: 12.15,
    });
    expect(ok).toEqual([]);
    const bad = spendWarnings({
      daily: [meta("2026-12-17", 3.53)], metaExpenses: [{ day: "2026-12-17", amount: 36.29 }],
      today: "2026-12-28", googleActive: false, metaTaxPct: 12.15,
    });
    expect(bad).toEqual([{ kind: "meta_incompleto", day: "2026-12-17", diary: 3.96, expense: 36.29 }]);
  });

  it("acha o dia da Meta capturado cedo e nunca atualizado (caso 17/12)", () => {
    const w = spendWarnings({
      daily: [meta("2026-12-16", 41.55), meta("2026-12-17", 1.82), meta("2026-12-17", 1.71)],
      metaExpenses: [{ day: "2026-12-16", amount: 41.55 }, { day: "2026-12-17", amount: 32.36 }],
      today: "2026-12-21", googleActive: false,
    });
    expect(w).toEqual([{ kind: "meta_incompleto", day: "2026-12-17", diary: 3.53, expense: 32.36 }]);
  });

  it("aceita diferença de centavos e ignora o dia de hoje", () => {
    const w = spendWarnings({
      daily: [meta("2026-12-20", 36.5), meta("2026-12-21", 5.9)],
      metaExpenses: [{ day: "2026-12-20", amount: 36.52 }, { day: "2026-12-21", amount: 35.95 }],
      today: "2026-12-21", googleActive: false,
    });
    expect(w).toEqual([]);
  });

  it("dia com despesa e sem nada no diário também avisa", () => {
    const w = spendWarnings({ daily: [], metaExpenses: [{ day: "2026-12-10", amount: 40 }], today: "2026-12-21", googleActive: false });
    expect(w[0]).toMatchObject({ kind: "meta_incompleto", diary: 0, expense: 40 });
  });

  it("avisa Google ligado sem gasto lançado", () => {
    expect(spendWarnings({ daily: [meta("2026-12-20", 30)], metaExpenses: [], today: "2026-12-22", googleActive: true }))
      .toEqual([{ kind: "google_sem_lancamento", lastDay: null }]);
    expect(spendWarnings({
      daily: [{ day: "2026-12-18", channel: "google_pmax", spend: 20 }], metaExpenses: [], today: "2026-12-22", googleActive: true,
    })).toEqual([{ kind: "google_sem_lancamento", lastDay: "2026-12-18" }]);
    expect(spendWarnings({
      daily: [{ day: "2026-12-21", channel: "google_pmax", spend: 20 }], metaExpenses: [], today: "2026-12-22", googleActive: true,
    })).toEqual([]);
  });

  it("lê a data da descrição gravada pela tarefa diária", () => {
    expect(metaExpenseDay("Meta Ads – 17/12/2026")).toBe("2026-12-17");
    expect(metaExpenseDay("Meta Ads - 01/11/2026")).toBe("2026-11-01");
    expect(metaExpenseDay("Ivanildo")).toBeNull();
  });
});
