// Painel Resultados (só admin): investimento × leads × pedidos × unidades × faturamento por canal e por anúncio,
// CAC, margem e fechamento semanal (domingo a sábado). Os números vêm de melhoraco.marketing_results / marketing_weeks.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, BarChart3, ChevronDown, Info, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { toErrorMessage } from "@/lib/reportError";
import {
  ATTR_METHOD_LABEL, compareMetaGoogle, derive, estimatedResult, isoDay, metaExpenseDay, normalizeChannels, spendWarnings, totalRow, weekRange,
  type ChannelRow,
} from "@/lib/marketingMetrics";

interface Settings {
  meta_tax_pct: number; google_tax_pct: number; monthly_budget_total: number; google_daily_budget: number;
  unit_price: number; unit_cost: number; unit_delivery: number; unit_card_fee: number; fixed_costs_month: number;
  weekly_revenue_goal: number; weekly_units_goal: number;
}
interface Results {
  from: string; to: string; days: number; fixed_costs: number; settings: Settings;
  spend_detail: Array<{ channel: string; platform: number; with_tax: number }>;
  channels: Array<Record<string, unknown>>;
  ads: Array<{ ad_id: string; ad_name: string; campaign_name: string; spend: number; platform_conversations: number; whatsapp_leads: number; orders: number; units: number; revenue: number }>;
  orders: Array<{ id: string; client: string | null; at: string; total: number; units: number; paid: boolean; channel: string; method: string | null; ad_id: string | null; ad_name: string | null; new_buyer: boolean }>;
}
interface Week { from: string; to: string; fixed_costs: number; settings: Settings; channels: Array<Record<string, unknown>>; open: boolean }

const brl = (v: number | null | undefined) => (v == null ? "—" : Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: v >= 1000 ? 0 : 2 }));
const int = (v: number | null | undefined) => (v == null ? "—" : Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 1 }));
const pct = (v: number | null | undefined) => (v == null ? "—" : `${(v * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`);
const x = (v: number | null | undefined) => (v == null ? "—" : `${v.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}x`);
const day = (s: string) => new Date(`${s}T12:00:00`).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
const num = (v: string) => Number(String(v).replace(/\./g, "").replace(",", ".")) || 0;

type Preset = "semana" | "semana_passada" | "mes" | "30d" | "custom";
function presetRange(p: Preset): { from: string; to: string } {
  const today = new Date();
  if (p === "semana") return weekRange(today);
  if (p === "semana_passada") { const d = new Date(today); d.setDate(d.getDate() - 7); return weekRange(d); }
  if (p === "mes") return { from: isoDay(new Date(today.getFullYear(), today.getMonth(), 1)), to: isoDay(today) };
  const d = new Date(today); d.setDate(d.getDate() - 29);
  return { from: isoDay(d), to: isoDay(today) };
}

const CHANNEL_OPTIONS = ["Meta Ads", "Google Ads", "Indicação", "WhatsApp direto", "Instagram orgânico", "Outro"];

