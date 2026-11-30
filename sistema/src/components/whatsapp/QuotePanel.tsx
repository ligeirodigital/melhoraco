// Orçamento do cliente dentro da conversa do WhatsApp: ver itens/total/status e fechar sem sair da tela
// (aprovar, mandar o Pix ou o link de pagamento do cartão, abrir ou criar orçamento já preenchido).
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { CheckCircle2, CreditCard, ExternalLink, FileText, Loader2, Plus, QrCode } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { updateQuoteStatus } from "@/lib/cloudStore";
import { createPaymentLink } from "@/lib/payments";
import { calcQuoteTotal, resolveItemName } from "@/lib/quoteCalculations";
import { reportError, toErrorMessage } from "@/lib/reportError";
import { formatWaPhone } from "@/lib/whatsappInbox";
import { brlShort as brl, cardClosingMessage, pixClosingMessage, pixLinkClosingMessage } from "@/lib/whatsappClosing";
import { cn } from "@/lib/utils";

const PIX_KEY = "85992753337";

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
  const [busy, setBusy] = useState<"approve" | "pix" | "card" | null>(null);
  const [confirmApprove, setConfirmApprove] = useState(false);

  const quotes = useQuery({
    queryKey: ["whatsapp-client-quotes", clientId],
    enabled: !!clientId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("quotes")
        .select("id, status, payment_status, created_at, delivery_fee, installation_fee, free_shipping, discount_type, discount_amount, down_payment, remaining_balance, quote_items(product_name, quantity, unit_price)")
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
  const paid = q.payment_status === "paid";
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

  const sendPix = async () => {
    setBusy("pix");
    try {
      // Pix pelo link (taxa zero, confirmação automática); se o link falhar, vai a chave do celular.
      let link: string | null = null;
      if (user) {
        try {
          const created = await createPaymentLink({ quoteId: q.id, userId: user.id, amount: total, provider: "infinitypay", clientName });
          link = ("short_url" in created && created.short_url) || created.payment_link || null;
        } catch (e) {
          reportError(e, { scope: "whatsapp/pix-link", silent: true });
        }
      }
      await onSend(link ? pixLinkClosingMessage(total, link) : pixClosingMessage(total));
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
      const link = await createPaymentLink({ quoteId: q.id, userId: user.id, amount: total, provider: "infinitypay", clientName });
      await onSend(cardClosingMessage(total, ("short_url" in link && link.short_url) || link.payment_link));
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
              {paid ? "Pago" : q.status === "aprovado" ? "Aprovado · falta pagar" : STATUS_LABEL[q.status ?? ""] ?? q.status}
            </span>
          </div>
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
        <div className="flex flex-wrap gap-1.5">
          {pending && (
            <Button size="sm" variant={confirmApprove ? "default" : "outline"} onClick={approve} disabled={busy !== null}>
              {busy === "approve" ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4 mr-1" />}
              {confirmApprove ? "Confirmar aprovação" : "Aprovar pedido"}
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={sendPix} disabled={!canSend || busy !== null} title="Manda o fechamento por Pix do roteiro com o total">
            {busy === "pix" ? <Loader2 className="w-4 h-4 animate-spin" /> : <QrCode className="w-4 h-4 mr-1" />} Mandar Pix
          </Button>
          <Button size="sm" variant="outline" onClick={sendCard} disabled={!canSend || busy !== null} title="Gera o link da InfinityPay e manda o fechamento por cartão">
            {busy === "card" ? <Loader2 className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4 mr-1" />} Link do cartão
          </Button>
        </div>
      )}
    </div>
  );
}
