import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, CreditCard, Loader2, MessageCircle, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatCurrency } from "@/lib/formatQuote";
import { computeQuoteTotals } from "@/lib/quoteCalculations";
import type { FullQuote } from "@/lib/cloudStore";
import {
  createQuotePayment, deleteQuotePayment, fetchQuotePayments, PAYMENT_KIND_LABEL, quotePaymentsKey,
  onlinePaid, REMAINING_METHOD_LABEL, summarizePayments, type OnlinePayInfo, type PaymentKind,
} from "@/lib/quotePayments";
import { Skeleton } from "@/components/ui/skeleton";
import { functionUrl, supabase, SUPABASE_PUBLISHABLE_KEY } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { createPaymentLink } from "@/lib/payments";
import { balanceLinkMessage, signalLinkMessage } from "@/lib/whatsappClosing";

const todayIso = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
const fmtDay = (iso: string) => new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Fortaleza" });
const METHODS = ["Pix", "Maquininha", "Cartão", "Boleto", "Dinheiro", "Transferência"];
/** Opções para o restante, na ordem em que aparecem. */
const REMAINING_OPTIONS = ["link", "pix", "entrega", "retirada", "maquininha"] as const;
const REMAINING_OPTION_TEXT: Record<string, string> = {
  link: "Link de pagamento (cartão parcelado ou Pix) — mando agora",
  pix: "Pix depois",
  entrega: "Na entrega",
  retirada: "Na retirada",
  maquininha: "Cartão na maquininha",
};
const parseMoney = (v: string) => Number(v.replace(/\./g, "").replace(",", "."));

/** Telefone do cadastro → número do WhatsApp (55 + DDD + número). */
function waNumber(raw: string | null | undefined): string | null {
  let d = String(raw ?? "").replace(/\D/g, "").replace(/^0+/, "");
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  return d.length >= 12 && d.length <= 13 ? d : null;
}

