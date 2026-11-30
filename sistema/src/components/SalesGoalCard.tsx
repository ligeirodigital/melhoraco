// Barra da meta do mês (definida na aba Automação do WhatsApp) com o resumo de hoje.
import { useQuery } from "@tanstack/react-query";
import { Target } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { goalProgress, type GoalSummary } from "@/lib/salesGoal";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });

export function SalesGoalCard() {
  const summary = useQuery({
    queryKey: ["sales-goal-summary"],
    refetchInterval: 120_000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("sales_goal_summary");
      if (error) throw error;
      return data as unknown as GoalSummary;
    },
  });
  if (!summary.data) return null; // sem permissão ou carregando: não mostra nada
  const s = summary.data;
  const p = goalProgress(s);
  if (!p.goal) return null;
  return (
    <section className="rounded-3xl border bg-white p-4 sm:p-5 space-y-3" aria-label="Meta do mês">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="flex items-center gap-2">
          <Target className="w-5 h-5 text-emerald-600" />
          <div>
            <div className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Meta do mês</div>
            <div className="text-2xl font-black tabular-nums">
              {brl(p.revenue)} <span className="text-base text-muted-foreground font-bold">de {brl(p.goal)}</span>
            </div>
          </div>
        </div>
        <div className="text-sm text-right">
          {p.done ? (
            <span className="font-black text-emerald-700">Meta batida 🎉</span>
          ) : (
            <>
              <div className="font-black tabular-nums">Faltam {brl(p.missing)}</div>
              <div className="text-xs text-muted-foreground tabular-nums">
                {brl(p.perDay)}/dia nos {s.days_left} {s.days_left === 1 ? "dia que resta" : "dias que restam"}
              </div>
            </>
          )}
        </div>
      </div>
      <div className="h-3 rounded-full bg-slate-100 overflow-hidden" role="progressbar" aria-valuenow={Math.round(p.pct)} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${p.pct}%` }} />
      </div>
      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
        {([
          ["Vendas no mês", String(s.month_sales)],
          ["Hoje: leads", String(s.today_leads)],
          ["Hoje: orçamentos", String(s.today_quotes)],
          ["Hoje: vendas", `${s.today_sales} · ${brl(Number(s.today_revenue))}`],
        ] as const).map(([label, value]) => (
          <div key={label} className="rounded-xl bg-slate-50 px-3 py-2">
            <dt className="text-[11px] text-muted-foreground">{label}</dt>
            <dd className="font-black tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
