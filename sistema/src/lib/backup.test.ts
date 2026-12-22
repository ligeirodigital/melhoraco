import { describe, expect, it } from "vitest";
import { alertText, buildManifest, columnsToExport, csvHeader, csvRow, needsAlert, tablesToExport } from "../../supabase/functions/_shared/backup";

describe("backup semanal", () => {
  it("tira só a coluna raw de whatsapp_messages", () => {
    expect(columnsToExport("whatsapp_messages", ["id", "body", "raw", "created_at"])).toEqual(["id", "body", "created_at"]);
    expect(columnsToExport("quotes", ["id", "raw"])).toEqual(["id", "raw"]);
  });

  it("exporta todas as tabelas menos os segredos e o log bruto do webhook", () => {
    const t = tablesToExport(["quotes", "app_secrets", "whatsapp_webhook_events", "whatsapp_messages", "clients"]);
    expect(t).toEqual([
      { table: "clients", sinceDays: null },
      { table: "quotes", sinceDays: null },
      { table: "whatsapp_messages", sinceDays: null },
    ]);
  });

  it("CSV escapa vírgula, aspas, quebra de linha e JSON", () => {
    const cols = ["a", "b", "c", "d"];
    expect(csvHeader(cols)).toBe("a,b,c,d");
    expect(csvRow(cols, { a: 'Rua "A", 10', b: null, c: { x: 1 }, d: "l1\nl2" })).toBe('"Rua ""A"", 10",,"{""x"":1}","l1\nl2"');
  });

  it("marca parcial quando uma tabela vem cortada (ex.: limite de 1.000 linhas)", () => {
    const m = buildManifest(
      [{ table: "quote_items", expected: 1200, written: 1000, sinceDays: null }, { table: "quotes", expected: 439, written: 439, sinceDays: null }],
      { status: "ok" },
    );
    expect(m.status).toBe("parcial");
    expect(m.problems).toEqual(["quote_items: 1000 de 1200 linhas"]);
    expect(needsAlert(m)).toBe(true);
    expect(alertText(m)).toContain("Backup parcial: quote_items: 1000 de 1200 linhas");
  });

  it("tabela com erro também é parcial", () => {
    const m = buildManifest([{ table: "x", expected: 0, written: 0, sinceDays: null, error: "permission denied" }], { status: "ok" });
    expect(m.problems).toEqual(["x: erro (permission denied)"]);
  });

  it("ok completo só não avisa se a cópia externa também deu certo", () => {
    const rows = [{ table: "quotes", expected: 2, written: 2, sinceDays: null }];
    expect(needsAlert(buildManifest(rows, { status: "ok" }))).toBe(false);
    const semExterna = buildManifest(rows, { status: "nao_configurada" });
    expect(needsAlert(semExterna)).toBe(true);
    expect(alertText(semExterna)).toBe("Cópia externa não configurada (backup só no Supabase)");
  });
});