/** Pagamentos recebidos do pedido: lista, registro de novo valor e remoção (somente o dono). */
export function PaymentsCard({ quote }: { quote: FullQuote }) {
  const queryClient = useQueryClient();
  const total = computeQuoteTotals(quote as any).total;
  const paymentsQuery = useQuery({
    queryKey: quotePaymentsKey(quote.id),
    queryFn: () => fetchQuotePayments(quote.id),
    staleTime: 30_000,
  });
  const payments = paymentsQuery.data || [];
  const online = onlinePaid(quote as unknown as OnlinePayInfo, total);
  const summary = summarizePayments(payments, total, online);

  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayIso());
  const [kind, setKind] = useState<PaymentKind>("parcial");
  const [method, setMethod] = useState("");
  const [fee, setFee] = useState("");
  const [installments, setInstallments] = useState("1");
  const { user } = useAuth();
  const savedRemaining = (quote as unknown as { remaining_method?: string | null }).remaining_method ?? null;
  const [remainingMethod, setRemainingMethod] = useState<string>("");
  const [link, setLink] = useState<{ url: string; amount: number; received: number; kind: "sinal" | "saldo" } | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const typed = parseMoney(amount);
  const leavesRemaining = Number.isFinite(typed) && typed > 0 && typed < summary.remaining - 0.009;

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: quotePaymentsKey(quote.id) });
    queryClient.invalidateQueries({ queryKey: ["investor-sales"] });
    queryClient.invalidateQueries({ queryKey: ["quote-payments-all"] });
    queryClient.invalidateQueries({ queryKey: ["quote", quote.id] });
    queryClient.invalidateQueries({ queryKey: ["whatsapp-client-quotes"] });
  };

  /** Valor combinado de entrada (sinal) do orçamento; 0 quando não há sinal. */
  const depositAmount = computeQuoteTotals(quote as any).downPayment;

  /** Gera o link só do que falta (a função calcula o restante pelo que já foi registrado). */
  const makeBalanceLink = async (kind: "sinal" | "saldo" = "saldo") => {
    if (!user) return;
    setLinkBusy(true);
    try {
      const created = await createPaymentLink({
        quoteId: quote.id, userId: user.id, amount: kind === "sinal" ? depositAmount : summary.remaining,
        provider: "infinitypay", clientName: quote.client?.name || "Cliente", kind: kind === "sinal" ? "sinal" : undefined,
      });
      const url = ("short_url" in created && created.short_url) || created.payment_link;
      if (!url) throw new Error("Link não retornado");
      const received = ("received" in created && created.received) || summary.received;
      setLink({ url, amount: created.amount, received, kind });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Não foi possível gerar o link.");
    } finally {
      setLinkBusy(false);
    }
  };

  const linkMessage = link
    ? link.kind === "sinal"
      ? signalLinkMessage(link.amount, Math.max(0, total - link.amount), link.url)
      : balanceLinkMessage(link.received, link.amount, link.url)
    : "";
  const phone = waNumber(quote.client?.phone);

  /** Manda pelo WhatsApp da loja (fica na conversa do sistema); sem conversa aberta, abre o WhatsApp do aparelho. */
  const sendLink = async () => {
    if (!link) return;
    setSending(true);
    try {
      if (!phone) throw new Error("Cliente sem WhatsApp no cadastro");
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const res = await fetch(functionUrl("whatsapp-send"), {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` },
        body: JSON.stringify({ to: phone, text: linkMessage }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out?.error || `Erro ${res.status}`);
      toast.success("Link do restante enviado no WhatsApp ✅");
      setLink(null);
    } catch (e) {
      if (phone) {
        window.open(`https://wa.me/${phone}?text=${encodeURIComponent(linkMessage)}`, "_blank", "noopener");
        toast.message("Abri o WhatsApp com a mensagem pronta — é só enviar.");
        setLink(null);
      } else {
        toast.error(e instanceof Error ? e.message : "Não foi possível enviar.");
      }
    } finally {
      setSending(false);
    }
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(linkMessage);
      toast.success("Mensagem com o link copiada");
    } catch {
      toast.error("Não foi possível copiar");
    }
  };

  const submit = async () => {
    const value = parseMoney(amount);
    if (!Number.isFinite(value) || value <= 0) {
      toast.error("Informe um valor maior que zero.");
      return;
    }
    const feeValue = method === "Maquininha" && fee.trim() ? parseMoney(fee) : null;
    if (feeValue != null && (!Number.isFinite(feeValue) || feeValue < 0 || feeValue > value)) {
      toast.error("A taxa da maquininha precisa ser entre zero e o valor da venda.");
      return;
    }
    setSaving(true);
    try {
      const registered = await createQuotePayment({
        quoteId: quote.id,
        kind,
        amount: value,
        paidAt: new Date(`${date}T12:00:00-03:00`).toISOString(),
        method: method || null,
        feeAmount: feeValue,
        installments: method === "Maquininha" ? Number(installments) || 1 : null,
      });
      const choice = leavesRemaining ? remainingMethod : "";
      if (choice) {
        const { error } = await supabase.from("quotes").update({ remaining_method: choice } as never).eq("id", quote.id);
        if (error) throw new Error(error.message);
      }
      if (registered.excessAmount > 0) {
        toast.warning(`Registrado só até o total do pedido (${formatCurrency(registered.appliedAmount)}). O excedente de ${formatCurrency(registered.excessAmount)} não somou — confira se houve pagamento duplicado.`);
      } else {
        toast.success("Pagamento registrado.");
      }
      setOpen(false);
      setAmount("");
      setMethod("");
      setFee("");
      setInstallments("1");
      setRemainingMethod("");
      refresh();
      if (choice === "link") await makeBalanceLink();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Não foi possível registrar o pagamento.");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await deleteQuotePayment(id);
      refresh();
    } catch {
      toast.error("Não foi possível remover. Só o dono da empresa pode apagar um pagamento.");
    }
  };

  return (
    <Card className="rounded-3xl border-slate-200">
      <CardContent className="p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs font-black uppercase tracking-widest text-muted-foreground">Pagamentos</p>
          <Button size="sm" variant="outline" className="rounded-xl font-black gap-1" onClick={() => setOpen(true)}>
            <Plus className="w-4 h-4" /> Registrar
          </Button>
        </div>

        <div className="grid grid-cols-3 gap-2 text-center">
          <div><p className="text-[10px] font-black uppercase text-muted-foreground">Total</p><p className="font-black tabular-nums">{formatCurrency(total)}</p></div>
          <div><p className="text-[10px] font-black uppercase text-muted-foreground">Recebido</p><p className="font-black tabular-nums text-emerald-600">{formatCurrency(summary.received)}</p></div>
          <div><p className="text-[10px] font-black uppercase text-muted-foreground">Falta</p><p className="font-black tabular-nums">{formatCurrency(summary.remaining)}</p></div>
        </div>

        {summary.received === 0 && summary.remaining > 0 && depositAmount > 0 && (
          <div className="rounded-2xl bg-sky-50 border border-sky-200 p-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-sky-900">
              Sinal combinado <span className="font-black">{formatCurrency(depositAmount)}</span>
              <span className="text-sky-700"> · restante {formatCurrency(Math.max(0, total - depositAmount))} na entrega</span>
            </p>
            <Button size="sm" className="rounded-xl font-black gap-1" onClick={() => makeBalanceLink("sinal")} disabled={linkBusy}>
              {linkBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4" />} Cobrar sinal
            </Button>
          </div>
        )}

        {summary.received > 0 && summary.remaining > 0 && (
          <div className="rounded-2xl bg-amber-50 border border-amber-200 p-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-amber-900">
              Restante <span className="font-black">{formatCurrency(summary.remaining)}</span>
              {savedRemaining ? <> · {REMAINING_METHOD_LABEL[savedRemaining] ?? savedRemaining}</> : null}
            </p>
            <Button size="sm" className="rounded-xl font-black gap-1" onClick={() => makeBalanceLink("saldo")} disabled={linkBusy}>
              {linkBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4" />} Link do restante
            </Button>
          </div>
        )}

        {paymentsQuery.isLoading ? (
          <div className="space-y-2" role="status" aria-label="Carregando pagamentos"><Skeleton className="h-12 rounded-xl" /></div>
        ) : payments.length === 0 && online > 0 ? (
          <p className="text-sm text-muted-foreground">
            Pago online pela InfinityPay: <span className="font-bold text-slate-900">{formatCurrency(online)}</span>
            {(quote as unknown as OnlinePayInfo).payment_date ? ` em ${fmtDay((quote as unknown as OnlinePayInfo).payment_date!)}` : ""}.
          </p>
        ) : payments.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhum pagamento registrado ainda. Use “Registrar” para lançar sinal, parcelas ou saldo.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {payments.map((p, i) => (
              <li key={p.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <p className="font-bold text-slate-900">Recibo {i + 1}: {PAYMENT_KIND_LABEL[p.kind]}</p>
                  <p className="text-xs text-muted-foreground">{fmtDay(p.paid_at)}{p.method ? ` · ${p.method}` : ""}{p.installments && p.installments > 1 ? ` ${p.installments}x` : ""}{p.fee_amount ? ` · taxa ${formatCurrency(p.fee_amount)}` : ""}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-black tabular-nums">{formatCurrency(p.amount)}</span>
                  <Button size="icon" variant="ghost" aria-label="Remover pagamento" className="h-11 w-11 min-h-[44px] min-w-[44px] text-slate-400 hover:text-rose-600" onClick={() => remove(p.id)}>
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Registrar pagamento</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <label htmlFor="pay-amount" className="text-xs font-black uppercase text-muted-foreground">Valor (R$)</label>
              <input id="pay-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00"
                className="w-full h-11 rounded-xl border border-slate-200 px-3 font-bold tabular-nums" />
              <p className="text-xs text-muted-foreground">Falta {formatCurrency(summary.remaining)} para quitar.</p>
            </div>
            <div className="space-y-1">
              <label htmlFor="pay-kind" className="text-xs font-black uppercase text-muted-foreground">Tipo</label>
              <select id="pay-kind" value={kind} onChange={(e) => setKind(e.target.value as PaymentKind)} className="w-full h-11 rounded-xl border border-slate-200 px-3">
                <option value="sinal">Sinal</option>
                <option value="parcial">Pagamento parcial</option>
                <option value="saldo">Saldo</option>
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="pay-date" className="text-xs font-black uppercase text-muted-foreground">Data</label>
              <input id="pay-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-full h-11 rounded-xl border border-slate-200 px-3" />
            </div>
            {leavesRemaining && (
              <div className="space-y-1 rounded-xl bg-amber-50 border border-amber-200 p-3">
                <label htmlFor="pay-remaining" className="text-xs font-black uppercase text-amber-900">
                  Restante de {formatCurrency(summary.remaining - typed)}: como vai pagar?
                </label>
                <select id="pay-remaining" value={remainingMethod} onChange={(e) => setRemainingMethod(e.target.value)} className="w-full h-11 rounded-xl border border-amber-200 bg-white px-3">
                  <option value="">Ainda não sei</option>
                  {REMAINING_OPTIONS.map((o) => <option key={o} value={o}>{REMAINING_OPTION_TEXT[o]}</option>)}
                </select>
              </div>
            )}
            <div className="space-y-1">
              <label htmlFor="pay-method" className="text-xs font-black uppercase text-muted-foreground">Forma (opcional)</label>
              <select id="pay-method" value={method} onChange={(e) => setMethod(e.target.value)} className="w-full h-11 rounded-xl border border-slate-200 px-3">
                <option value="">Não informar</option>
                {METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>
            {method === "Maquininha" && (
              <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 border border-slate-200 p-3">
                <div className="space-y-1">
                  <label htmlFor="pay-fee" className="text-xs font-black uppercase text-muted-foreground">Taxa da maquininha (R$)</label>
                  <input id="pay-fee" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} placeholder="0,00"
                    className="w-full h-11 rounded-xl border border-slate-200 bg-white px-3 font-bold tabular-nums" />
                </div>
                <div className="space-y-1">
                  <label htmlFor="pay-installments" className="text-xs font-black uppercase text-muted-foreground">Parcelas</label>
                  <select id="pay-installments" value={installments} onChange={(e) => setInstallments(e.target.value)} className="w-full h-11 rounded-xl border border-slate-200 bg-white px-3">
                    {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}x</option>)}
                  </select>
                </div>
                <p className="col-span-2 text-xs text-muted-foreground">
                  Informe o valor bruto da venda acima: o pedido quita pelo bruto
                  {Number.isFinite(typed) && typed > 0 && fee.trim() && Number.isFinite(parseMoney(fee))
                    ? <> e você recebe <span className="font-black text-slate-900">{formatCurrency(Math.max(0, typed - parseMoney(fee)))}</span> líquidos. Não lance a taxa de novo no fluxo de caixa.</>
                    : <> e a taxa sai do saldo e do lucro real automaticamente.</>}
                </p>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancelar</Button>
            <Button disabled={saving} onClick={submit}>{saving ? "Salvando…" : "Registrar"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!link} onOpenChange={(o) => !o && setLink(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{link?.kind === "sinal" ? "Cobrança do sinal" : "Link do restante"} · {link ? formatCurrency(link.amount) : ""}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{link?.kind === "sinal"
            ? "O cliente paga o sinal agora. O restante fica para a entrega/instalação."
            : "O cliente paga só o que falta, no cartão (até 3x) ou no Pix. Quando pagar, o pedido fica quitado sozinho."}</p>
          <pre className="whitespace-pre-wrap rounded-xl bg-slate-50 border border-slate-200 p-3 text-sm font-sans">{linkMessage}</pre>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button variant="outline" onClick={copyLink} className="gap-1"><Copy className="w-4 h-4" /> Copiar</Button>
            <Button onClick={sendLink} disabled={sending} className="gap-1">
              {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <MessageCircle className="w-4 h-4" />} Enviar no WhatsApp
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
