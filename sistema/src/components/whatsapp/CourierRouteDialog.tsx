/**
 * "Enviar entregas" para o motoboy (passo 4 da logística/motoboy):
 * seleção de pedidos prontos → gera/reaproveita o /entrega/<token> de cada
 * um → prévia editável da mensagem única da rota → envio só após confirmação
 * (nesta conversa ou wa.me para o número do motoboy) → atalho opcional
 * "Lançar custo da rota". Nada é enviado nem lançado automaticamente.
 */
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowDown, ArrowUp, ExternalLink, Loader2, Search, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { appUrl } from "@/lib/appUrl";
import { saveExpense } from "@/lib/cloudStore";
import {
  addressIssues,
  buildRouteMessage,
  isReadyForDelivery,
  moveStop,
  orderStops,
  splitRouteCost,
  STORE_ORIGIN,
  type CourierLike,
  type RouteStop,
} from "@/lib/courierRoute";
import { phoneWithCountry, type DeliveryLink } from "@/lib/deliveryLink";
import { buildLogisticsDescription, LOGISTICS_CATEGORY } from "@/lib/logisticsExpense";
import { reportError, toErrorMessage } from "@/lib/reportError";
import { cn } from "@/lib/utils";

interface ReadyQuote {
  id: string;
  client_id: string;
  delivery_address: string | null;
  delivery_type: string | null;
  status: string;
  delivery_confirmed_at: string | null;
  remaining_balance: number | null;
  approved_at: string | null;
  created_at: string;
}

interface ClientRow {
  id: string;
  name: string;
  address: string | null;
  address_number: string | null;
  address_complement: string | null;
  cep: string | null;
}

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const parseMoney = (v: string) => Number(v.replace(/\./g, "").replace(",", ".")) || 0;

function composeAddress(quote: ReadyQuote, client?: ClientRow): string {
  if (quote.delivery_address?.trim()) return quote.delivery_address.trim();
  if (!client) return "";
  return [
    [client.address, client.address_number].filter(Boolean).join(", "),
    client.address_complement,
    client.cep ? `CEP ${client.cep}` : null,
  ]
    .filter(Boolean)
    .join(" - ");
}

type Step = "select" | "preview" | "cost";

