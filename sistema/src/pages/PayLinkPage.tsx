// Link curto de pagamento enviado no WhatsApp (/pagar/<código>): mostra o resumo do pedido e leva ao
// checkout da InfinitePay, onde o cliente escolhe Pix ou cartão. A confirmação chega pelo webhook.
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "react-router-dom";
import { CheckCircle2, CreditCard, Loader2, MessageCircle, QrCode } from "lucide-react";
import { FN_PREFIX, supabase } from "@/integrations/supabase/client";
import { appUrl } from "@/lib/appUrl";
import { summarizeItems, type PayLink } from "@/lib/payLink";

const WHATSAPP = "https://wa.me/5585992753337";
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export default function PayLinkPage() {
  const { code = "" } = useParams();
  const link = useQuery({
    queryKey: ["pay-link", code],
    enabled: /^[a-z0-9]{8}$/.test(code),
    queryFn: async () => {
      const { data, error } = await supabase.rpc("public_pay_link", { p_code: code });
      if (error) throw error;
      return data as unknown as PayLink | null;
    },
  });
  const data = link.data;

  // Orçamento mudou depois que o link foi gerado: cria um checkout novo com o valor atual (uma vez).
  const regenerated = useRef(false);
  const needsLink = !!data?.needs_link && !!data.quote_id;
  useEffect(() => {
    if (!needsLink || regenerated.current || !data?.quote_id) return;
    regenerated.current = true;
    supabase.functions
      .invoke(`${FN_PREFIX}infinitypay-create-link`, {
        body: { quoteId: data.quote_id, redirectUrl: `${appUrl()}/pedido/${data.quote_id}/sucesso` },
      })
      .then(({ error }) => {
        if (error) console.warn("pay-link regenerate", error.message);
        link.refetch();
      });
  }, [needsLink, data?.quote_id, link]);

  // Avisa que o cliente abriu o link (se não pagar em 2h, o robô manda um lembrete).
  const shouldMark = !!data && !data.paid && !!data.checkout_url;
  useEffect(() => {
    if (!shouldMark) return;
    supabase.rpc("pay_link_opened", { p_code: code }).then(({ error }) => {
      if (error) console.warn("pay_link_opened", error.message);
    });
  }, [shouldMark, code]);

  return (
    <main className="min-h-dvh bg-slate-50 flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-3xl bg-white border shadow-sm p-6 space-y-5">
        <div className="text-center">
          <div className="text-xl font-black tracking-tight">Melhoraço</div>
          <div className="text-xs text-muted-foreground">Números de casa em inox</div>
        </div>

        {link.isLoading || (needsLink && !data?.checkout_url) ? (
          <div className="flex justify-center py-10"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div>
        ) : !data ? (
          <Unavailable text="Não encontramos esse link de pagamento." />
        ) : data.paid ? (
          <div className="text-center space-y-2 py-4">
            <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto" />
            <div className="font-black text-lg">Pagamento confirmado</div>
            <p className="text-sm text-muted-foreground">Obrigado{data.first_name ? `, ${data.first_name}` : ""}! Já estamos preparando seu pedido.</p>
          </div>
        ) : !data.checkout_url ? (
          <Unavailable text="Esse link expirou. Fale com a gente que mandamos um novo." />
        ) : (
          <>
            <div className="space-y-1">
              {data.first_name && <p className="text-sm">Olá, <b>{data.first_name}</b>! Seu pedido:</p>}
              <ul className="text-sm text-slate-700 space-y-0.5">
                {summarizeItems(data.items).map((line) => <li key={line}>• {line}</li>)}
              </ul>
            </div>
            {data.amount != null && (
              <div className="rounded-2xl bg-slate-50 border px-4 py-3 flex items-baseline justify-between">
                <span className="text-sm text-muted-foreground">{data.kind === "sinal" ? "Sinal (50%)" : data.kind === "saldo" ? "Falta pagar" : "Total"}</span>
                <span className="text-2xl font-black tabular-nums">{brl(Number(data.amount))}</span>
              </div>
            )}
            {data.kind === "saldo" && Number(data.received) > 0 && (
              <p className="text-xs text-muted-foreground text-center -mt-2">Você já pagou {brl(Number(data.received))}. Este link é só do restante.</p>
            )}
            {data.kind === "sinal" && (
              <p className="text-xs text-muted-foreground text-center -mt-2">O restante você paga na entrega.</p>
            )}
            <a
              href={data.checkout_url}
              className="flex items-center justify-center gap-2 w-full rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-black py-4 text-base"
            >
              Pagar com Pix ou cartão
            </a>
            <div className="flex justify-center gap-4 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1"><QrCode className="w-3.5 h-3.5" /> Pix na hora</span>
              <span className="inline-flex items-center gap-1"><CreditCard className="w-3.5 h-3.5" /> Cartão de crédito</span>
            </div>
            <p className="text-[11px] text-center text-muted-foreground">Pagamento seguro pela InfinitePay. A confirmação chega automaticamente.</p>
          </>
        )}
      </div>
    </main>
  );
}

function Unavailable({ text }: { text: string }) {
  return (
    <div className="text-center space-y-4 py-4">
      <p className="text-sm text-muted-foreground">{text}</p>
      <a href={WHATSAPP} className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 text-white font-bold px-4 py-2.5 text-sm">
        <MessageCircle className="w-4 h-4" /> Falar no WhatsApp
      </a>
    </div>
  );
}
