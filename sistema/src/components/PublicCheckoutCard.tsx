import { useState } from "react";
import { deliveryArea } from "@/lib/deliveryArea";
import { CheckCircle2, CreditCard, Loader2, MapPin, PenTool, Store, Truck, Wrench } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { formatCurrency } from "@/lib/formatQuote";
import { reportError } from "@/lib/reportError";
import { sizeLabel } from "@/lib/catalog";
import { cn } from "@/lib/utils";
import { PublicAccessories } from "@/components/PublicAccessories";

/** Valor fixo da instalação em Fortaleza (o servidor aplica o mesmo valor). */
export const INSTALLATION_FEE = 100;
/** Entrega em Fortaleza com pagamento na entrega (o servidor aplica os mesmos valores). */
export const DELIVERY_FEE_PIX = 30;
export const DELIVERY_FEE_OTHER = 50;
/** Região metropolitana (somente Caucaia, Maracanaú e Eusébio): pagando no pedido / na entrega. */
export const METRO_FEE_NOW = 10;
export const METRO_FEE_LATER = 50;


type Payment = "agora" | "entrega_pix" | "entrega_outro";

type CheckoutQuote = {
  id: string;
  client_view_token?: string | null;
  delivery_address?: string | null;
  delivery_type?: string | null;
  installation_fee?: number | null;
  installation_required?: boolean | null;
  delivery_fee?: number | null;
  quote_items?: { product_name?: string | null }[] | null;
};

interface Props {
  quote: CheckoutQuote;
  total: number;
  onUpdated: () => Promise<void> | void;
  onPayNow: () => Promise<void> | void;
  onPayOnDelivery: () => void;
}

type Mode = "entrega" | "retirada";

/**
 * Como o pedido chega: retirada marcada, ou entrega com endereço. Sem nenhum dos dois, o cliente
 * ainda não escolheu (o padrão "entrega" do cadastro não conta como escolha).
 */
export function initialDeliveryMode(quote: Pick<CheckoutQuote, "delivery_type" | "delivery_address">): Mode | null {
  if (quote.delivery_type === "retirada") return "retirada";
  if (quote.delivery_address?.trim()) return "entrega";
  return null;
}

/**
 * Bloco de fechamento no topo da página do orçamento: entrega ou retirada (com endereço quando
 * é entrega), instalação opcional e pagamento pela InfinityPay (Pix ou cartão).
 */
