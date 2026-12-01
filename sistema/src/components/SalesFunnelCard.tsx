// Funil por origem do lead (anúncio, site, WhatsApp direto, manual) e tempo de resposta no WhatsApp.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Filter, Timer } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";

interface FunnelRow { origin: string; leads: number; quoted: number; sales: number; revenue: number }
interface Funnel {
  days: number;
  funnel: FunnelRow[];
  response: { turns: number; unanswered: number; within_10_min: number; median_minutes: number | null };
}

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
const PERIODS = [7, 30, 90] as const;

export function SalesFunnelCard() {
  const [days, setDays] = useState<(typeof PERIODS)[number]>(30);
  const funnel = useQuery({
    queryKey: ["sales-funnel", days],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("sales_funnel", { p_days: days });
      if (error) throw error;
      return data as unknown as Funnel;
    },
  });
  if (funnel.error) return null; // sem permissão: não mostra
  const f = funnel.data;
  const rows = (f?.funnel ?? []).filter((r) => r.leads > 0);
  const total = rows.reduce((t, r) => ({ leads: t.leads + r.leads, sales: t.sales + r.sales, revenue: t.revenue + Number(r.revenue) }), { leads: 0, sales: 0, revenue: 0 });
  const r = f?.response;

  return (
    <section className="rounded-3xl border bg-white p-4 sm:p-5 space-y-4" aria-label="Funil por origem">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Filter className="w-5 h-5 text-sky-600" />
          <div>
            <div className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Funil por origem</div>
            <div className="text-sm text-muted-foreground">De onde vêm os leads e quantos viram venda</div>
          </div>
        </div>
        <div className="flex gap-1 rounded-xl bg-slate-100 p-1" role="tablist" aria-label="Período">
          {PERIODS.map((d) => (
            <button key={d} type="button" role="tab" aria-selected={days === d} onClick={() => setDays(d)}
              className={cn("px-3 py-1 rounded-lg text-xs font-bold", days === d ? "bg-white shadow-sm" : "text-muted-foreground")}>
              {d} dias
            </button>
          ))}
        </div>
      </div>

      {!f ? (
        <div className="h-24 rounded-xl bg-slate-50 animate-pulse" />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground border-b">
                  <th className="py-2 pr-3 font-bold">Origem</th>
                  <th className="py-2 px-2 font-bold text-right">Leads</th>
                  <th className="py-2 px-2 font-bold text-right">Orçados</th>
                  <th className="py-2 px-2 font-bold text-right">Vendas</th>
                  <th className="py-2 px-2 font-bold w-40">Conversão</th>
                  <th className="py-2 pl-2 font-bold text-right">Faturado</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const conv = pct(row.sales, row.leads);
                  return (
                    <tr key={row.origin} className="border-b last:border-0">
                      <td className="py-2 pr-3 font-bold">{row.origin}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{row.leads}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{row.quoted}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{row.sales}</td>
                      <td className="py-2 px-2">
                        <div className="flex items-center gap-2" title={`${row.sales} de ${row.leads} leads`}>
                          <div className="h-2 flex-1 rounded-full bg-slate-100 overflow-hidden">
                            <div className="h-full rounded-full bg-sky-600" style={{ width: `${conv}%` }} />
                          </div>
                          <span className="tabular-nums text-xs w-9 text-right">{conv}%</span>
                        </div>
                      </td>
                      <td className="py-2 pl-2 text-right tabular-nums">{brl(Number(row.revenue))}</td>
                    </tr>
                  );
                })}
                {!rows.length && <tr><td colSpan={6} className="py-4 text-center text-muted-foreground">Sem leads no período</td></tr>}
              </tbody>
              {rows.length > 1 && (
                <tfoot>
                  <tr className="font-black">
                    <td className="py-2 pr-3">Total</td>
                    <td className="py-2 px-2 text-right tabular-nums">{total.leads}</td>
                    <td />
                    <td className="py-2 px-2 text-right tabular-nums">{total.sales}</td>
                    <td className="py-2 px-2 text-xs tabular-nums">{pct(total.sales, total.leads)}%</td>
                    <td className="py-2 pl-2 text-right tabular-nums">{brl(total.revenue)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>

          {r && r.turns > 0 && (
            <div className="grid grid-cols-3 gap-3 pt-1">
              <div className="rounded-2xl bg-slate-50 p-3">
                <div className="flex items-center gap-1 text-xs text-muted-foreground"><Timer className="w-3.5 h-3.5" /> Tempo médio de resposta</div>
                <div className="text-xl font-black tabular-nums">{r.median_minutes == null ? "—" : `${String(r.median_minutes).replace(".", ",")} min`}</div>
              </div>
              <div className="rounded-2xl bg-slate-50 p-3">
                <div className="text-xs text-muted-foreground">Respondidas em até 10 min</div>
                <div className="text-xl font-black tabular-nums">{pct(r.within_10_min, r.turns)}%</div>
              </div>
              <div className="rounded-2xl bg-slate-50 p-3">
                <div className="text-xs text-muted-foreground">Ficaram sem resposta</div>
                <div className={cn("text-xl font-black tabular-nums", r.unanswered ? "text-amber-600" : "")}>{r.unanswered}</div>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
