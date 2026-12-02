// Painel de saúde (só admin): uma linha por parte do sistema que pode parar sem ninguém perceber.
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, HeartPulse, RefreshCw, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";

type HealthStatus = "ok" | "atencao" | "erro";
interface HealthCheck { key: string; label: string; status: HealthStatus; detail: string; action?: string | null }
interface Health { checked_at: string; checks: HealthCheck[] }

const STATUS = {
  ok: { icon: CheckCircle2, text: "text-emerald-700", bg: "bg-emerald-50", label: "OK" },
  atencao: { icon: AlertTriangle, text: "text-amber-700", bg: "bg-amber-50", label: "Atenção" },
  erro: { icon: XCircle, text: "text-red-700", bg: "bg-red-50", label: "Problema" },
} as const;

export function SystemHealthCard() {
  const [open, setOpen] = useState(false);
  const health = useQuery({
    queryKey: ["system-health"],
    retry: false,
    refetchInterval: 5 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("system_health");
      if (error) throw error;
      return data as unknown as Health;
    },
  });
  if (health.error) return null; // não é admin
  const h = health.data;
  if (!h) return <div className="h-14 rounded-3xl border bg-white animate-pulse" />;

  const problems = h.checks.filter((c) => c.status !== "ok");
  const worst: HealthStatus = problems.some((c) => c.status === "erro") ? "erro" : problems.length ? "atencao" : "ok";
  const W = STATUS[worst];
  const time = new Date(h.checked_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const shown = open ? h.checks : problems;

  return (
    <section className="rounded-3xl border bg-white p-4 space-y-3" aria-label="Saúde do sistema">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <HeartPulse className={cn("w-5 h-5 shrink-0", W.text)} />
          <div className="min-w-0">
            <div className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Saúde do sistema</div>
            <div className={cn("text-sm font-semibold", W.text)}>
              {worst === "ok" ? "Tudo funcionando" : `${problems.length} ${problems.length === 1 ? "ponto precisa" : "pontos precisam"} de atenção`}
              <span className="font-normal text-muted-foreground"> · conferido às {time}</span>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <Button variant="ghost" size="icon" aria-label="Conferir de novo" onClick={() => health.refetch()} disabled={health.isFetching}>
            <RefreshCw className={cn("w-4 h-4", health.isFetching && "animate-spin")} />
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setOpen(!open)} aria-expanded={open}>
            {open ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            <span className="ml-1">{open ? "Menos" : "Ver tudo"}</span>
          </Button>
        </div>
      </div>

      {shown.length > 0 && (
        <ul className="space-y-1.5">
          {shown.map((c) => {
            const S = STATUS[c.status];
            return (
              <li key={c.key} className={cn("flex items-start gap-2 rounded-2xl p-2.5 text-sm", S.bg)}>
                <S.icon className={cn("w-4 h-4 mt-0.5 shrink-0", S.text)} aria-label={S.label} />
                <div className="flex-1 min-w-0">
                  <div className="font-semibold">{c.label}</div>
                  <div className="text-muted-foreground">{c.detail}</div>
                </div>
                {c.action === "conexao" && (
                  <Button asChild size="sm" variant="outline" className="shrink-0">
                    <Link to="/whatsapp?tab=conexao">Reconectar</Link>
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
