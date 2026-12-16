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
