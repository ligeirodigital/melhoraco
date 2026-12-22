// Regras puras do backup semanal (testadas no vitest): o que exportar, CSV e manifesto.

/**
 * Nunca vão para o zip:
 * - app_secrets: segredos (o zip sai do banco e pode ir para fora);
 * - whatsapp_webhook_events: log bruto do que chega da Evolution (~81 MB em 30 dias, estoura a memória da
 *   função); as conversas em si estão em whatsapp_messages, que entra no backup.
 */
export const BACKUP_EXCLUDED = new Set(["app_secrets", "whatsapp_webhook_events"]);

/**
 * Colunas que ficam fora do zip. whatsapp_messages.raw é o payload bruto da Evolution (~46 MB) e estoura o
 * limite de CPU da função; texto, telefone, status e datas da mensagem continuam no backup.
 */
export const BACKUP_EXCLUDED_COLUMNS: Record<string, string[]> = { whatsapp_messages: ["raw"] };

export const columnsToExport = (table: string, cols: string[]) =>
  cols.filter((c) => !(BACKUP_EXCLUDED_COLUMNS[table] ?? []).includes(c));

/** Tabelas grandes com janela: só os últimos N dias (vazio por enquanto). */
export const BACKUP_WINDOWED: Record<string, number> = {};

export function tablesToExport(all: string[]): { table: string; sinceDays: number | null }[] {
  return all
    .filter((t) => !BACKUP_EXCLUDED.has(t))
    .sort()
    .map((t) => ({ table: t, sinceDays: BACKUP_WINDOWED[t] ?? null }));
}

const cell = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  const s = v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const csvHeader = (cols: string[]) => cols.map(cell).join(",");
export const csvRow = (cols: string[], row: Record<string, unknown>) => cols.map((c) => cell(row[c])).join(",");

export interface TableResult { table: string; expected: number; written: number; sinceDays: number | null; omittedColumns?: string[]; error?: string }

export interface Manifest {
  version: 2;
  created_at: string;
  schema: "melhoraco";
  status: "ok" | "parcial";
  tables: TableResult[];
  problems: string[];
  external: { status: "ok" | "erro" | "nao_configurada"; detail?: string };
}

/** Parcial = alguma tabela falhou ou gravou número de linhas diferente do count(*). */
export function buildManifest(results: TableResult[], external: Manifest["external"], now = new Date()): Manifest {
  const problems = results.flatMap((r) =>
    r.error ? [`${r.table}: erro (${r.error})`]
    : r.written !== r.expected ? [`${r.table}: ${r.written} de ${r.expected} linhas`]
    : []);
  return {
    version: 2,
    created_at: now.toISOString(),
    schema: "melhoraco",
    status: problems.length ? "parcial" : "ok",
    tables: results,
    problems,
    external,
  };
}

/** Precisa avisar o Thiago: backup parcial ou cópia externa com erro / não configurada. */
export function needsAlert(m: Manifest): boolean {
  return m.status !== "ok" || m.external.status !== "ok";
}

export function alertText(m: Manifest): string {
  const parts: string[] = [];
  if (m.status !== "ok") parts.push(`Backup parcial: ${m.problems.slice(0, 3).join("; ")}${m.problems.length > 3 ? "…" : ""}`);
  if (m.external.status === "erro") parts.push(`Cópia externa falhou${m.external.detail ? ` (${m.external.detail})` : ""}`);
  if (m.external.status === "nao_configurada") parts.push("Cópia externa não configurada (backup só no Supabase)");
  return parts.join(". ");
}
