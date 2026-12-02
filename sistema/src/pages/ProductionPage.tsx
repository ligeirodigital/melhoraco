// Fila de produção: pedidos pagos em ordem de pagamento, com a lista de algarismos a cortar por tamanho.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ChevronDown, ChevronUp, ExternalLink, Hammer, PackageCheck, Scissors, Truck } from "lucide-react";
import { toast } from "sonner";
import { MainLayout } from "@/components/MainLayout";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { confirmAction } from "@/lib/confirmAction";
import { toErrorMessage } from "@/lib/reportError";
import { cn } from "@/lib/utils";
import {
  cutList, daysSince, houseNumbers, isOldOrder, NEXT_STAGE, parseProductionItem,
  type ProductionOrder, type ProductionStage,
} from "@/lib/productionQueue";

interface Row extends ProductionOrder {
  production_notes: string | null;
  delivery_address: string | null;
  client: { name: string | null; phone: string | null } | null;
}

const COLUMNS: Array<{ stage: ProductionStage; title: string; icon: typeof Hammer; hint: string }> = [
  { stage: "pendente", title: "A fazer", icon: Scissors, hint: "Pagos, esperando corte" },
  { stage: "em_producao", title: "Em produção", icon: Hammer, hint: "Cliente já foi avisado" },
  { stage: "finalizado", title: "Prontos para entregar", icon: PackageCheck, hint: "Falta entregar" },
];
const KEY = ["production-queue"] as const;

function stageOf(o: ProductionOrder): ProductionStage {
  return o.stage === "em_producao" || o.stage === "finalizado" ? o.stage : "pendente";
}

function OrderCard({ o, onAdvance, busy }: { o: Row; onAdvance: (o: Row) => void; busy: boolean }) {
  const days = daysSince(o.payment_date ?? o.created_at);
  const houses = houseNumbers(o.notes);
  const parsed = o.items.map(parseProductionItem);
  const sizes = [...new Set(parsed.map((p) => p.size).filter(Boolean))];
  const pieces = parsed.flatMap((p) => p.pieces ?? []);
  const loose = parsed.filter((p) => !p.pieces).map((p) => p.label);
  const next = NEXT_STAGE[stageOf(o)];
  return (
    <li className="rounded-2xl border bg-white p-3 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-bold truncate">{o.client?.name?.trim() || "Cliente"}</div>
          <div className="text-xs text-muted-foreground">
            {sizes.length ? `${sizes.join(" e ")} cm · ` : ""}
            {o.payment_date ? `pago em ${new Date(o.payment_date).toLocaleDateString("pt-BR")}` : "pago"}
          </div>
        </div>
        <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-xs font-bold",
          days > 7 ? "bg-red-100 text-red-700" : days > 3 ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-600")}>
          {days === 0 ? "hoje" : `${days} ${days === 1 ? "dia" : "dias"}`}
        </span>
      </div>
      {houses.length > 0 && <div className="text-2xl font-black tracking-wider tabular-nums">{houses.join(" · ")}</div>}
      {pieces.length > 0 && (
        <div className="flex flex-wrap gap-1" aria-label="Peças">
          {pieces.map((c, i) => (
            <span key={i} className="inline-flex h-7 min-w-7 items-center justify-center rounded-lg bg-slate-900 px-1.5 text-sm font-black text-white">{c}</span>
          ))}
        </div>
      )}
      {loose.length > 0 && <div className="text-sm">{loose.join(" · ")}</div>}
      {o.production_notes && <div className="rounded-xl bg-amber-50 p-2 text-xs">{o.production_notes}</div>}
      {o.delivery_address && <div className="text-xs text-muted-foreground line-clamp-2">{o.delivery_address}</div>}
      <div className="flex gap-2 pt-1">
        <Button size="sm" className="flex-1" disabled={busy} onClick={() => onAdvance(o)}>{next.label}</Button>
        <Button size="sm" variant="outline" asChild aria-label="Abrir pedido"><Link to={`/quotes/${o.id}`}><ExternalLink className="w-4 h-4" /></Link></Button>
      </div>
    </li>
  );
}