export function MarketingResults() {
  const qc = useQueryClient();
  const [preset, setPreset] = useState<Preset>("30d");
  const [range, setRange] = useState(() => presetRange("30d"));
  const [showSettings, setShowSettings] = useState(false);
  const [showHow, setShowHow] = useState(false);

  const results = useQuery({
    queryKey: ["marketing-results", range.from, range.to],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("marketing_results" as never, { p_from: range.from, p_to: range.to } as never);
      if (error) throw error;
      return data as unknown as Results;
    },
  });
  const weeks = useQuery({
    queryKey: ["marketing-weeks"],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("marketing_weeks" as never, { p_weeks: 8 } as never);
      if (error) throw error;
      return data as unknown as Week[];
    },
  });

  // Conferência do diário de anúncios (últimos 30 dias): dia da Meta incompleto e Google sem lançamento.
  const spendCheck = useQuery({
    queryKey: ["marketing-spend-check"],
    retry: false,
    queryFn: async () => {
      const since = isoDay(new Date(Date.now() - 30 * 86_400_000));
      const [daily, exp] = await Promise.all([
        supabase.from("ad_spend_daily" as never).select("day, channel, spend").gte("day", since),
        supabase.from("direct_expenses").select("description, amount").eq("category", "Marketing").like("description", "Meta Ads%").gte("expense_date", since),
      ]);
      if (daily.error) throw daily.error;
      if (exp.error) throw exp.error;
      return {
        daily: ((daily.data ?? []) as unknown as { day: string; channel: string; spend: number }[]),
        metaExpenses: (exp.data ?? []).flatMap((e) => { const day = metaExpenseDay(e.description ?? ""); return day ? [{ day, amount: Number(e.amount) }] : []; }),
      };
    },
  });

  const r = results.data;
  const warnings = useMemo(() => spendCheck.data
    ? spendWarnings({ ...spendCheck.data, today: isoDay(new Date()), googleActive: Number(r?.settings?.google_daily_budget ?? 0) > 0, metaTaxPct: Number(r?.settings?.meta_tax_pct ?? 12.15) })
    : [], [spendCheck.data, r]);
  const rows = useMemo(() => normalizeChannels(r?.channels ?? []), [r]);
  const total = useMemo(() => totalRow(rows), [rows]);
  const cmp = useMemo(() => compareMetaGoogle(rows), [rows]);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["marketing-results"] }); qc.invalidateQueries({ queryKey: ["marketing-weeks"] }); qc.invalidateQueries({ queryKey: ["marketing-spend-check"] }); };

  if (results.error) {
    return <div className="rounded-3xl border bg-white p-6 text-sm text-muted-foreground">Só administradores veem o painel de resultados.</div>;
  }

  const pick = (p: Preset) => { setPreset(p); if (p !== "custom") setRange(presetRange(p)); };
  const spendBy = (c: string) => r?.spend_detail.filter((s) => s.channel === c).reduce((a, s) => a + Number(s.with_tax), 0) ?? 0;
  const t = derive(total);

  return (
    <div className="space-y-6">
      {/* Período */}
      <section className="rounded-3xl border bg-white p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-blue-600" />
            <div>
              <div className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Resultados por canal</div>
              <div className="text-sm text-muted-foreground">Anúncio → conversa → orçamento → pedido → pago</div>
            </div>
          </div>
          <div className="flex gap-1">
            <Button variant="ghost" size="sm" onClick={() => setShowHow((v) => !v)}><Info className="w-4 h-4 mr-1" />Como calculamos</Button>
            <Button variant="ghost" size="icon" aria-label="Custos e metas" onClick={() => setShowSettings((v) => !v)}><Settings2 className="w-4 h-4" /></Button>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {([["semana", "Esta semana"], ["semana_passada", "Semana passada"], ["mes", "Este mês"], ["30d", "30 dias"], ["custom", "Escolher"]] as const).map(([k, label]) => (
            <Button key={k} size="sm" variant={preset === k ? "default" : "outline"} className="rounded-full" onClick={() => pick(k)}>{label}</Button>
          ))}
          {preset === "custom" && (
            <div className="flex items-center gap-2">
              <Input type="date" className="h-9 w-40" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} aria-label="De" />
              <Input type="date" className="h-9 w-40" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} aria-label="Até" />
            </div>
          )}
        </div>
        {showHow && <HowWeCalculate s={r?.settings} />}
        {showSettings && r && <SettingsEditor s={r.settings} onSaved={() => { setShowSettings(false); refresh(); }} />}
      </section>

      {!r ? (
        <div className="h-40 rounded-3xl bg-slate-50 animate-pulse" />
      ) : (
        <>
          {warnings.length > 0 && <SpendWarnings items={warnings} />}

          {/* Resumo */}
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-2">
            <Tile label="Investimento (com imposto)" value={brl(total.spend)}
              sub={`Meta ${brl(spendBy("meta"))} · Google Pesquisa ${brl(spendBy("google_search"))}${spendBy("google_pmax") ? ` · PMax ${brl(spendBy("google_pmax"))}` : ""}`} />
            <Tile label="Leads / conversas" value={int(t.leads)} sub={`${int(total.quotes)} orçamentos · CPL ${brl(t.cpl)}`} />
            <Tile label="Pedidos fechados" value={int(total.orders)} sub={`${int(total.paid_orders)} pagos · ${pct(t.leadToOrder)} dos leads`} />
            <Tile label="Números vendidos" value={int(total.units)} sub={`${int(t.unitsPerOrder)} por pedido`} />
            <Tile label="Faturamento" value={brl(total.revenue)} sub={`Ticket ${brl(t.ticket)} · pago ${brl(total.revenue_paid)}`} />
            <Tile label="ROAS" value={x(t.roas)} sub={`Custo por pedido ${brl(t.costPerOrder)} · CAC ${brl(t.cac)}`} />
            <Tile label="Margem depois do anúncio" value={brl(t.marginAfterAds)} tone={t.marginAfterAds >= 0 ? "good" : "bad"}
              sub={`Margem ${brl(t.margin)} − anúncio ${brl(total.spend)}`} />
            <Tile label="Resultado estimado" value={brl(estimatedResult(total, r.fixed_costs))} tone={estimatedResult(total, r.fixed_costs) >= 0 ? "good" : "bad"}
              sub={`Depois de ${brl(r.fixed_costs)} de custos fixos do período`} />
          </section>

          {/* Por canal */}
          <section className="rounded-3xl border bg-white p-4 sm:p-5 space-y-3">
            <h3 className="font-black">Por canal</h3>
            <ChannelTable rows={rows} total={total} />
            {rows.some((c) => c.orders_unproven > 0) && (
              <p className="text-xs text-amber-700">⚠️ Pedidos com origem anotada ou corrigida à mão (sem prova automática) estão contados no canal anotado — veja a lista de pedidos abaixo.</p>
            )}
            <p className="text-xs text-muted-foreground">Vendas sem origem ficam em "Desconhecido" e não são divididas entre os canais.</p>
          </section>

          {/* Meta x Google */}
          <section className="rounded-3xl border bg-white p-4 sm:p-5 space-y-3">
            <h3 className="font-black">Meta × Google</h3>
            {cmp ? (
              <div className="grid sm:grid-cols-2 gap-2 text-sm">
                {([
                  ["Mais leads", cmp.leads], ["Mais pedidos pagos", cmp.paidOrders], ["Mais números vendidos", cmp.units],
                  ["Mais faturamento", cmp.revenue], ["Menor CAC", cmp.cac], ["Mais margem depois do anúncio", cmp.marginAfterAds],
                  ["Pedidos com mais números", cmp.unitsPerOrder],
                ] as const).map(([q, a]) => (
                  <div key={q} className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2">
                    <span className="text-muted-foreground">{q}</span><span className="font-bold">{a ?? "sem dados"}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">O Google ainda não tem investimento nem vendas neste período. Assim que a campanha de Pesquisa rodar (e o gasto for lançado abaixo), a comparação aparece aqui.</p>
            )}
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={rows.filter((c) => c.spend > 0 || c.revenue > 0).map((c) => ({ canal: c.channel, Investimento: Math.round(c.spend), Faturamento: Math.round(c.revenue), "Margem − anúncio": Math.round(derive(c).marginAfterAds) }))}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="canal" fontSize={12} />
                  <YAxis fontSize={12} width={48} />
                  <Tooltip formatter={(v: number) => brl(v)} />
                  <Legend />
                  <Bar dataKey="Investimento" fill="#94a3b8" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="Faturamento" fill="#2563eb" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="Margem − anúncio" fill="#16a34a" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          <WeeklyClose weeks={weeks.data} />

          {/* Anúncios */}
          <section className="rounded-3xl border bg-white p-4 sm:p-5 space-y-3">
            <h3 className="font-black">Anúncios da Meta</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[640px]">
                <thead><tr className="text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-2">Anúncio</th><th className="text-right">Investido</th><th className="text-right">Conversas (Meta)</th>
                  <th className="text-right">Leads</th><th className="text-right">Pedidos</th><th className="text-right">Números</th>
                  <th className="text-right">Faturamento</th><th className="text-right">Custo/pedido</th>
                </tr></thead>
                <tbody>
                  {r.ads.filter((a) => Number(a.spend) >= 1 || a.orders > 0).map((a) => (
                    <tr key={a.ad_id} className="border-t whitespace-nowrap">
                      <td className="py-2 pr-2"><div className="font-semibold">{a.ad_name}</div><div className="text-xs text-muted-foreground truncate max-w-[220px]">{a.campaign_name}</div></td>
                      <td className="text-right tabular-nums">{brl(a.spend)}</td>
                      <td className="text-right tabular-nums">{int(a.platform_conversations)}</td>
                      <td className="text-right tabular-nums">{int(a.whatsapp_leads)}</td>
                      <td className="text-right tabular-nums font-bold">{int(a.orders)}</td>
                      <td className="text-right tabular-nums">{int(a.units)}</td>
                      <td className="text-right tabular-nums">{brl(a.revenue)}</td>
                      <td className="text-right tabular-nums">{a.orders ? brl(Number(a.spend) / a.orders) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">Só entram aqui pedidos em que o sistema achou o anúncio. Os da Meta sem prova aparecem na linha "Meta Ads", mas não num anúncio.</p>
          </section>

          <OrdersList orders={r.orders} onChanged={refresh} />
          <GoogleSpendForm onSaved={refresh} />
        </>
      )}
    </div>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "good" | "bad" }) {
  return (
    <div className={cn("rounded-2xl p-3 border bg-white", tone === "good" && "bg-emerald-50 border-emerald-100", tone === "bad" && "bg-red-50 border-red-100")}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={cn("text-xl font-black tabular-nums", tone === "good" && "text-emerald-700", tone === "bad" && "text-red-700")}>{value}</div>
      {sub && <div className="text-xs text-muted-foreground leading-snug">{sub}</div>}
    </div>
  );
}

function ChannelTable({ rows, total }: { rows: ChannelRow[]; total: ChannelRow }) {
  const cols = [...rows, total];
  const lines: Array<[string, (c: ChannelRow) => string]> = [
    ["Investimento", (c) => brl(c.spend)],
    ["Conversas (dados da plataforma)", (c) => int(c.platform_conversations)],
    ["Cliques no WhatsApp do site", (c) => int(c.site_clicks)],
    ["Leads / conversas recebidas", (c) => int(derive(c).leads)],
    ["Orçamentos criados", (c) => int(c.quotes)],
    ["Pedidos fechados", (c) => int(c.orders)],
    ["Pedidos pagos", (c) => int(c.paid_orders)],
    ["Números vendidos", (c) => int(c.units)],
    ["Faturamento", (c) => brl(c.revenue)],
    ["Custo variável", (c) => brl(c.variable_cost)],
    ["Margem de contribuição", (c) => brl(derive(c).margin)],
    ["Margem − anúncio", (c) => brl(derive(c).marginAfterAds)],
    ["CPL (custo por lead)", (c) => brl(derive(c).cpl)],
    ["Lead → pedido", (c) => pct(derive(c).leadToOrder)],
    ["Custo por pedido", (c) => brl(derive(c).costPerOrder)],
    ["CAC (cliente novo)", (c) => brl(derive(c).cac)],
    ["Ticket médio", (c) => brl(derive(c).ticket)],
    ["Números por pedido", (c) => int(derive(c).unitsPerOrder)],
    ["ROAS", (c) => x(derive(c).roas)],
  ];
  return (
    <div className="overflow-x-auto -mx-1">
      <table className="w-full text-sm" style={{ minWidth: 160 + cols.length * 110 }}>
        <thead><tr className="text-left text-xs text-muted-foreground">
          <th className="py-2 pr-2 sticky left-0 bg-white">Indicador</th>
          {cols.map((c) => <th key={c.channel} className={cn("text-right px-2", c.channel === "Desconhecido" && "text-amber-700", c.channel === "Total" && "text-slate-900")}>{c.channel}</th>)}
        </tr></thead>
        <tbody>
          {lines.map(([label, f]) => (
            <tr key={label} className="border-t">
              <td className="py-1.5 pr-2 text-muted-foreground sticky left-0 bg-white">{label}</td>
              {cols.map((c) => <td key={c.channel} className={cn("text-right px-2 tabular-nums whitespace-nowrap", c.channel === "Total" && "font-bold")}>{f(c)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function WeeklyClose({ weeks }: { weeks?: Week[] }) {
  const [open, setOpen] = useState(false);
  if (!weeks?.length) return null;
  const summary = (w: Week) => {
    const rows = normalizeChannels(w.channels);
    const t = totalRow(rows);
    return { rows, t, d: derive(t), result: estimatedResult(t, w.fixed_costs) };
  };
  const list = open ? weeks : weeks.slice(0, 2);
  return (
    <section className="rounded-3xl border bg-white p-4 sm:p-5 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="font-black">Fechamento semanal <span className="text-xs font-normal text-muted-foreground">(domingo a sábado)</span></h3>
        <Button variant="ghost" size="sm" onClick={() => setOpen((v) => !v)}>{open ? "Menos semanas" : "Ver 8 semanas"}<ChevronDown className={cn("w-4 h-4 ml-1 transition", open && "rotate-180")} /></Button>
      </div>
      <div className="space-y-3">
        {list.map((w, i) => {
          const s = summary(w);
          const prev = weeks[weeks.indexOf(w) + 1] ? summary(weeks[weeks.indexOf(w) + 1]) : null;
          const goal = Number(w.settings.weekly_revenue_goal) || 0;
          const goalU = Number(w.settings.weekly_units_goal) || 0;
          const delta = (a: number, b?: number) => (b == null ? null : a - b);
          const dRev = delta(s.t.revenue, prev?.t.revenue);
          const lost = s.t.quotes - s.t.orders;
          return (
            <div key={w.from} className={cn("rounded-2xl border p-3 space-y-2", i === 0 && w.open && "border-blue-200 bg-blue-50/40")}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold">{day(w.from)} a {day(w.to)} {w.open && <span className="text-xs font-semibold text-blue-700">· em andamento</span>}</div>
                {dRev != null && <div className={cn("text-xs font-semibold", dRev >= 0 ? "text-emerald-700" : "text-red-700")}>{dRev >= 0 ? "▲" : "▼"} {brl(Math.abs(dRev))} vs semana anterior</div>}
              </div>
              <Progress label="Faturamento" value={s.t.revenue} goal={goal} fmt={brl} />
              <Progress label="Números" value={s.t.units} goal={goalU} fmt={int} />
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <Mini label="Pedidos / pagos" value={`${int(s.t.orders)} / ${int(s.t.paid_orders)}`} />
                <Mini label="Investimento" value={s.rows.filter((c) => c.spend > 0).map((c) => `${c.channel.replace(" Ads", "")} ${brl(c.spend)}`).join(" · ") || brl(0)} />
                <Mini label="CAC por canal" value={s.rows.filter((c) => c.spend > 0).map((c) => `${c.channel.replace(" Ads", "")} ${brl(derive(c).cac)}`).join(" · ") || "—"} />
                <Mini label="Margem / resultado" value={`${brl(s.d.margin)} / ${brl(s.result)}`} tone={s.result >= 0 ? "good" : "bad"} />
              </div>
              <div className="text-xs text-muted-foreground">Orçamentos sem venda na semana: {int(Math.max(0, lost))}</div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Progress({ label, value, goal, fmt }: { label: string; value: number; goal: number; fmt: (v: number) => string }) {
  const p = goal > 0 ? Math.min(100, Math.round((value / goal) * 100)) : 0;
  return (
    <div>
      <div className="flex justify-between text-xs"><span className="text-muted-foreground">{label}</span><span className="font-semibold tabular-nums">{fmt(value)} de {fmt(goal)} ({p}%)</span></div>
      <div className="h-2 rounded-full bg-slate-100 overflow-hidden"><div className={cn("h-full rounded-full", p >= 100 ? "bg-emerald-500" : "bg-blue-500")} style={{ width: `${p}%` }} /></div>
    </div>
  );
}

function Mini({ label, value, tone }: { label: string; value: string; tone?: "good" | "bad" }) {
  return (
    <div className="rounded-xl bg-slate-50 px-2 py-1.5">
      <div className="text-muted-foreground">{label}</div>
      <div className={cn("font-semibold tabular-nums", tone === "good" && "text-emerald-700", tone === "bad" && "text-red-700")}>{value}</div>
    </div>
  );
}

function OrdersList({ orders, onChanged }: { orders: Results["orders"]; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const setChannel = async (id: string, channel: string) => {
    setBusy(id);
    try {
      const { error } = await supabase.rpc("set_quote_attribution" as never, { p_quote: id, p_channel: channel === "auto" ? null : channel } as never);
      if (error) throw error;
      toast.success(channel === "auto" ? "Origem voltou para o automático" : `Origem: ${channel}`);
      onChanged();
    } catch (e) {
      toast.error(toErrorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="rounded-3xl border bg-white p-4 sm:p-5 space-y-3">
      <h3 className="font-black">Pedidos do período e origem</h3>
      {orders.length === 0 ? <p className="text-sm text-muted-foreground">Nenhum pedido fechado no período.</p> : (
        <div className="divide-y">
          {orders.map((o) => (
            <div key={o.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
              <div className="min-w-0">
                <Link to={`/quotes/${o.id}`} className="font-semibold hover:underline">{o.client || "Cliente"}</Link>
                <div className="text-xs text-muted-foreground">
                  {new Date(o.at).toLocaleDateString("pt-BR")} · {brl(o.total)} · {o.units} {o.units === 1 ? "número" : "números"} · {o.paid ? "pago" : "não pago"}{o.new_buyer ? " · cliente novo" : ""}
                </div>
                <div className={cn("text-xs", o.method === "sem_evidencia" || o.method === "origem_registrada" ? "text-amber-700" : "text-muted-foreground")}>
                  {ATTR_METHOD_LABEL[o.method ?? "sem_evidencia"] ?? o.method}{o.ad_name ? ` · ${o.ad_name}` : ""}
                </div>
              </div>
              <select
                aria-label="Origem do pedido"
                className="h-9 rounded-lg border px-2 text-sm bg-white"
                value={CHANNEL_OPTIONS.includes(o.channel) || o.channel === "Desconhecido" ? o.channel : "Outro"}
                disabled={busy === o.id}
                onChange={(e) => setChannel(o.id, e.target.value)}
              >
                {o.channel === "Desconhecido" && <option value="Desconhecido" disabled>Desconhecido</option>}
                {CHANNEL_OPTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
                <option value="auto">↺ Automático</option>
              </select>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** Avisos do diário de anúncios: o lucro e o custo por pedido usam esse diário. */
function SpendWarnings({ items }: { items: ReturnType<typeof spendWarnings> }) {
  const dm = (d: string) => d.split("-").reverse().slice(0, 2).join("/");
  return (
    <section className="rounded-3xl border border-amber-200 bg-amber-50 p-4 text-sm space-y-1.5">
      <div className="flex items-center gap-2 font-black text-amber-900"><AlertTriangle className="w-4 h-4" />Diário de anúncios incompleto</div>
      {items.map((w, i) => w.kind === "meta_incompleto" ? (
        <p key={i} className="text-amber-900">
          Meta {dm(w.day!)}: diário {brl(w.diary!)}, despesa lançada {brl(w.expense!)} (valores com o imposto da Meta). O lucro do período fica errado até a tarefa das 7h52 regravar o dia.
        </p>
      ) : (
        <p key={i} className="text-amber-900">
          Google: {w.lastDay ? `último gasto lançado em ${dm(w.lastDay)}` : "nenhum gasto lançado"}. Lance o custo de cada dia em "Lançar investimento do Google", abaixo.
        </p>
      ))}
    </section>
  );
}

function GoogleSpendForm({ onSaved }: { onSaved: () => void }) {
  const [form, setForm] = useState({ day: isoDay(new Date(Date.now() - 86_400_000)), amount: "", kind: "google_search", campaign: "" });
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const amount = num(form.amount);
    if (!form.day || amount < 0) return;
    setSaving(true);
    try {
      const rows = [{ day: form.day, channel: form.kind, ad_id: "", ad_name: null, campaign_name: form.campaign || null, spend: amount, source: "manual" }];
      const { error } = await supabase.rpc("upsert_ad_spend_daily" as never, { p_rows: rows } as never);
      if (error) throw error;
      toast.success("Investimento do Google salvo");
      setForm({ ...form, amount: "" });
      onSaved();
    } catch (e) {
      toast.error(toErrorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="rounded-3xl border bg-white p-4 sm:p-5 space-y-3">
      <h3 className="font-black">Lançar investimento do Google</h3>
      <p className="text-xs text-muted-foreground">O Google Ads ainda não está ligado ao sistema: lance o gasto de cada dia (está no Google Ads, coluna "Custo"). O mesmo dia lançado de novo substitui o anterior. A Meta entra sozinha todo dia de manhã.</p>
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-end text-sm">
        <label className="space-y-1"><span className="text-xs text-muted-foreground">Dia</span>
          <Input type="date" value={form.day} onChange={(e) => setForm({ ...form, day: e.target.value })} /></label>
        <label className="space-y-1"><span className="text-xs text-muted-foreground">Valor (R$)</span>
          <Input inputMode="decimal" placeholder="10,00" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></label>
        <label className="space-y-1"><span className="text-xs text-muted-foreground">Tipo</span>
          <select className="h-10 w-full rounded-md border px-2 bg-white" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
            <option value="google_search">Pesquisa</option><option value="google_pmax">Performance Max</option>
          </select></label>
        <label className="space-y-1"><span className="text-xs text-muted-foreground">Campanha (opcional)</span>
          <Input value={form.campaign} onChange={(e) => setForm({ ...form, campaign: e.target.value })} /></label>
        <Button onClick={save} disabled={saving || !form.amount}>Salvar</Button>
      </div>
    </section>
  );
}

function SettingsEditor({ s, onSaved }: { s: Settings; onSaved: () => void }) {
  const fields: Array<[keyof Settings, string]> = [
    ["unit_price", "Preço por número (R$)"], ["unit_cost", "Fabricação por número (R$)"], ["unit_delivery", "Entrega por número (R$)"],
    ["unit_card_fee", "Taxa de pagamento por número (R$)"], ["fixed_costs_month", "Custos fixos no mês (R$)"],
    ["weekly_revenue_goal", "Meta de faturamento semanal (R$)"], ["weekly_units_goal", "Meta de números por semana"],
    ["meta_tax_pct", "Imposto da Meta (%)"], ["google_tax_pct", "Imposto do Google (%)"],
    ["monthly_budget_total", "Teto de anúncio no mês, com imposto (R$)"], ["google_daily_budget", "Verba diária do Google (R$)"],
  ];
  const [form, setForm] = useState(() => Object.fromEntries(fields.map(([k]) => [k, String(s[k] ?? "").replace(".", ",")])) as Record<string, string>);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const patch = Object.fromEntries(fields.map(([k]) => [k, num(form[k])]));
      const { error } = await supabase.from("marketing_settings" as never).update(patch as never).eq("id", 1);
      if (error) throw error;
      toast.success("Custos e metas salvos");
      onSaved();
    } catch (e) {
      toast.error(toErrorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="rounded-2xl border bg-slate-50 p-3 space-y-3">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
        {fields.map(([k, label]) => (
          <label key={k} className="space-y-1"><span className="text-xs text-muted-foreground">{label}</span>
            <Input inputMode="decimal" value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} /></label>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        O teto de R$ {Number(s.monthly_budget_total).toLocaleString("pt-BR")} já inclui o imposto da Meta: sobram cerca de {brl(Number(s.monthly_budget_total) / (1 + Number(s.meta_tax_pct) / 100))} de mídia na Meta se o Google não rodar.
        O custo de fabricação usado é o do cadastro do produto (ex.: 20 cm); este valor só vale quando o produto não tem custo cadastrado.
      </p>
      <Button size="sm" onClick={save} disabled={saving}>Salvar</Button>
    </div>
  );
}

function HowWeCalculate({ s }: { s?: Settings }) {
  return (
    <div className="rounded-2xl border bg-slate-50 p-3 text-xs text-muted-foreground space-y-1">
      <p><b>Pedido</b> = orçamento aprovado (data da aprovação). <b>Pago</b> = pagamento confirmado. Recusados não entram.</p>
      <p><b>Origem do pedido</b>: o sistema procura pelo telefone o lead do anúncio, a mensagem que veio do anúncio ou o código do site (MZ-…). Se não achar, fica "Desconhecido" — nada é rateado entre canais. Dá para corrigir na lista de pedidos.</p>
      <p><b>Números</b> = cada número de inox vendido (acessórios e letreiros não contam como número, mas entram no faturamento).</p>
      <p><b>Investimento</b> = gasto da plataforma + imposto ({s ? `Meta ${s.meta_tax_pct}%, Google ${s.google_tax_pct}%` : "configurável"}).</p>
      <p><b>Custo variável</b> = fabricação (do cadastro do produto) + entrega + taxa de pagamento, por número.</p>
      <p><b>CAC</b> = investimento ÷ clientes que compraram pela 1ª vez. <b>Custo por pedido</b> = investimento ÷ pedidos. <b>CPL</b> = investimento ÷ leads.</p>
      <p><b>ROAS</b> = faturamento atribuído ÷ investimento. <b>Resultado estimado</b> = margem − anúncio − custos fixos proporcionais ao período.</p>
      <p><b>Lead</b>: na Meta, a primeira mensagem de quem veio de anúncio; no site, o clique no WhatsApp só vira lead quando a mensagem com o código chega. Clique não é venda.</p>
    </div>
  );
}
