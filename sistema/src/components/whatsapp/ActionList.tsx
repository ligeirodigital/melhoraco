// Lista do dia no WhatsApp: quem espera resposta, leads que esfriaram e pedidos aprovados sem pagamento.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { formatDistanceToNowStrict } from "date-fns";
import { ptBR } from "date-fns/locale";
import { AlarmClock, Copy, ExternalLink, Snowflake, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { supabase } from "@/integrations/supabase/client";
import { digits, formatWaPhone } from "@/lib/whatsappInbox";
import { useAuth } from "@/hooks/useAuth";
import { createPaymentLink } from "@/lib/payments";
import { toErrorMessage } from "@/lib/reportError";

interface ChatItem { phone: string; name: string | null; body: string | null; sent_at: string; followup_seq?: string | null; followup_step?: number }
interface UnpaidItem { quote_id: string; name: string; phone: string | null; approved_at: string | null; created_at: string; amount: number | null }
interface Actions { awaiting: ChatItem[]; cold: ChatItem[]; unpaid: UnpaidItem[] }

const brl = (v: number | null) => (v == null ? "" : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 2 }));
const ago = (iso: string) => formatDistanceToNowStrict(new Date(iso), { locale: ptBR, addSuffix: true });

/** Mensagem de cobrança com o link da InfinityPay: Pix ou cartão, e o pagamento confirma sozinho. */
function chargeMessage(name: string, amount: number | null, link: string): string {
  const first = name.trim().split(/\s+/)[0] ?? "";
  const total = amount ? `\nTotal: *${brl(amount)}*` : "";
  return `Oi${first ? `, ${first}` : ""}! Seu pedido da Melhoraço está separado 🙌${total}\nPague por aqui, no Pix ou cartão (a confirmação chega na hora): ${link}\n\nAssim que cair, eu já despacho 🚚`;
}

/** Link do wa.me para o número do cadastro (com 55 na frente quando falta). */
function waLink(phone: string | null, text: string): string | null {
  const d = digits(phone);
  if (d.length < 10) return null;
  const full = d.startsWith("55") ? d : `55${d}`;
  return `https://wa.me/${full}?text=${encodeURIComponent(text)}`;
}

function Section({ icon, title, hint, count, children }: { icon: React.ReactNode; title: string; hint: string; count: number; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-center gap-2">
        {icon}
        <h2 className="font-black">{title}</h2>
        <span className="text-xs font-bold rounded-full bg-slate-100 px-2 py-0.5">{count}</span>
      </div>
      <p className="text-xs text-muted-foreground">{hint}</p>
      {count ? <ul className="divide-y rounded-2xl border bg-white">{children}</ul> : <p className="text-sm text-muted-foreground px-1">Nada aqui agora. 👌</p>}
    </section>
  );
}

export function ActionList({ onOpenConversation }: { onOpenConversation: (phone: string) => void }) {
  const { user } = useAuth();
  const [charging, setCharging] = useState<string | null>(null);

  /** Gera o link da InfinityPay e copia a cobrança ou abre o WhatsApp do cliente com ela. */
  const charge = async (q: UnpaidItem, mode: "copy" | "open") => {
    if (!user) return;
    const win = mode === "open" ? window.open("", "_blank") : null; // abre já, senão o navegador bloqueia
    setCharging(q.quote_id);
    try {
      const created = await createPaymentLink({ quoteId: q.quote_id, userId: user.id, amount: q.amount ?? 0, provider: "infinitypay", clientName: q.name });
      const link = ("short_url" in created && created.short_url) || created.payment_link;
      const text = chargeMessage(q.name, q.amount, link);
      if (mode === "copy") {
        await navigator.clipboard.writeText(text);
        toast.success("Cobrança com o link de pagamento copiada");
      } else {
        const wa = waLink(q.phone, text);
        if (wa && win) win.location.href = wa;
        else win?.close();
      }
    } catch (e) {
      win?.close();
      toast.error(toErrorMessage(e, "Não foi possível gerar o link de pagamento"));
    } finally {
      setCharging(null);
    }
  };
  const actions = useQuery({
    queryKey: ["whatsapp-actions"],
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("whatsapp_action_list");
      if (error) throw error;
      return data as unknown as Actions;
    },
  });

  if (actions.isLoading) return <div className="p-4 space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>;
  if (actions.error || !actions.data) return <div className="p-6 text-sm text-destructive">Não foi possível carregar a lista do dia.</div>;
  const { awaiting, cold, unpaid } = actions.data;

  return (
    <div className="p-4 md:p-6 space-y-8 overflow-y-auto">
      <Section
        icon={<AlarmClock className="w-5 h-5 text-emerald-600" />}
        title="Esperando sua resposta"
        hint="O cliente falou por último. Quem espera há mais tempo vem primeiro."
        count={awaiting.length}
      >
        {awaiting.map((c) => (
          <li key={c.phone}>
            <button type="button" onClick={() => onOpenConversation(c.phone)} className="w-full text-left px-4 py-3 hover:bg-slate-50">
              <div className="flex justify-between gap-2">
                <span className="font-bold truncate">{c.name || formatWaPhone(c.phone)}</span>
                <span className="text-xs text-amber-700 font-bold shrink-0">{ago(c.sent_at)}</span>
              </div>
              <div className="text-sm text-muted-foreground truncate">{c.body}</div>
            </button>
          </li>
        ))}
      </Section>

      <Section
        icon={<Snowflake className="w-5 h-5 text-sky-600" />}
        title="Leads que esfriaram"
        hint="Você falou por último há mais de 24h e o orçamento segue pendente. Quando o follow-up automático está ligado, as mensagens do roteiro saem sozinhas; aqui ficam também as conversas fora do roteiro."
        count={cold.length}
      >
        {cold.map((c) => (
          <li key={c.phone}>
            <button type="button" onClick={() => onOpenConversation(c.phone)} className="w-full text-left px-4 py-3 hover:bg-slate-50">
              <div className="flex justify-between gap-2">
                <span className="font-bold truncate">{c.name || formatWaPhone(c.phone)}</span>
                <span className="text-xs text-muted-foreground shrink-0">
                  {c.followup_step ? `follow-up ${c.followup_step}/3 · ` : ""}{ago(c.sent_at)}
                </span>
              </div>
              <div className="text-sm text-muted-foreground truncate">Você: {c.body}</div>
            </button>
          </li>
        ))}
      </Section>

      <Section
        icon={<Wallet className="w-5 h-5 text-amber-600" />}
        title="Aprovados sem pagamento"
        hint="Pedidos aprovados nos últimos 90 dias sem nenhum pagamento lançado. Confira antes de cobrar: pode ser só o pagamento que não foi registrado."
        count={unpaid.length}
      >
        {unpaid.map((q) => (
          <li key={q.quote_id} className="px-4 py-3 flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="font-bold truncate">{q.name}</div>
              <div className="text-xs text-muted-foreground">
                {brl(q.amount)} · aprovado {ago(q.approved_at ?? q.created_at)}
              </div>
            </div>
            <Button variant="outline" size="sm" disabled={charging === q.quote_id} onClick={() => charge(q, "copy")} aria-label="Copiar mensagem de cobrança com o link">
              <Copy className="w-4 h-4" />
            </Button>
            {digits(q.phone).length >= 10 && (
              <Button size="sm" disabled={charging === q.quote_id} onClick={() => charge(q, "open")}>
                Cobrar <ExternalLink className="w-3.5 h-3.5 ml-1" />
              </Button>
            )}
          </li>
        ))}
      </Section>
    </div>
  );
}
