// Resultados do robô do WhatsApp: funil dos leads, leads por dia, mensagens automáticas e recuperação.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Skeleton } from "@/components/ui/skeleton";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";

interface Dashboard {
  since: string;
  funnel: { leads: number; from_ad: number; opening: number; replied: number; priced: number; closing: number; won: number; revenue: number };
  daily: { day: string; leads: number; priced: number; won: number; revenue: number }[];
  messages: Record<string, number>;
  recovery: { queued: number; sent: number; replied: number; won: number; revenue: number; skipped: number };
}

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "—");

const MESSAGE_LABEL: Record<string, string> = {
  abertura: "Abertura (vídeo + texto)",
  orcamento: "Orçamento na hora",
  followup: "Follow-ups do roteiro",
  duvidas: "Respostas de dúvidas e áudio",
  fechamento: "Fechamento (Pix/cartão)",
  recuperacao: "Recuperação e cobrança",
  outros: "Outras",
};

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-2xl border bg-white p-4">
      <div className="text-xs font-bold text-muted-foreground">{label}</div>
      <div className="text-2xl font-black mt-1 tabular-nums">{value}</div>
      {hint && <div className="text-xs text-muted-foreground mt-0.5">{hint}</div>}
    </div>
  );
}

/** Barra horizontal de uma etapa do funil (uma cor só: é a mesma série medida em etapas). */
function FunnelRow({ label, value, base }: { label: string; value: number; base: number }) {
  const width = base ? Math.max(2, (value / base) * 100) : 0;
  return (
    <div className="grid grid-cols-[150px_1fr_80px] items-center gap-3 text-sm" title={`${label}: ${value} (${pct(value, base)} dos leads)`}>
      <span className="text-muted-foreground truncate">{label}</span>
      <div className="h-6 rounded-md bg-slate-100 overflow-hidden">
        <div className="h-full rounded-r-[4px] bg-emerald-600" style={{ width: `${width}%` }} />
      </div>
      <span className="tabular-nums text-right"><b>{value}</b> <span className="text-muted-foreground">{pct(value, base)}</span></span>
    </div>
  );
}

export function RobotDashboard() {
  const [days, setDays] = useState(7);
  const data = useQuery({
    queryKey: ["whatsapp-dashboard", days],
    refetchInterval: 120_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("whatsapp_dashboard", { p_days: days });
      if (error) throw error;
      return data as unknown as Dashboard;
    },
  });

  if (data.isLoading) return <div className="p-4 space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 w-full" />)}</div>;
  if (data.error || !data.data) return <div className="p-6 text-sm text-destructive">Não foi possível carregar os resultados.</div>;
  const { funnel: f, daily, messages, recovery: r } = data.data;
  const maxDay = Math.max(1, ...daily.map((d) => d.leads));

  return (
    <div className="p-4 md:p-6 space-y-8 overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-black text-xl">Resultados do robô</h2>
        <div className="flex gap-1 rounded-2xl bg-slate-100 p-1" role="group" aria-label="Período">
          {[7, 14, 30].map((d) => (
            <button key={d} type="button" onClick={() => setDays(d)}
              className={cn("px-3 py-1 rounded-xl text-sm font-bold", days === d ? "bg-white shadow-sm" : "text-muted-foreground")}>
              {d} dias
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Tile label="Leads no WhatsApp" value={String(f.leads)} hint={`${f.from_ad} vieram de anúncio`} />
        <Tile label="Receberam orçamento" value={String(f.priced)} hint={`${pct(f.priced, f.leads)} dos leads`} />
        <Tile label="Viraram pedido" value={String(f.won)} hint={`conversão ${pct(f.won, f.leads)} · meta 6%`} />
        <Tile label="Vendido pelos leads" value={brl(f.revenue)} hint="pedidos aprovados" />
      </div>

      <section className="space-y-3">
        <h3 className="font-black">Funil</h3>
        <div className="rounded-2xl border bg-white p-4 space-y-2">
          <FunnelRow label="Leads" value={f.leads} base={f.leads} />
          <FunnelRow label="Receberam abertura" value={f.opening} base={f.leads} />
          <FunnelRow label="Responderam" value={f.replied} base={f.leads} />
          <FunnelRow label="Receberam orçamento" value={f.priced} base={f.leads} />
          <FunnelRow label="Fechamento enviado" value={f.closing} base={f.leads} />
          <FunnelRow label="Viraram pedido" value={f.won} base={f.leads} />
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="font-black">Leads por dia</h3>
        <div className="rounded-2xl border bg-white p-4">
          <div className="flex items-end gap-1 h-32" role="img" aria-label="Leads por dia">
            {daily.map((d) => (
              <div key={d.day} className="flex-1 flex flex-col items-center justify-end h-full group"
                title={`${format(parseISO(d.day), "dd/MM", { locale: ptBR })}: ${d.leads} leads, ${d.priced} com orçamento, ${d.won} pedidos`}>
                <span className="text-[10px] tabular-nums text-muted-foreground mb-0.5">{d.leads || ""}</span>
                <div className="w-full max-w-8 rounded-t-[4px] bg-emerald-600 group-hover:bg-emerald-700" style={{ height: `${(d.leads / maxDay) * 100}%`, minHeight: d.leads ? 3 : 0 }} />
              </div>
            ))}
          </div>
          <div className="flex gap-1 mt-1 border-t pt-1">
            {daily.map((d) => (
              <span key={d.day} className="flex-1 text-center text-[10px] text-muted-foreground">{format(parseISO(d.day), "dd/MM")}</span>
            ))}
          </div>
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer text-muted-foreground">Ver tabela</summary>
            <table className="w-full mt-2 text-sm">
              <thead className="text-xs text-muted-foreground"><tr><th className="text-left py-1">Dia</th><th className="text-right">Leads</th><th className="text-right">Orçamento</th><th className="text-right">Pedidos</th><th className="text-right">Vendido</th></tr></thead>
              <tbody className="tabular-nums">
                {[...daily].reverse().map((d) => (
                  <tr key={d.day} className="border-t">
                    <td className="py-1">{format(parseISO(d.day), "EEE dd/MM", { locale: ptBR })}</td>
                    <td className="text-right">{d.leads}</td><td className="text-right">{d.priced}</td><td className="text-right">{d.won}</td><td className="text-right">{brl(d.revenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </div>
      </section>

      <div className="grid md:grid-cols-2 gap-6">
        <section className="space-y-3">
          <h3 className="font-black">Mensagens que o robô mandou</h3>
          <ul className="rounded-2xl border bg-white divide-y text-sm">
            {Object.keys(MESSAGE_LABEL).filter((k) => messages[k]).map((k) => (
              <li key={k} className="flex justify-between px-4 py-2"><span>{MESSAGE_LABEL[k]}</span><b className="tabular-nums">{messages[k]}</b></li>
            ))}
            {!Object.keys(messages).length && <li className="px-4 py-2 text-muted-foreground">Nenhuma no período.</li>}
          </ul>
        </section>

        <section className="space-y-3">
          <h3 className="font-black">Recuperação de vendas</h3>
          <div className="grid grid-cols-2 gap-3">
            <Tile label="Enviadas" value={String(r.sent)} hint={`${r.queued} na fila`} />
            <Tile label="Responderam" value={String(r.replied)} hint={pct(r.replied, r.sent)} />
            <Tile label="Viraram pedido" value={String(r.won)} hint={pct(r.won, r.sent)} />
            <Tile label="Recuperado" value={brl(r.revenue)} />
          </div>
        </section>
      </div>
    </div>
  );
}
