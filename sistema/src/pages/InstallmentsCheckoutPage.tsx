// Checkout de parcelas (/parcelas/<código>): o cliente vê as parcelas do boleto, escolhe quais pagar e paga com
// Pix (ou cartão) pela InfinitePay. A baixa de cada parcela chega sozinha pelo aviso de pagamento (webhook).
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useParams, useSearchParams } from "react-router-dom";
import { CheckCircle2, CreditCard, Loader2, MessageCircle, QrCode } from "lucide-react";
import { FN_PREFIX, supabase } from "@/integrations/supabase/client";
import { appUrl } from "@/lib/appUrl";
import { cn } from "@/lib/utils";
import { defaultSelection, type PublicInstallment } from "@/lib/collections";

const WHATSAPP = "https://wa.me/5585992753337";
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dateBr = (iso: string) => new Date(iso).toLocaleDateString("pt-BR");

interface Data {
  first_name: string | null;
  installments: PublicInstallment[];
}

export default function InstallmentsCheckoutPage() {
  const { code = "" } = useParams();
  const [params] = useSearchParams();
  const returned = params.get("pago") === "1";
  const valid = /^[a-z0-9]{8}$/.test(code);

  const query = useQuery({
    queryKey: ["public-installments", code],
    enabled: valid,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("public_installments" as never, { p_code: code } as never);
      if (error) throw error;
      const d = data as unknown as Data | null;
      return d ? { ...d, installments: (d.installments ?? []).map((i) => ({ ...i, amount: Number(i.amount) })) } : null;
    },
    // Voltou do pagamento: confere a cada 5 s até a baixa chegar.
    refetchInterval: returned ? 5000 : false,
  });
  const data = query.data;
  const items = useMemo(() => [...(data?.installments ?? [])].sort((a, b) => a.number - b.number), [data]);
  const open = items.filter((i) => !i.paid);

  const [selected, setSelected] = useState<string[] | null>(null);
  useEffect(() => {
    if (selected === null && items.length) setSelected(defaultSelection(items));
  }, [items, selected]);
  const chosen = (selected ?? []).filter((id) => open.some((i) => i.id === id));
  const total = open.filter((i) => chosen.includes(i.id)).reduce((a, i) => a + i.amount, 0);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = (id: string) => setSelected((s) => (s ?? []).includes(id) ? (s ?? []).filter((x) => x !== id) : [...(s ?? []), id]);

  const pay = async () => {
    setBusy(true);
    setError(null);
    try {
      const { data: out, error: err } = await supabase.functions.invoke(`${FN_PREFIX}infinitypay-create-link`, {
        body: { kind: "parcelas", payCode: code, receivableIds: chosen, redirectUrl: `${appUrl()}/parcelas/${code}` },
      });
      if (err || !out?.url) throw new Error(out?.error || "Não foi possível gerar o pagamento");
      window.location.href = out.url;
    } catch (e) {
      setError((e as Error).message || "Não foi possível gerar o pagamento. Tente de novo.");
      setBusy(false);
      query.refetch();
    }
  };

  return (
    <main className="min-h-dvh bg-slate-50 flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-3xl bg-white border shadow-sm p-6 space-y-5">
        <div className="text-center">
          <div className="text-xl font-black tracking-tight">Melhoraço</div>
          <div className="text-xs text-muted-foreground">Números de casa em inox</div>
        </div>

        {!valid || (!query.isLoading && !data) ? (
          <Unavailable text="Não encontramos esse link. Fale com a gente que mandamos um novo." />
        ) : query.isLoading ? (
          <div className="flex justify-center py-10"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div>
        ) : open.length === 0 ? (
          <div className="text-center space-y-2 py-4">
            <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto" />
            <div className="font-black text-lg">Tudo pago!</div>
            <p className="text-sm text-muted-foreground">Obrigado{data?.first_name ? `, ${data.first_name}` : ""}! Não há parcelas em aberto.</p>
          </div>
        ) : (
          <>
            {returned && (
              <div className="rounded-2xl bg-emerald-50 border border-emerald-200 p-3 text-sm text-emerald-800 flex items-start gap-2">
                <Loader2 className="w-4 h-4 animate-spin mt-0.5 shrink-0" />
                <span>Recebemos seu pagamento e estamos confirmando. As parcelas pagas aparecem com ✓ em instantes.</span>
              </div>
            )}
            <p className="text-sm">
              Olá{data?.first_name ? <>, <b>{data.first_name}</b></> : ""}! Escolha as parcelas que quer pagar agora:
            </p>
            <ul className="space-y-2">
              {items.map((i) => {
                const late = !i.paid && new Date(i.due_date) < new Date(new Date().toDateString());
                const on = chosen.includes(i.id);
                return (
                  <li key={i.id}>
                    <button
                      type="button"
                      disabled={i.paid || busy}
                      onClick={() => toggle(i.id)}
                      className={cn("w-full rounded-2xl border px-4 py-3 flex items-center gap-3 text-left",
                        i.paid ? "bg-slate-50 text-slate-400" : on ? "border-emerald-500 bg-emerald-50" : "bg-white")}
                    >
                      <span className={cn("h-5 w-5 rounded-md border-2 grid place-items-center shrink-0",
                        i.paid ? "border-emerald-400 bg-emerald-400" : on ? "border-emerald-600 bg-emerald-600" : "border-slate-300")}>
                        {(i.paid || on) && <CheckCircle2 className="w-4 h-4 text-white" />}
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="block font-bold text-sm">Parcela {i.number}/{i.total}</span>
                        <span className={cn("block text-xs", late ? "text-red-600 font-semibold" : "text-muted-foreground")}>
                          {i.paid ? `paga${i.paid_at ? ` em ${dateBr(i.paid_at)}` : ""}` : `${late ? "venceu" : "vence"} em ${dateBr(i.due_date)}`}
                        </span>
                      </span>
                      <span className="font-black tabular-nums">{brl(i.amount)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>

            <div className="rounded-2xl bg-slate-50 border px-4 py-3 flex items-baseline justify-between">
              <span className="text-sm text-muted-foreground">Total a pagar</span>
              <span className="text-2xl font-black tabular-nums">{brl(total)}</span>
            </div>

            {error && <p className="text-sm text-red-600 text-center">{error}</p>}

            <button
              type="button"
              onClick={pay}
              disabled={busy || chosen.length === 0}
              className="flex items-center justify-center gap-2 w-full rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-black py-4 text-base"
            >
              {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <QrCode className="w-5 h-5" />}
              {chosen.length === 0 ? "Escolha uma parcela" : `Pagar ${brl(total)} com Pix`}
            </button>
            <div className="flex justify-center gap-4 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1"><QrCode className="w-3.5 h-3.5" /> Pix na hora</span>
              <span className="inline-flex items-center gap-1"><CreditCard className="w-3.5 h-3.5" /> ou cartão</span>
            </div>
            <p className="text-[11px] text-center text-muted-foreground">Pagamento seguro pela InfinitePay. A baixa das parcelas é automática.</p>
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
