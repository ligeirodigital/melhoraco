// Orçamento do cliente dentro da conversa do WhatsApp: ver itens/total/status e fechar sem sair da tela
// (aprovar, mandar o Pix ou o link de pagamento do cartão, abrir ou criar orçamento já preenchido).
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { CheckCircle2, CreditCard, ExternalLink, FileText, Loader2, Plus, QrCode, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { updateQuoteStatus } from "@/lib/cloudStore";
import { createPaymentLink } from "@/lib/payments";
import { REMAINING_METHOD_LABEL } from "@/lib/quotePayments";
import { calcQuoteTotal, resolveItemName } from "@/lib/quoteCalculations";
import { reportError, toErrorMessage } from "@/lib/reportError";
import { formatWaPhone } from "@/lib/whatsappInbox";
import { balanceLinkMessage, brlShort as brl, cardClosingMessage, pixLinkClosingMessage } from "@/lib/whatsappClosing";
import { cn } from "@/lib/utils";


interface PanelQuote {
  id: string;
  status: string | null;
  payment_status: string | null;
  created_at: string;
  delivery_fee: number | null;
  installation_fee: number | null;
  free_shipping: boolean | null;
  discount_type: string | null;
  discount_amount: number | null;
  down_payment: number | null;
  remaining_balance: number | null;
  quote_items: { product_name: string | null; quantity: number | null; unit_price: number | null }[];
  quote_payments?: { amount: number | null }[];
  remaining_method?: string | null;
}


const STATUS_LABEL: Record<string, string> = { pendente: "Orçamento", aprovado: "Aprovado", recusado: "Recusado" };

export function QuotePanel({
  clientId,
  clientName,
  phone,
  canSend,
  onSend,
}: {
  clientId: string | null;
  clientName: string;
  phone: string;
  canSend: boolean;
  /** Envia um texto na conversa (mesmo caminho do campo de resposta). */
  onSend: (text: string) => Promise<void>;
}) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<"approve" | "pix" | "card" | "lost" | null>(null);
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [confirmLost, setConfirmLost] = useState(false);

  const quotes = useQuery({
    queryKey: ["whatsapp-client-quotes", clientId],
    enabled: !!clientId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("quotes")
        .select("id, status, payment_status, created_at, delivery_fee, installation_fee, free_shipping, discount_type, discount_amount, down_payment, remaining_balance, remaining_method, quote_items(product_name, quantity, unit_price), quote_payments(amount)")
        .eq("client_id", clientId!)
        .order("created_at", { ascending: false })
        .limit(5);
      if (error) throw error;
      return (data ?? []) as unknown as PanelQuote[];
    },
  });

  const newQuote = () =>
    navigate("/new", { state: { duplicateFrom: { client: { name: clientName, phone: formatWaPhone(phone) }, lead_origin: "WhatsApp" } } });

  if (!clientId || (quotes.data && quotes.data.length === 0)) {
    return (
      <div className="flex items-center justify-between gap-2 px-4 py-2 border-b bg-slate-50 text-sm">
        <span className="text-muted-foreground">Sem orçamento para este contato.</span>
        <Button size="sm" onClick={newQuote}><Plus className="w-4 h-4 mr-1" /> Novo orçamento</Button>
      </div>
    );
  }
  if (quotes.isLoading || !quotes.data) return <div className="h-12 border-b bg-slate-50" />;

  const open = quotes.data.find((q) => q.status === "pendente" || (q.status === "aprovado" && q.payment_status !== "paid"));
  const q = open ?? quotes.data[0];
  const total = calcQuoteTotal({ ...q, items: q.quote_items });
  const received = Math.round((q.quote_payments ?? []).reduce((s, p) => s + Number(p.amount || 0), 0) * 100) / 100;
  const remaining = Math.max(0, Math.round((total - received) * 100) / 100);
  const paid = q.payment_status === "paid" || (total > 0 && received > 0 && remaining <= 0);
  const partial = !paid && received > 0;
  const pending = q.status === "pendente";
  const hasItems = q.quote_items.length > 0 && total > 0;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["whatsapp-client-quotes", clientId] });

  const approve = async () => {
    if (!confirmApprove) return setConfirmApprove(true);
    setBusy("approve");
    try {
      await updateQuoteStatus(q.id, "aprovado");
      toast.success("Pedido aprovado — o robô para de mandar follow-up para este contato");
      await refresh();
    } catch (e) {
      reportError(e, { scope: "whatsapp/approve-quote" });
    } finally {
      setBusy(null);
      setConfirmApprove(false);
    }
  };

  /** Cliente disse que não vai querer: card vai para "Perdido", o robô para e a despedida convida a digitar QUERO. */
  const markLost = async () => {
    if (!confirmLost) return setConfirmLost(true);
    setBusy("lost");
    try {
      const { data, error } = await supabase.rpc("mark_quote_lost" as never, { p_quote: q.id, p_phone: phone } as never);
      if (error) throw error;
      const text = typeof data === "string" ? data : "";
      if (text && canSend) await onSend(text);
      toast.success("Movido para Perdido. Se o cliente digitar QUERO, o atendimento recomeça do início.");
      await refresh();
      queryClient.invalidateQueries({ queryKey: ["whatsapp-lead", phone] });
      queryClient.invalidateQueries({ queryKey: ["whatsapp-leads-filter"] });
    } catch (e) {
      toast.error(toErrorMessage(e, "Não foi possível marcar como perdido"));
    } finally {
      setBusy(null);
      setConfirmLost(false);
    }
  };

  const sendPix = async () => {
    setBusy("pix");
    try {
      // Pix sempre pelo link da InfinityPay: taxa zero e o pedido vira "Pago" sozinho (sem chave do celular).
      if (!user) return;
      const created = await createPaymentLink({ quoteId: q.id, userId: user.id, amount: remaining || total, provider: "infinitypay", clientName });
      const link = ("short_url" in created && created.short_url) || created.payment_link || null;
      if (!link) throw new Error("Não foi possível gerar o link de pagamento");
      const kind = "kind" in created ? created.kind : "total";
      await onSend(kind === "saldo" ? balanceLinkMessage(("received" in created && created.received) || received, created.amount, link) : pixLinkClosingMessage(created.amount, link));
      await refresh();
    } catch (e) {
      toast.error(toErrorMessage(e, "Não foi possível enviar"));
    } finally {
      setBusy(null);
    }
  };

  const sendCard = async () => {
    if (!user) return;
    setBusy("card");
    try {
      const created = await createPaymentLink({ quoteId: q.id, userId: user.id, amount: remaining || total, provider: "infinitypay", clientName });
      const link = ("short_url" in created && created.short_url) || created.payment_link;
      const kind = "kind" in created ? created.kind : "total";
      await onSend(kind === "saldo" ? balanceLinkMessage(("received" in created && created.received) || received, created.amount, link) : cardClosingMessage(created.amount, link));
      await refresh();
    } catch (e) {
      toast.error(toErrorMessage(e, "Não foi possível gerar o link de pagamento"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="px-4 py-2.5 border-b bg-slate-50 space-y-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm">
            <FileText className="w-4 h-4 text-muted-foreground shrink-0" />
            <span className="font-black">{brl(total)}</span>
            <span className={cn(
              "text-[11px] font-bold rounded-full px-2 py-0.5",
              paid ? "bg-emerald-100 text-emerald-800" : q.status === "aprovado" ? "bg-amber-100 text-amber-800" : q.status === "recusado" ? "bg-slate-200 text-slate-600" : "bg-sky-100 text-sky-800",
            )}>
              {paid ? "Pago" : partial ? `Pago ${brl(received)} · falta ${brl(remaining)}` : q.status === "aprovado" ? "Aprovado · falta pagar" : STATUS_LABEL[q.status ?? ""] ?? q.status}
            </span>
          </div>
          {partial && q.remaining_method && (
            <div className="text-xs font-bold text-amber-800">Restante combinado: {REMAINING_METHOD_LABEL[q.remaining_method] ?? q.remaining_method}</div>
          )}
          <div className="text-xs text-muted-foreground truncate">
            {q.quote_items.length
              ? q.quote_items.map((i) => `${i.quantity ?? 1}× ${resolveItemName(i)}`).join(" · ")
              : "Sem itens ainda — abra o orçamento para completar"}
          </div>
        </div>
        <div className="flex gap-1.5 shrink-0">
          <Button asChild variant="outline" size="sm">
            <Link to={`/quotes/${q.id}`}><ExternalLink className="w-4 h-4 mr-1" /> Abrir</Link>
          </Button>
          {!open && (
            <Button size="sm" variant="outline" onClick={newQuote}><Plus className="w-4 h-4 mr-1" /> Novo</Button>
          )}
        </div>
      </div>

      {!paid && hasItems && q.status !== "recusado" && (
        <div className="flex gap-1.5 overflow-x-auto -mx-1 px-1 pb-0.5 [&>button]:shrink-0">
          {pending && (
            <Button size="sm" variant={confirmApprove ? "default" : "outline"} onClick={approve} disabled={busy !== null}>
              {busy === "approve" ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4 mr-1" />}
              {confirmApprove ? "Confirmar aprovação" : "Aprovar pedido"}
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={sendPix} disabled={!canSend || busy !== null} title={partial ? "Manda o link do restante (Pix)" : "Manda o fechamento por Pix do roteiro com o total"}>
            {busy === "pix" ? <Loader2 className="w-4 h-4 animate-spin" /> : <QrCode className="w-4 h-4 mr-1" />} {partial ? "Pix do restante" : "Mandar Pix"}
          </Button>
          <Button size="sm" variant="outline" onClick={sendCard} disabled={!canSend || busy !== null} title={partial ? "Gera o link só do que falta e manda na conversa" : "Gera o link da InfinityPay e manda o fechamento por cartão"}>
            {busy === "card" ? <Loader2 className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4 mr-1" />} {partial ? `Link do restante (${brl(remaining)})` : "Link do cartão"}
          </Button>
          {!partial && (
            <Button
              size="sm"
              variant={confirmLost ? "destructive" : "outline"}
              onClick={markLost}
              disabled={busy !== null}
              title="Move para Perdido no CRM, para o robô e manda a despedida (QUERO recomeça)"
            >
              {busy === "lost" ? <Loader2 className="w-4 h-4 animate-spin" /> : <XCircle className="w-4 h-4 mr-1" />}
              {confirmLost ? "Confirmar: não vai querer" : "Não vai querer"}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