export default function ProductionPage() {
  const { isAdmin } = useAuth();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [showOld, setShowOld] = useState(false);

  const query = useQuery({
    queryKey: KEY,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("quotes")
        .select("id, stage, payment_date, created_at, notes, production_notes, delivery_address, client:client_id(name, phone), items:quote_items(product_name, quantity)")
        .eq("payment_status", "paid")
        .or("stage.is.null,stage.neq.entregue")
        .order("payment_date", { ascending: true, nullsFirst: false });
      if (error) throw error;
      return (data ?? []) as unknown as Row[];
    },
  });

  const rows = useMemo(() => query.data ?? [], [query.data]);
  const current = useMemo(() => rows.filter((o) => !isOldOrder(o)), [rows]);
  const old = useMemo(() => rows.filter((o) => isOldOrder(o)), [rows]);
  const toCut = useMemo(() => cutList(current.filter((o) => stageOf(o) !== "finalizado")), [current]);

  const advance = async (o: Row) => {
    const next = NEXT_STAGE[stageOf(o)];
    if (next.stage === "entregue" && !(await confirmAction({ title: "Marcar como entregue?", description: "O cliente recebe o aviso de entrega no WhatsApp (se estiver ligado na Automação).", confirmLabel: "Entregue" }))) return;
    setBusy(o.id);
    try {
      const { error } = await supabase.from("quotes").update({ stage: next.stage, updated_at: new Date().toISOString() }).eq("id", o.id);
      if (error) throw error;
      toast.success(next.stage === "em_producao" ? "Em produção" : next.stage === "finalizado" ? "Pronto para entregar" : "Entregue");
      await qc.invalidateQueries({ queryKey: KEY });
    } catch (e) {
      toast.error(toErrorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const closeOld = async () => {
    if (!(await confirmAction({
      title: `Dar baixa em ${old.length} pedidos antigos?`,
      description: "Eles passam para Entregue sem mandar mensagem aos clientes. Use só se já foram entregues.",
      confirmLabel: "Dar baixa",
    }))) return;
    setBusy("old");
    try {
      const { data, error } = await supabase.rpc("production_close_old", { p_ids: old.map((o) => o.id) });
      if (error) throw error;
      toast.success(`${data ?? 0} pedidos marcados como entregues`);
      await qc.invalidateQueries({ queryKey: KEY });
    } catch (e) {
      toast.error(toErrorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <MainLayout>
      <div className="w-full max-w-[1400px] mx-auto space-y-6 pb-24">
        <header className="space-y-1">
          <h1 className="text-3xl font-black tracking-tight">Produção</h1>
          <p className="text-sm text-muted-foreground">Pedidos pagos, do mais antigo para o mais novo. Ao mover para "Em produção" e "Entregue", o cliente recebe o aviso no WhatsApp.</p>
        </header>

        <section className="rounded-3xl border bg-white p-4 sm:p-5 space-y-3" aria-label="Lista de corte">
          <div className="flex items-center gap-2">
            <Scissors className="w-5 h-5 text-primary" />
            <h2 className="font-black">A cortar</h2>
            <span className="text-sm text-muted-foreground">(a fazer e em produção)</span>
          </div>
          {query.isLoading ? <div className="h-16 rounded-2xl bg-slate-50 animate-pulse" /> : toCut.groups.length === 0 && toCut.other.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nada para cortar agora.</p>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {toCut.groups.map((g) => (
                <div key={String(g.size)} className="rounded-2xl bg-slate-50 p-3">
                  <div className="text-sm font-bold mb-2">{g.size ? `${g.size} cm` : "Tamanho não informado"} · {g.total} {g.total === 1 ? "peça" : "peças"}</div>
                  <div className="flex flex-wrap gap-2">
                    {g.pieces.map((p) => (
                      <span key={p.char} className="inline-flex items-baseline gap-1 rounded-xl bg-white border px-2.5 py-1">
                        <span className="text-xl font-black">{p.char}</span>
                        <span className="text-xs text-muted-foreground">×{p.count}</span>
                      </span>
                    ))}
                  </div>
                </div>
              ))}
              {toCut.other.length > 0 && (
                <div className="rounded-2xl bg-amber-50 p-3 text-sm md:col-span-2">
                  <span className="font-bold">Conferir no pedido: </span>{toCut.other.join(" · ")}
                </div>
              )}
            </div>
          )}
        </section>

        <div className="grid gap-4 lg:grid-cols-3">
          {COLUMNS.map((col) => {
            const list = current.filter((o) => stageOf(o) === col.stage);
            return (
              <section key={col.stage} className="rounded-3xl bg-slate-50 p-3 space-y-3" aria-label={col.title}>
                <div className="flex items-center gap-2 px-1">
                  <col.icon className="w-4 h-4" />
                  <h2 className="font-black">{col.title}</h2>
                  <span className="ml-auto rounded-full bg-white px-2 text-sm font-bold">{list.length}</span>
                </div>
                <p className="px-1 text-xs text-muted-foreground">{col.hint}</p>
                {query.isLoading ? <div className="h-24 rounded-2xl bg-white animate-pulse" /> : (
                  <ul className="space-y-2">
                    {list.map((o) => <OrderCard key={o.id} o={o} onAdvance={advance} busy={busy === o.id} />)}
                    {list.length === 0 && <li className="text-sm text-muted-foreground px-1">Nenhum pedido.</li>}
                  </ul>
                )}
              </section>
            );
          })}
        </div>

        {old.length > 0 && (
          <section className="rounded-3xl border bg-white p-4 space-y-3" aria-label="Pedidos antigos sem baixa">
            <div className="flex flex-wrap items-center gap-2">
              <Archive className="w-5 h-5 text-muted-foreground" />
              <h2 className="font-black">{old.length} pedidos pagos há mais de 45 dias sem baixa</h2>
              <div className="ml-auto flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => setShowOld(!showOld)} aria-expanded={showOld}>
                  {showOld ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}<span className="ml-1">{showOld ? "Esconder" : "Ver"}</span>
                </Button>
                {isAdmin && (
                  <Button variant="outline" size="sm" disabled={busy === "old"} onClick={closeOld}>
                    <Truck className="w-4 h-4" /><span className="ml-1">Dar baixa sem avisar</span>
                  </Button>
                )}
              </div>
            </div>
            <p className="text-xs text-muted-foreground">Ficam fora da fila e da lista de corte. Provavelmente já foram entregues e só não mudaram de etapa.</p>
            {showOld && (
              <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {old.map((o) => <OrderCard key={o.id} o={o} onAdvance={advance} busy={busy === o.id} />)}
              </ul>
            )}
          </section>
        )}
      </div>
    </MainLayout>
  );
}