export function PublicCheckoutCard({ quote, total, onUpdated, onPayNow, onPayOnDelivery }: Props) {
  const hasAddress = !!quote.delivery_address?.trim();
  const [mode, setMode] = useState<Mode | null>(() => initialDeliveryMode(quote));
  const [editing, setEditing] = useState(!hasAddress);
  const [saving, setSaving] = useState(false);
  const [paying, setPaying] = useState(false);
  const [addr, setAddr] = useState({ cep: "", street: "", number: "", neighborhood: "", city: "Fortaleza", complement: "" });
  const installationFee = Number(quote.installation_fee || 0);
  const installationOn = installationFee > 0;
  // Valor de instalação personalizado pela equipe: não oferece o liga/desliga.
  const installationEditable = installationFee === 0 || installationFee === INSTALLATION_FEE;
  const only15 = (quote.quote_items ?? []).every(i => sizeLabel(i.product_name) === "15 cm");
  const [later, setLater] = useState(false);
  // Pagar na entrega só na entrega local (Fortaleza e Caucaia, Maracanaú, Eusébio); retirada pode pagar na hora.
  const area = deliveryArea(editing || !hasAddress ? addr.city : quote.delivery_address ?? "");
  const local = area !== null;
  const metro = area === "metro";
  const canPayLater = only15 && (mode === "retirada" || (mode === "entrega" && local));

  const call = async (args: Record<string, unknown>) => {
    const { data, error } = await supabase.rpc("update_public_quote_checkout" as never, {
      p_quote_id: quote.id,
      p_token: quote.client_view_token ?? "",
      ...args,
    } as never);
    if (error) throw error;
    const res = data as { ok?: boolean; reason?: string } | null;
    if (!res?.ok) throw new Error(res?.reason || "update_failed");
  };

  const lookupCep = async (value: string) => {
    const cep = value.replace(/\D/g, "").slice(0, 8);
    setAddr(a => ({ ...a, cep }));
    if (cep.length !== 8) return;
    try {
      const r = await fetch(`https://viacep.com.br/ws/${cep}/json/`);
      const d = await r.json();
      if (!d.erro) setAddr(a => ({ ...a, street: d.logradouro || a.street, neighborhood: d.bairro || a.neighborhood, city: d.localidade || a.city }));
    } catch { /* o cliente preenche à mão */ }
  };

  const saveAddress = async () => {
    if (!addr.street.trim() || !addr.number.trim()) {
      toast.error("Informe a rua e o número.");
      return false;
    }
    setSaving(true);
    try {
      await call({ p_cep: addr.cep, p_street: addr.street, p_number: addr.number, p_neighborhood: addr.neighborhood, p_city: addr.city, p_complement: addr.complement });
      await onUpdated();
      setEditing(false);
      return true;
    } catch (e) {
      reportError(e, { scope: "public-checkout/address", fallbackMessage: "Não conseguimos salvar o endereço. Tente de novo." });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const toggleInstallation = async () => {
    setSaving(true);
    try {
      await call({ p_installation: !installationOn });
      await onUpdated();
    } catch (e) {
      reportError(e, { scope: "public-checkout/installation", fallbackMessage: "Não conseguimos atualizar a instalação." });
    } finally {
      setSaving(false);
    }
  };

  const chooseMode = async (next: Mode) => {
    if (next === mode) return;
    const previous = mode;
    setMode(next);
    if (next === "entrega" && !hasAddress) {
      setEditing(true);
      return; // vira entrega quando o endereço for salvo
    }
    setSaving(true);
    try {
      await call({ p_delivery_type: next });
      await onUpdated();
    } catch (e) {
      setMode(previous);
      reportError(e, { scope: "public-checkout/delivery-type", fallbackMessage: "Não conseguimos salvar a escolha. Tente de novo." });
    } finally {
      setSaving(false);
    }
  };

  /** Antes de pagar: precisa ter escolhido entrega ou retirada e, na entrega, ter o endereço. */
  const ensureAddress = async () => {
    if (!mode) {
      toast.error("Escolha se é para entrega ou retirada.");
      document.getElementById("entrega-ou-retirada")?.scrollIntoView?.({ behavior: "smooth", block: "center" });
      return false;
    }
    if (mode === "retirada") return true;
    return editing || !hasAddress ? saveAddress() : true;
  };

  /** Grava quando/como o cliente paga: define a taxa de entrega (grátis pagando agora). */
  const savePayment = async (payment: Payment) => {
    await call({ p_payment: payment });
    await onUpdated();
  };

  const payNow = async () => {
    if (!(await ensureAddress())) return;
    setPaying(true);
    try {
      await savePayment("agora");
      await onPayNow();
    } catch (e) {
      reportError(e, { scope: "public-checkout/pay-now", fallbackMessage: "Não conseguimos abrir o pagamento. Tente de novo." });
    } finally {
      setPaying(false);
    }
  };

  const payOnDelivery = async (payment: Exclude<Payment, "agora">) => {
    if (!(await ensureAddress())) return;
    setSaving(true);
    try {
      await savePayment(payment);
      onPayOnDelivery();
    } catch (e) {
      const notLocal = e instanceof Error && e.message === "not_local";
      reportError(e, {
        scope: "public-checkout/pay-later",
        fallbackMessage: notLocal ? "Pagamento na entrega só em Fortaleza, Caucaia, Maracanaú e Eusébio. Pague agora pelo link." : "Não conseguimos salvar a escolha. Tente de novo.",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-label="Finalizar pedido" className="space-y-10">
      {/* 2 · Entrega e serviços extras */}
      <div className="space-y-5">
        <h3 className="border-b border-slate-100 pb-2 text-xs font-bold text-slate-400 uppercase tracking-[0.2em]">2 · Entrega e serviços extras</h3>
        {/* Entrega ou retirada */}
        <div id="entrega-ou-retirada" className="space-y-3">
          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest flex items-center gap-1.5"><MapPin className="w-3 h-3" /> Como você quer receber?</p>
          <div role="radiogroup" aria-label="Entrega ou retirada" className="grid grid-cols-2 gap-2">
            {([
              { value: "entrega" as const, label: "Entrega", hint: "No seu endereço", Icon: Truck },
              { value: "retirada" as const, label: "Retirada", hint: "Na nossa fábrica", Icon: Store },
            ]).map(({ value, label, hint, Icon }) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={mode === value}
                disabled={saving}
                onClick={() => chooseMode(value)}
                className={cn(
                  "min-h-[56px] flex items-center gap-2 rounded-lg border-2 p-3 text-left transition-colors",
                  mode === value ? "border-green-600 bg-green-50" : "border-slate-200 hover:border-slate-400",
                )}
              >
                <Icon className="w-5 h-5 text-slate-500 shrink-0" />
                <span>
                  <span className="block font-bold text-slate-900 text-sm">{label}</span>
                  <span className="block text-xs text-slate-500">{hint}</span>
                </span>
              </button>
            ))}
          </div>

          {mode === "entrega" && (editing ? (
            <div className="grid grid-cols-6 gap-2">
              <Input aria-label="CEP" inputMode="numeric" autoComplete="postal-code" placeholder="CEP" className="col-span-2 h-12" value={addr.cep} onChange={e => lookupCep(e.target.value)} />
              <Input aria-label="Rua" autoComplete="address-line1" placeholder="Rua" className="col-span-4 h-12" value={addr.street} onChange={e => setAddr(a => ({ ...a, street: e.target.value }))} />
              <Input aria-label="Número" inputMode="numeric" placeholder="Nº" className="col-span-2 h-12" value={addr.number} onChange={e => setAddr(a => ({ ...a, number: e.target.value }))} />
              <Input aria-label="Bairro" placeholder="Bairro" className="col-span-4 h-12" value={addr.neighborhood} onChange={e => setAddr(a => ({ ...a, neighborhood: e.target.value }))} />
              <Input aria-label="Complemento" placeholder="Complemento ou ponto de referência (opcional)" className="col-span-6 h-12" value={addr.complement} onChange={e => setAddr(a => ({ ...a, complement: e.target.value }))} />
              {hasAddress && (
                <button type="button" onClick={() => setEditing(false)} className="col-span-6 text-left text-xs font-bold text-slate-500 underline">Manter o endereço anterior</button>
              )}
            </div>
          ) : (
            <div className="flex items-start justify-between gap-3 rounded-lg bg-slate-50 border border-slate-100 p-3">
              <p className="text-sm font-semibold text-slate-800">{quote.delivery_address}</p>
              <button type="button" onClick={() => setEditing(true)} className="shrink-0 text-xs font-bold text-slate-500 underline">Alterar</button>
            </div>
          ))}
          {mode === "entrega" && (
            <div className="space-y-1">
              <p className="text-xs font-semibold text-green-700 flex items-center gap-1.5">
                <Truck className="w-3.5 h-3.5" />
                {metro
                  ? <>Pagando agora: entrega por {formatCurrency(METRO_FEE_NOW)} em Caucaia, Maracanaú e Eusébio</>
                  : <>Pagando agora: entrega grátis em Fortaleza</>}
                {only15 ? " · pronto em 24h" : ""}
              </p>
              {only15 && (
                <p className="text-xs text-slate-500 pl-5">
                  {metro
                    ? <>Pagando na entrega: + {formatCurrency(METRO_FEE_LATER)}</>
                    : <>Pagando na entrega: + {formatCurrency(DELIVERY_FEE_PIX)} no Pix ou + {formatCurrency(DELIVERY_FEE_OTHER)} em dinheiro ou cartão</>}
                </p>
              )}
            </div>
          )}
          {mode === "retirada" && (
            <p className="text-xs font-semibold text-slate-600 flex items-center gap-1.5">
              <Store className="w-3.5 h-3.5" />
              Retirada sem custo na nossa fábrica em Fortaleza. Combinamos o horário pelo WhatsApp.
            </p>
          )}
        </div>

        {/* Instalação */}
        {installationEditable && (
          <button
            type="button"
            role="switch"
            aria-checked={installationOn}
            disabled={saving}
            onClick={toggleInstallation}
            className={cn(
              "w-full flex items-center justify-between gap-3 rounded-lg border-2 p-3 text-left transition-colors",
              installationOn ? "border-green-600 bg-green-50" : "border-slate-200 hover:border-slate-400",
            )}
          >
            <span className="flex items-center gap-3">
              <Wrench className="w-5 h-5 text-slate-500" />
              <span>
                <span className="block font-bold text-slate-900 text-sm">Quero instalação</span>
                <span className="block text-xs text-slate-500">Instalamos na sua fachada em Fortaleza</span>
              </span>
            </span>
            <span className="flex items-center gap-2 font-bold text-sm text-slate-900">
              + {formatCurrency(INSTALLATION_FEE)}
              {installationOn ? <CheckCircle2 className="w-5 h-5 text-green-600" /> : <span className="w-5 h-5 rounded-full border-2 border-slate-300" />}
            </span>
          </button>
        )}

        {/* Acessórios para quem instala sozinho */}
        {!installationOn && quote.client_view_token && (
          <PublicAccessories quoteId={quote.id} token={quote.client_view_token} onChanged={onUpdated} />
        )}

      </div>

      {/* 3 · Pagamento */}
      <div className="space-y-3">
        <h3 className="border-b border-slate-100 pb-2 text-xs font-bold text-slate-400 uppercase tracking-[0.2em]">3 · Pagamento</h3>
        <div className="rounded-lg bg-slate-900 text-white px-5 py-4 flex items-baseline justify-between gap-3">
          <span className="text-xs font-bold uppercase tracking-[0.2em] text-slate-300">Total</span>
          <span className="text-3xl font-extrabold font-mono tracking-tight">{formatCurrency(total)}</span>
        </div>
        <div className="space-y-2">
          <Button
            onClick={payNow}
            disabled={paying || saving}
            className="w-full h-14 rounded-lg font-bold gap-2 bg-green-600 hover:bg-green-500 text-white shadow-lg text-base"
          >
            {paying || saving ? <Loader2 className="w-5 h-5 animate-spin" /> : <CreditCard className="w-5 h-5" />}
            Pagar agora · Pix ou cartão
          </Button>
          <p className="text-[11px] text-center text-slate-500">Pix ou cartão em até 3x sem juros · pagamento seguro InfinityPay</p>
          {mode === "entrega" && metro && Number(quote.delivery_fee || 0) !== METRO_FEE_NOW && (
            <p className="text-[11px] text-center text-slate-500">+ {formatCurrency(METRO_FEE_NOW)} de entrega em Caucaia, Maracanaú e Eusébio (entra no link)</p>
          )}
          {canPayLater && !later && <button
            type="button"
            onClick={() => setLater(true)}
            disabled={saving}
            className="w-full flex items-center justify-center gap-2 pt-1 text-xs font-bold text-slate-500 hover:text-slate-900"
          >
            <PenTool className="w-3.5 h-3.5" /> {mode === "retirada" ? "Prefiro pagar na retirada" : "Prefiro pagar na entrega"}
          </button>}
          {canPayLater && later && (
            <div className="rounded-lg border border-slate-200 p-3 space-y-2">
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                {mode === "retirada" ? "Pagar na retirada" : "Como vai pagar na entrega?"}
              </p>
              {mode === "retirada" ? (
                <Button variant="outline" disabled={saving} onClick={() => payOnDelivery("entrega_outro")} className="w-full h-12 font-bold">
                  Confirmar pedido e pagar na retirada
                </Button>
              ) : (
                <div className="grid grid-cols-1 gap-2">
                  {(metro ? [
                    { value: "entrega_outro" as const, label: "Pix, dinheiro ou cartão na entrega", fee: METRO_FEE_LATER },
                  ] : [
                    { value: "entrega_pix" as const, label: "Pix na entrega", fee: DELIVERY_FEE_PIX },
                    { value: "entrega_outro" as const, label: "Dinheiro ou cartão na entrega", fee: DELIVERY_FEE_OTHER },
                  ]).map(({ value, label, fee }) => (
                    <Button key={value} variant="outline" disabled={saving} onClick={() => payOnDelivery(value)} className="w-full h-12 justify-between font-bold">
                      <span>{label}</span>
                      <span className="text-slate-600">+ {formatCurrency(fee)} de entrega</span>
                    </Button>
                  ))}
                </div>
              )}
              <button type="button" onClick={() => setLater(false)} className="text-xs font-bold text-slate-500 underline">{metro ? `Voltar e pagar agora com entrega por ${formatCurrency(METRO_FEE_NOW)}` : "Voltar e pagar agora com entrega grátis"}</button>
            </div>
          )}
          {!only15 && <p className="text-[11px] text-center text-slate-500">20 e 30 cm são feitos sob encomenda: pagamento no pedido, pronto em 7 dias úteis.</p>}
        </div>
      </div>
    </section>
  );
}
