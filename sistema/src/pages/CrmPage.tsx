// CRM: quadro Kanban dos orçamentos pelas etapas do atendimento. O robô do WhatsApp move os cartões
// sozinho (lead novo, orçamento enviado, pago, entregue, recusado); aqui dá para arrastar ou mover pelo menu.
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ExternalLink, MessageCircle, Search } from "lucide-react";
import { toast } from "sonner";
import { MainLayout } from "@/components/MainLayout";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { SalesGoalCard } from "@/components/SalesGoalCard";
import { supabase } from "@/integrations/supabase/client";
import { fetchPipelineStages, updateQuoteStage, updateQuoteStatus } from "@/lib/cloudStore";
import { columnFor, daysIdle, isOnBoard, STAGES } from "@/lib/crmBoard";
import { calcQuoteTotal, resolveItemName } from "@/lib/quoteCalculations";
import { reportError } from "@/lib/reportError";
import { cn } from "@/lib/utils";

interface CrmQuote {
  id: string;
  status: string | null;
  payment_status: string | null;
  stage: string | null;
  pipeline_stage_id: string | null;
  created_at: string;
  updated_at: string | null;
  source: string | null;
  lead_origin: string | null;
  delivery_fee: number | null;
  installation_fee: number | null;
  free_shipping: boolean | null;
  discount_type: string | null;
  discount_amount: number | null;
  down_payment: number | null;
  remaining_balance: number | null;
  client: { name: string; phone: string | null } | null;
  quote_items: { product_name: string | null; quantity: number | null; unit_price: number | null }[];
}

const QUOTES_KEY = ["crm-quotes"] as const;
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const waDigits = (p: string | null) => {
  const d = (p ?? "").replace(/\D/g, "");
  return d.length < 10 ? null : d.startsWith("55") ? d : `55${d}`;
};

function itemsSummary(q: CrmQuote): string {
  const digits = q.quote_items.reduce((n, i) => n + (i.quantity ?? 1), 0);
  if (!q.quote_items.length) return "Sem itens";
  const first = resolveItemName(q.quote_items[0]).replace(/\s*\(.*\)$/, "");
  return q.quote_items.length > 1 && q.quote_items.every((i) => resolveItemName(i).startsWith(first)) ? `${digits}× ${first}` : `${first}${q.quote_items.length > 1 ? " e outros" : ""}`;
}