export function CourierRouteDialog({
  open,
  onOpenChange,
  courier,
  canSendHere,
  onSendHere,
  userId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  courier: CourierLike;
  /** Janela/canal da conversa aberta permite enviar por aqui agora. */
  canSendHere: boolean;
  onSendHere: (text: string) => Promise<void>;
  userId: string | null;
}) {
  const queryClient = useQueryClient();
  const [step, setStep] = useState<Step>("select");
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [stops, setStops] = useState<RouteStop[]>([]);
  const [message, setMessage] = useState("");
  const [edited, setEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [totalCost, setTotalCost] = useState("");
  const [costs, setCosts] = useState<Record<string, string>>({});

  const ready = useQuery({
    queryKey: ["courier-ready-quotes"],
    enabled: open,
    queryFn: async () => {
      const [quotesRes, clientsRes] = await Promise.all([
        supabase
          .from("quotes")
          .select("id, client_id, delivery_address, delivery_type, status, delivery_confirmed_at, remaining_balance, approved_at, created_at")
          .eq("status", "aprovado")
          .is("delivery_confirmed_at", null)
          .order("approved_at", { ascending: false, nullsFirst: false })
          .limit(200),
        supabase.from("clients").select("id, name, address, address_number, address_complement, cep"),
      ]);
      if (quotesRes.error) throw quotesRes.error;
      if (clientsRes.error) throw clientsRes.error;
      const clientsById = new Map((clientsRes.data ?? []).map((c) => [c.id, c as ClientRow]));
      return ((quotesRes.data ?? []) as ReadyQuote[])
        .filter(isReadyForDelivery)
        .map((q) => ({
          quote: q,
          client: clientsById.get(q.client_id),
          address: composeAddress(q, clientsById.get(q.client_id)),
        }));
    },
  });

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (ready.data ?? []).filter(
      ({ client, address }) =>
        !term ||
        (client?.name ?? "").toLowerCase().includes(term) ||
        address.toLowerCase().includes(term),
    );
  }, [ready.data, search]);

  const reset = () => {
    setStep("select");
    setSearch("");
    setSelectedIds([]);
    setStops([]);
    setMessage("");
    setEdited(false);
    setTotalCost("");
    setCosts({});
  };

  const close = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  const toggle = (quoteId: string) =>
    setSelectedIds((ids) => (ids.includes(quoteId) ? ids.filter((i) => i !== quoteId) : [...ids, quoteId]));

  /** Gera/reaproveita o link de cada pedido e monta a prévia (nada é enviado). */
  const buildPreview = async () => {
    const chosen = selectedIds
      .map((id) => (ready.data ?? []).find((r) => r.quote.id === id))
      .filter(Boolean) as NonNullable<typeof ready.data>;
    if (!chosen.length) return;
    setBusy(true);
    try {
      const built: RouteStop[] = [];
      for (const { quote, client, address } of chosen) {
        const { data: link, error } = await supabase.rpc("ensure_delivery_link", { p_quote: quote.id });
        const token = (link as { token?: string } | null)?.token;
        if (error || !token) throw new Error(error?.message ?? "sem token");
        const { data: info, error: infoErr } = await supabase.rpc("public_delivery_link", { p_token: token });
        const d = info as unknown as DeliveryLink | null;
        if (infoErr || !d || d.status !== "ok") throw new Error(infoErr?.message ?? "link indisponível");
        built.push({
          quoteId: quote.id,
          clientId: quote.client_id,
          clientName: d.client_name || client?.name || "Cliente",
          address: d.address || address,
          amount: d.paid ? 0 : Number(d.amount) || 0,
          link: `${appUrl()}/entrega/${token}`,
        });
      }
      // Sem coordenadas no cadastro: ordem de seleção, reordenável na prévia.
      const ordered = orderStops(built);
      setStops(ordered);
      setMessage(buildRouteMessage(ordered));
      setEdited(false);
      setStep("preview");
    } catch (err) {
      reportError(err, { scope: "whatsapp/courier-route/build", fallbackMessage: "Não foi possível gerar os links das entregas" });
    } finally {
      setBusy(false);
    }
  };

  const reorder = (index: number, delta: -1 | 1) => {
    const next = moveStop(stops, index, delta);
    setStops(next);
    if (!edited) setMessage(buildRouteMessage(next));
  };

  const goToCost = () => {
    setCosts(Object.fromEntries(stops.map((s) => [s.quoteId, ""])));
    setStep("cost");
  };

  const sendHere = async () => {
    if (!message.trim()) return;
    setBusy(true);
    try {
      await onSendHere(message);
      toast.success(`Rota enviada para ${courier.name}`);
      goToCost();
    } catch (err) {
      toast.error(toErrorMessage(err, "Não foi possível enviar a rota"));
    } finally {
      setBusy(false);
    }
  };

  const courierWa = phoneWithCountry(courier.phone);
  const openWaMe = () => {
    if (!courierWa || !message.trim()) return;
    window.open(`https://wa.me/${courierWa}?text=${encodeURIComponent(message)}`, "_blank", "noreferrer");
    // O envio em si é manual no WhatsApp; o atalho de custo fica disponível.
    goToCost();
  };

  const applySplit = () => {
    const parts = splitRouteCost(parseMoney(totalCost), stops.length);
    setCosts(Object.fromEntries(stops.map((s, i) => [s.quoteId, parts[i] ? String(parts[i]).replace(".", ",") : ""])));
  };

  /** Lança uma despesa de logística por parada com valor > 0 (passo 3). */
  const saveCosts = async () => {
    if (!userId) return toast.error("Faça login novamente");
    const entries = stops
      .map((s) => ({ stop: s, amount: parseMoney(costs[s.quoteId] ?? "") }))
      .filter((e) => e.amount > 0);
    if (!entries.length) return toast.error("Informe o valor de pelo menos uma parada (ou pule esta etapa).");
    setBusy(true);
    try {
      for (const { stop, amount } of entries) {
        await saveExpense({
          user_id: userId,
          category: LOGISTICS_CATEGORY,
          description: buildLogisticsDescription(stop.clientName, "motoboy"),
          amount,
          expense_date: new Date().toISOString(),
          is_fixed: false,
          client_id: stop.clientId,
          quote_id: stop.quoteId,
          delivery_method: "motoboy",
          courier_id: courier.id,
        });
      }
      await queryClient.invalidateQueries({ queryKey: ["expenses"] });
      toast.success(entries.length === 1 ? "Custo da entrega lançado" : `Custo lançado em ${entries.length} pedidos`);
      close(false);
    } catch (err) {
      reportError(err, { scope: "whatsapp/courier-route/cost", fallbackMessage: "Não foi possível lançar o custo da rota" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-2xl rounded-3xl p-5 sm:p-8 max-h-[90vh] overflow-y-auto w-[calc(100vw-1.5rem)]">
        <DialogHeader>
          <DialogTitle className="text-xl sm:text-2xl font-black tracking-tight">
            🛵 Enviar entregas — {courier.name}
          </DialogTitle>
        </DialogHeader>

        {step === "select" && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Pedidos aprovados de entrega ainda não entregues. Marque os que vão nesta rota
              (saída: {STORE_ORIGIN}); a ordem é a de seleção e dá para ajustar na prévia.
            </p>
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input className="pl-9" placeholder="Buscar cliente ou endereço" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div className="max-h-[45vh] overflow-y-auto divide-y rounded-2xl border">
              {ready.isLoading ? (
                <div className="p-6 text-sm text-muted-foreground flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" /> Carregando pedidos…
                </div>
              ) : ready.error ? (
                <div className="p-6 text-sm text-destructive">Não foi possível carregar os pedidos.</div>
              ) : !visible.length ? (
                <div className="p-6 text-sm text-muted-foreground">Nenhum pedido pronto para entrega.</div>
              ) : (
                visible.map(({ quote, client, address }) => {
                  const issues = addressIssues(address);
                  const balance = Number(quote.remaining_balance) || 0;
                  const checked = selectedIds.includes(quote.id);
                  return (
                    <label key={quote.id} className={cn("flex gap-3 items-start px-4 py-3 cursor-pointer hover:bg-slate-50", checked && "bg-emerald-50/60")}>
                      <Checkbox checked={checked} onCheckedChange={() => toggle(quote.id)} className="mt-1" aria-label={`Selecionar pedido de ${client?.name ?? "cliente"}`} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2">
                          <span className="font-bold truncate">{client?.name || "Cliente"}</span>
                          <span className={cn("text-xs font-black shrink-0", balance > 0 ? "text-amber-700" : "text-emerald-700")}>
                            {balance > 0 ? `Receber ${brl(balance)}` : "Já pago"}
                          </span>
                        </span>
                        <span className="block text-sm text-muted-foreground">{address || "Sem endereço no pedido"}</span>
                        {issues.length > 0 && (
                          <span className="mt-1 flex items-center gap-1 text-xs font-bold text-amber-600">
                            <AlertTriangle className="w-3.5 h-3.5" /> Endereço incompleto: {issues.join(", ")}
                          </span>
                        )}
                      </span>
                    </label>
                  );
                })
              )}
            </div>
          </div>
        )}

        {step === "preview" && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Confira a ordem e a mensagem. Nada foi enviado ainda.
            </p>
            <ol className="divide-y rounded-2xl border">
              {stops.map((stop, i) => (
                <li key={stop.quoteId} className="flex items-center gap-2 px-3 py-2">
                  <span className="font-black w-6 text-center">{i + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-bold truncate">{stop.clientName}</span>
                    <span className="block text-xs text-muted-foreground truncate">{stop.address}</span>
                  </span>
                  <span className={cn("text-xs font-black shrink-0", stop.amount > 0 ? "text-amber-700" : "text-emerald-700")}>
                    {stop.amount > 0 ? brl(stop.amount) : "Já pago"}
                  </span>
                  <Button type="button" variant="ghost" size="icon" aria-label="Subir parada" disabled={i === 0} onClick={() => reorder(i, -1)}>
                    <ArrowUp className="w-4 h-4" />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" aria-label="Descer parada" disabled={i === stops.length - 1} onClick={() => reorder(i, 1)}>
                    <ArrowDown className="w-4 h-4" />
                  </Button>
                </li>
              ))}
            </ol>
            {stops.length > 10 && (
              <p className="flex items-start gap-1.5 text-xs font-bold text-amber-600">
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                Rota com mais de 10 paradas: o link do Maps foi dividido em partes na mensagem.
              </p>
            )}
            <Textarea
              rows={12}
              value={message}
              onChange={(e) => {
                setMessage(e.target.value);
                setEdited(true);
              }}
              className="text-base md:text-sm font-mono"
              aria-label="Mensagem da rota (editável)"
            />
            {edited && (
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>Mensagem editada: reordenar não sobrescreve o texto.</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setMessage(buildRouteMessage(stops));
                    setEdited(false);
                  }}
                >
                  Regenerar mensagem
                </Button>
              </div>
            )}
            {!canSendHere && (
              <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
                A janela desta conversa não permite enviar por aqui agora; use o botão do WhatsApp
                para abrir a conversa do motoboy com a mensagem pronta.
              </p>
            )}
          </div>
        )}

        {step === "cost" && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Quer lançar o custo desta rota? Informe o total e divida igualmente, ou o valor de
              cada parada. Vira despesa de logística (Motoboy · {courier.name}) em cada pedido e
              entra na coluna Taxa de entrega do Lucro real. Nada é lançado sem você confirmar.
            </p>
            <div className="flex gap-2">
              <Input
                inputMode="decimal"
                placeholder="Valor total da rota (R$)"
                value={totalCost}
                onChange={(e) => setTotalCost(e.target.value)}
                aria-label="Valor total da rota"
              />
              <Button type="button" variant="outline" onClick={applySplit} disabled={!parseMoney(totalCost)}>
                Dividir igualmente
              </Button>
            </div>
            <div className="divide-y rounded-2xl border">
              {stops.map((stop, i) => (
                <div key={stop.quoteId} className="flex items-center gap-3 px-4 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block font-bold truncate">{i + 1}. {stop.clientName}</span>
                    <span className="block text-xs text-muted-foreground truncate">{stop.address}</span>
                  </span>
                  <Input
                    inputMode="decimal"
                    placeholder="0,00"
                    className="w-28 text-right"
                    value={costs[stop.quoteId] ?? ""}
                    onChange={(e) => setCosts((c) => ({ ...c, [stop.quoteId]: e.target.value }))}
                    aria-label={`Custo da parada ${i + 1} (${stop.clientName})`}
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        <DialogFooter className="gap-2 flex-wrap">
          {step === "select" && (
            <>
              <Button type="button" variant="outline" onClick={() => close(false)}>Cancelar</Button>
              <Button type="button" disabled={!selectedIds.length || busy} onClick={buildPreview}>
                {busy ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : null}
                Montar rota ({selectedIds.length} {selectedIds.length === 1 ? "parada" : "paradas"})
              </Button>
            </>
          )}
          {step === "preview" && (
            <>
              <Button type="button" variant="outline" onClick={() => setStep("select")} disabled={busy}>Voltar</Button>
              <Button type="button" variant="outline" onClick={openWaMe} disabled={busy || !courierWa || !message.trim()}>
                <ExternalLink className="w-4 h-4 mr-1" /> Abrir no WhatsApp
              </Button>
              <Button type="button" onClick={sendHere} disabled={busy || !canSendHere || !message.trim()}>
                {busy ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : <Send className="w-4 h-4 mr-1" />}
                Enviar nesta conversa
              </Button>
            </>
          )}
          {step === "cost" && (
            <>
              <Button type="button" variant="outline" onClick={() => close(false)} disabled={busy}>Pular</Button>
              <Button type="button" onClick={saveCosts} disabled={busy}>
                {busy ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : null}
                Lançar custo da rota
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
