// Fórmulas do painel Resultados. Tudo puro (sem banco) para dar para testar.
// As regras são as mesmas mostradas na tela, em "Como calculamos".

export interface ChannelRow {
  channel: string;
  spend: number;              // investimento COM imposto
  spend_platform: number;     // valor da plataforma, sem imposto
  platform_conversations: number;
  whatsapp_leads: number;
  site_clicks: number;
  site_conversations: number;
  quotes: number;
  orders: number;
  paid_orders: number;
  new_buyers: number;
  units: number;
  revenue: number;
  revenue_paid: number;
  variable_cost: number;
  orders_unproven: number;
}

export interface Derived {
  leads: number;             // contatos válidos: leads do WhatsApp + conversas vindas do site
  cpl: number | null;        // custo por lead
  cac: number | null;        // investimento ÷ clientes novos
  costPerOrder: number | null;
  leadToOrder: number | null; // pedidos ÷ leads
  ticket: number | null;
  unitsPerOrder: number | null;
  roas: number | null;        // faturamento ÷ investimento
  margin: number;             // faturamento − custo variável
  marginAfterAds: number;     // margem − investimento
}

const div = (a: number, b: number) => (b > 0 ? a / b : null);

export function derive(r: ChannelRow): Derived {
  const leads = Number(r.whatsapp_leads || 0) + Number(r.site_conversations || 0);
  const margin = Number(r.revenue || 0) - Number(r.variable_cost || 0);
  return {
    leads,
    cpl: r.spend > 0 ? div(r.spend, leads) : null,
    cac: r.spend > 0 ? div(r.spend, r.new_buyers) : null,
    costPerOrder: r.spend > 0 ? div(r.spend, r.orders) : null,
    leadToOrder: div(r.orders, leads),
    ticket: div(r.revenue, r.orders),
    unitsPerOrder: div(r.units, r.orders),
    roas: div(r.revenue, r.spend),
    margin,
    marginAfterAds: margin - Number(r.spend || 0),
  };
}

const NUM_KEYS = [
  "spend", "spend_platform", "platform_conversations", "whatsapp_leads", "site_clicks", "site_conversations", "quotes",
  "orders", "paid_orders", "new_buyers", "units", "revenue", "revenue_paid", "variable_cost", "orders_unproven",
] as const;

/** Normaliza o que vem do banco (números como texto) e junta rótulos que são o mesmo canal. */
export function normalizeChannels(rows: Array<Record<string, unknown>>): ChannelRow[] {
  const alias = (c: string) => (c === "WhatsApp" ? "WhatsApp direto" : c || "Desconhecido");
  const map = new Map<string, ChannelRow>();
  for (const raw of rows) {
    const channel = alias(String(raw.channel ?? ""));
    const cur = map.get(channel) ?? ({ channel, ...Object.fromEntries(NUM_KEYS.map((k) => [k, 0])) } as ChannelRow);
    for (const k of NUM_KEYS) (cur[k] as number) += Number(raw[k] ?? 0) || 0;
    map.set(channel, cur);
  }
  const order = ["Meta Ads", "Google Ads", "Indicação", "WhatsApp direto", "Desconhecido"];
  return [...map.values()].sort((a, b) => {
    const ia = order.indexOf(a.channel), ib = order.indexOf(b.channel);
    return (ia < 0 ? 50 : ia) - (ib < 0 ? 50 : ib) || b.revenue - a.revenue;
  });
}

/** Soma de todos os canais (linha "Total"). */
export function totalRow(rows: ChannelRow[]): ChannelRow {
  const t = { channel: "Total", ...Object.fromEntries(NUM_KEYS.map((k) => [k, 0])) } as ChannelRow;
  for (const r of rows) for (const k of NUM_KEYS) (t[k] as number) += r[k] as number;
  return t;
}

/** Resultado estimado do período: margem − anúncios − custos fixos proporcionais. */
export function estimatedResult(total: ChannelRow, fixedCosts: number): number {
  return derive(total).marginAfterAds - Number(fixedCosts || 0);
}