export default function CrmPage() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const stages = useQuery({ queryKey: ["pipeline-stages"], queryFn: fetchPipelineStages });
  const quotes = useQuery({
    queryKey: QUOTES_KEY,
    refetchInterval: 60_000,
    queryFn: async () => {
      const since = new Date(Date.now() - 120 * 86_400_000).toISOString();
      const { data, error } = await supabase
        .from("quotes")
        .select("id, status, payment_status, stage, pipeline_stage_id, created_at, updated_at, source, lead_origin, delivery_fee, installation_fee, free_shipping, discount_type, discount_amount, down_payment, remaining_balance, client:clients(name, phone), quote_items(product_name, quantity, unit_price)")
        .gte("created_at", since)
        .order("updated_at", { ascending: false })
        .limit(400);
      if (error) throw error;
      return (data ?? []) as unknown as CrmQuote[];
    },
  });

  const stageIdByName = useMemo(() => Object.fromEntries((stages.data ?? []).map((s) => [s.name, s.id])), [stages.data]);

  const columns = useMemo(() => {
    const term = search.trim().toLowerCase();
    const byStage = new Map<string, CrmQuote[]>();
    for (const q of quotes.data ?? []) {
      if (!isOnBoard(q)) continue;
      if (term && !(q.client?.name ?? "").toLowerCase().includes(term) && !(q.client?.phone ?? "").includes(term)) continue;
      const col = columnFor(q, stageIdByName);
      if (!col) continue;
      byStage.set(col, [...(byStage.get(col) ?? []), q]);
    }
    return byStage;
  }, [quotes.data, stageIdByName, search]);

  const move = async (quote: CrmQuote, stageId: string) => {
    if (columnFor(quote, stageIdByName) === stageId) return;
    const target = stages.data?.find((s) => s.id === stageId);
    queryClient.setQueryData<CrmQuote[]>(QUOTES_KEY, (list) => list?.map((q) => (q.id === quote.id ? { ...q, pipeline_stage_id: stageId } : q)));
    try {
      await updateQuoteStage(quote.id, stageId);
      // Perdido = orçamento recusado (o robô para de mandar follow-up); sair de Perdido reabre.
      if (target?.name === STAGES.perdido && quote.status === "pendente") await updateQuoteStatus(quote.id, "recusado");
      else if (target?.name !== STAGES.perdido && quote.status === "recusado") await updateQuoteStatus(quote.id, "pendente");
      toast.success(`${quote.client?.name ?? "Cartão"} → ${target?.name}`);
    } catch (e) {
      reportError(e, { scope: "crm/move" });
    } finally {
      queryClient.invalidateQueries({ queryKey: QUOTES_KEY });
    }
  };

  const loading = stages.isLoading || quotes.isLoading;

  return (
    <MainLayout>
      <div className="flex flex-col gap-4 h-[calc(100dvh-7rem)] md:h-[calc(100dvh-4rem)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-black">CRM</h1>
            <p className="text-sm text-muted-foreground">Arraste os cartões entre as etapas. O robô do WhatsApp também move: lead novo, orçamento enviado, pago, entregue e recusado.</p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input className="pl-9" placeholder="Buscar cliente ou telefone" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        </div>

        <SalesGoalCard />

        {loading ? (
          <div className="flex gap-3 overflow-hidden">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-96 w-72 shrink-0" />)}</div>
        ) : quotes.error || stages.error ? (
          <div className="p-6 text-sm text-destructive">Não foi possível carregar o CRM.</div>
        ) : (
          <div className="flex-1 flex gap-3 overflow-x-auto pb-2 snap-x">
            {(stages.data ?? []).map((stage) => {
              const cards = columns.get(stage.id) ?? [];
              const total = cards.reduce((sum, q) => sum + calcQuoteTotal({ ...q, items: q.quote_items }), 0);
              return (
                <section
                  key={stage.id}
                  aria-label={stage.name}
                  className={cn("w-72 shrink-0 snap-start flex flex-col rounded-2xl bg-slate-100/80 border", over === stage.id && "ring-2 ring-emerald-500")}
                  onDragOver={(e) => { e.preventDefault(); setOver(stage.id); }}
                  onDragLeave={() => setOver((o) => (o === stage.id ? null : o))}
                  onDrop={(e) => {
                    e.preventDefault();
                    setOver(null);
                    const q = quotes.data?.find((x) => x.id === e.dataTransfer.getData("text/plain"));
                    if (q) move(q, stage.id);
                  }}
                >
                  <header className="px-3 py-2.5 border-b">
                    <div className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: stage.color ?? "#94a3b8" }} />
                      <h2 className="font-black text-sm truncate">{stage.name}</h2>
                      <span className="ml-auto text-xs font-bold rounded-full bg-white px-2 py-0.5 tabular-nums">{cards.length}</span>
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5 tabular-nums">{brl(total)}</div>
                  </header>
                  <ul className="flex-1 overflow-y-auto p-2 space-y-2">
                    {cards.map((q) => {
                      const value = calcQuoteTotal({ ...q, items: q.quote_items });
                      const phone = waDigits(q.client?.phone ?? null);
                      const idle = daysIdle(q.updated_at, q.created_at);
                      return (
                        <li
                          key={q.id}
                          draggable
                          onDragStart={(e) => { e.dataTransfer.setData("text/plain", q.id); setDragging(q.id); }}
                          onDragEnd={() => setDragging(null)}
                          className={cn("rounded-xl bg-white border p-3 shadow-sm cursor-grab active:cursor-grabbing space-y-1.5", dragging === q.id && "opacity-50")}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="font-bold text-sm leading-tight">{q.client?.name ?? "Sem nome"}</span>
                            <span className="font-black text-sm tabular-nums shrink-0">{value ? brl(value) : "—"}</span>
                          </div>
                          <div className="text-xs text-muted-foreground truncate">{itemsSummary(q)}</div>
                          <div className="flex flex-wrap gap-1 text-[10px] font-bold">
                            {q.lead_origin === "Meta Ads" && <span className="rounded bg-blue-50 text-blue-700 px-1.5 py-0.5">Anúncio</span>}
                            {q.source === "whatsapp" && <span className="rounded bg-emerald-50 text-emerald-700 px-1.5 py-0.5">Robô</span>}
                            {q.payment_status === "paid" && <span className="rounded bg-emerald-100 text-emerald-800 px-1.5 py-0.5">Pago</span>}
                            {idle >= 2 && <span className={cn("rounded px-1.5 py-0.5", idle >= 5 ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-700")}>{idle}d parado</span>}
                          </div>
                          <div className="flex items-center gap-1 pt-1">
                            <Link to={`/quotes/${q.id}`} className="inline-flex items-center gap-1 text-xs font-bold text-slate-600 hover:text-slate-900 px-1.5 py-1 rounded hover:bg-slate-100">
                              <ExternalLink className="w-3.5 h-3.5" /> Abrir
                            </Link>
                            {phone && (
                              <Link to={`/whatsapp?phone=${phone}`} className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 px-1.5 py-1 rounded hover:bg-emerald-50">
                                <MessageCircle className="w-3.5 h-3.5" /> Conversa
                              </Link>
                            )}
                            <select
                              aria-label={`Mover ${q.client?.name ?? "cartão"} para`}
                              className="ml-auto text-xs border rounded px-1 py-1 bg-white max-w-[7rem]"
                              value={stage.id}
                              onChange={(e) => move(q, e.target.value)}
                            >
                              {(stages.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                            </select>
                          </div>
                        </li>
                      );
                    })}
                    {!cards.length && <li className="text-xs text-muted-foreground text-center py-6">Arraste um cartão para cá</li>}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </MainLayout>
  );
}