/** Respostas do comparativo Meta x Google (só entre os dois; null quando não dá para comparar). */
export function compareMetaGoogle(rows: ChannelRow[]) {
  const meta = rows.find((r) => r.channel === "Meta Ads");
  const google = rows.find((r) => r.channel === "Google Ads");
  if (!meta || !google) return null;
  const best = (f: (r: ChannelRow) => number | null, lowerIsBetter = false) => {
    const a = f(meta), b = f(google);
    if (a == null && b == null) return null;
    if (a == null) return "Google Ads";
    if (b == null) return "Meta Ads";
    if (a === b) return "Empate";
    return (lowerIsBetter ? a < b : a > b) ? "Meta Ads" : "Google Ads";
  };
  return {
    leads: best((r) => derive(r).leads),
    paidOrders: best((r) => r.paid_orders),
    units: best((r) => r.units),
    revenue: best((r) => r.revenue),
    cac: best((r) => (r.new_buyers > 0 && r.spend > 0 ? r.spend / r.new_buyers : null), true),
    marginAfterAds: best((r) => derive(r).marginAfterAds),
    unitsPerOrder: best((r) => derive(r).unitsPerOrder),
  };
}

export const ATTR_METHOD_LABEL: Record<string, string> = {
  lead: "Automático (lead do anúncio)",
  conversa: "Automático (mensagem do anúncio)",
  site: "Automático (código do site)",
  indicacao: "Código de indicação",
  manual: "Corrigido à mão",
  origem_registrada: "Origem anotada no pedido (sem prova)",
  sem_evidencia: "Sem origem",
};

/** Semana de fechamento: domingo a sábado (fecha no sábado). */
export function weekRange(today: Date): { from: string; to: string } {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const sat = new Date(d);
  sat.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7));
  const sun = new Date(sat);
  sun.setDate(sat.getDate() - 6);
  return { from: isoDay(sun), to: isoDay(sat) };
}

export function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// ---------------------------------------------------------------- conferência do gasto diário

export interface DailySpend { day: string; channel: string; spend: number }
export interface SpendWarning {
  kind: "meta_incompleto" | "google_sem_lancamento";
  day?: string;
  /** Meta: valor no diário (já com o imposto da Meta, para comparar) e na despesa direta lançada pela tarefa diária. */
  diary?: number;
  expense?: number;
  /** Google: último dia com gasto lançado (null = nunca). */
  lastDay?: string | null;
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * Avisos do diário de anúncios:
 * - Meta: dia em que o diário (ad_spend_daily, sem imposto) + imposto da Meta (`metaTaxPct`, ex.: 12,15)
 *   difere mais de R$ 1 da despesa "Meta Ads – dd/mm/aaaa" (lançada COM imposto desde 28/12/2026).
 *   Pega captura feita cedo e nunca atualizada (ex.: 17/12).
 * - Google: há investimento recente (despesa ou campanha ligada) mas nenhum gasto lançado no diário
 *   nos últimos `googleDays` dias.
 * `today` é a data local (AAAA-MM-DD); o dia de hoje nunca entra (ainda está aberto).
 */
export function spendWarnings(p: {
  daily: DailySpend[];
  metaExpenses: { day: string; amount: number }[];
  today: string;
  googleActive: boolean;
  googleDays?: number;
  /** Imposto da Meta em % (marketing_settings.meta_tax_pct). A despesa direta é lançada com ele. */
  metaTaxPct?: number;
}): SpendWarning[] {
  const out: SpendWarning[] = [];
  const diary = new Map<string, number>();
  for (const d of p.daily) if (d.channel === "meta" && d.day < p.today) diary.set(d.day, (diary.get(d.day) ?? 0) + Number(d.spend || 0));
  for (const e of p.metaExpenses) {
    if (e.day >= p.today) continue;
    const v = round2((diary.get(e.day) ?? 0) * (1 + (Number(p.metaTaxPct) || 0) / 100));
    const x = round2(Number(e.amount || 0));
    if (Math.abs(v - x) > 1) out.push({ kind: "meta_incompleto", day: e.day, diary: v, expense: x });
  }
  out.sort((a, b) => (a.day! < b.day! ? -1 : 1));
  if (p.googleActive) {
    const g = p.daily.filter((d) => d.channel.startsWith("google") && Number(d.spend) > 0).map((d) => d.day).sort();
    const last = g.length ? g[g.length - 1] : null;
    const limit = new Date(`${p.today}T12:00:00Z`);
    limit.setUTCDate(limit.getUTCDate() - (p.googleDays ?? 2));
    if (!last || last < limit.toISOString().slice(0, 10)) out.push({ kind: "google_sem_lancamento", lastDay: last });
  }
  return out;
}

/** "Meta Ads – 17/12/2026" → "2026-12-17" (descrição gravada pela tarefa diária). */
export function metaExpenseDay(description: string): string | null {
  const m = /Meta Ads\s*[–-]\s*(\d{2})\/(\d{2})\/(\d{4})/.exec(description ?? "");
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}
