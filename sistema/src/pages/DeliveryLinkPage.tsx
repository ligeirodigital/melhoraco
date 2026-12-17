// Link do motoboy (/entrega/<token>), aberto sem login no celular do motoboy: dados da entrega, QR do
// checkout da InfinitePay com o saldo do pedido (o cliente escaneia e paga) e "Confirmar entrega".
// A baixa vem do webhook (reconsulta a InfinitePay); a tela acompanha o status a cada poucos segundos.
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useParams } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Loader2, MapPin, MessageCircle, Phone, QrCode, Truck } from "lucide-react";
import { FN_PREFIX, supabase } from "@/integrations/supabase/client";
import { appUrl } from "@/lib/appUrl";
import { DELIVERY_TOKEN_RE, formatPhone, mapsUrl, phoneWithCountry, type DeliveryLink } from "@/lib/deliveryLink";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const hora = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

export default function DeliveryLinkPage() {
  const { token = "" } = useParams();
  const valid = DELIVERY_TOKEN_RE.test(token);
  const link = useQuery({
    queryKey: ["delivery-link", token],
    enabled: valid,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("public_delivery_link", { p_token: token });
      if (error) throw error;
      return data as unknown as DeliveryLink | null;
    },
    // Enquanto não pagou, confere o status a cada 4 s (a baixa chega pelo webhook).
    refetchInterval: (q) => {
      const d = q.state.data as DeliveryLink | null | undefined;
      return d && d.status === "ok" && !d.paid ? 4000 : false;
    },
    refetchOnWindowFocus: true,
  });
  const data = link.data;

  const charge = useMutation({
    mutationFn: async () => {
      const { data: out, error } = await supabase.functions.invoke(`${FN_PREFIX}infinitypay-create-link`, {
        body: { kind: "motoboy", deliveryToken: token, redirectUrl: appUrl() },
      });
      if (error) {
        // A função devolve o motivo no corpo (pago, expirado…): mostra a mensagem dela quando houver.
        const ctx = (error as { context?: Response }).context;
        const body = ctx ? await ctx.json().catch(() => null) : null;
        throw new Error(body?.error ?? "Não foi possível gerar a cobrança. Tente de novo.");
      }
      return out as { checkout_url: string; amount: number };
    },
    onSettled: () => link.refetch(),
  });

  const confirm = useMutation({
    mutationFn: async () => {
      const { data: out, error } = await supabase.rpc("delivery_confirm", { p_token: token });
      const res = out as unknown as { ok: boolean; error?: string } | null;
      if (error || !res?.ok) throw new Error("Não foi possível confirmar. Tente de novo.");
    },
    onSettled: () => link.refetch(),
  });

  const checkoutUrl = (data?.status === "ok" && !data.paid ? data.checkout_url : null) ?? null;
  const qr = useQrDataUrl(checkoutUrl);

  return (
    <main className="min-h-dvh bg-slate-50 flex items-start sm:items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-3xl bg-white border shadow-sm p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-lg font-black tracking-tight">Melhoraço</div>
            <div className="text-xs text-muted-foreground">Entrega</div>
          </div>
          <Truck className="w-6 h-6 text-slate-400" />
        </div>

        {!valid ? (
          <Notice icon="alert" title="Link inválido" text="Confira se o link foi copiado inteiro." />
        ) : link.isLoading ? (
          <div className="flex justify-center py-10"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div>
        ) : link.isError ? (
          <Notice icon="alert" title="Erro ao carregar" text="Verifique a internet e toque em tentar de novo." action={{ label: "Tentar de novo", onClick: () => link.refetch() }} />
        ) : !data ? (
          <Notice icon="alert" title="Link não encontrado" text="Peça um link novo para a loja." />
        ) : data.status === "expired" ? (
          <Notice icon="alert" title="Link expirado" text="Esse link valia 7 dias. Peça um novo para a loja." />
        ) : data.status === "revoked" ? (
          <Notice icon="alert" title="Link cancelado" text="A loja cancelou este link. Peça um novo." />
        ) : (
          <>
            <section className="space-y-2">
              {data.client_name && <div className="text-base font-black">{data.client_name}</div>}
              {data.address ? (
                <>
                  <p className="text-sm text-slate-700">{data.address}</p>
                  <a href={mapsUrl(data.address)} target="_blank" rel="noopener noreferrer"
                    className="flex items-center justify-center gap-2 w-full rounded-2xl border-2 border-slate-200 font-bold py-3 text-sm">
                    <MapPin className="w-4 h-4" /> Abrir no Maps
                  </a>
                </>
              ) : (
                <p className="text-sm text-amber-700">Sem endereço cadastrado. Ligue para o cliente.</p>
              )}
              {phoneWithCountry(data.phone) && (
                <div className="grid grid-cols-2 gap-2">
                  <a href={`tel:+${phoneWithCountry(data.phone)}`} className="flex items-center justify-center gap-2 rounded-2xl border-2 border-slate-200 font-bold py-3 text-sm">
                    <Phone className="w-4 h-4" /> Ligar
                  </a>
                  <a href={`https://wa.me/${phoneWithCountry(data.phone)}`} target="_blank" rel="noopener noreferrer"
                    className="flex items-center justify-center gap-2 rounded-2xl border-2 border-emerald-200 text-emerald-700 font-bold py-3 text-sm">
                    <MessageCircle className="w-4 h-4" /> WhatsApp
                  </a>
                </div>
              )}
              {formatPhone(data.phone) && <p className="text-xs text-center text-muted-foreground">{formatPhone(data.phone)}</p>}
            </section>

            {data.paid ? (
              <div className="rounded-2xl bg-emerald-50 border border-emerald-200 text-center space-y-1 py-5">
                <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto" />
                <div className="font-black text-lg text-emerald-800">Pagamento confirmado</div>
                <p className="text-sm text-emerald-700">{data.paid_via_motoboy ? "Pago via motoboy." : "Pedido já estava pago. Não precisa cobrar."}</p>
              </div>
            ) : (
              <section className="space-y-3">
                <div className="rounded-2xl bg-slate-50 border px-4 py-3 flex items-baseline justify-between">
                  <span className="text-sm text-muted-foreground">Receber na entrega</span>
                  <span className="text-2xl font-black tabular-nums">{brl(Number(data.amount))}</span>
                </div>
                {checkoutUrl ? (
                  <div className="text-center space-y-2">
                    {qr ? (
                      <img src={qr} alt="QR para o cliente pagar" className="mx-auto w-64 h-64 rounded-xl border" />
                    ) : (
                      <div className="mx-auto w-64 h-64 flex items-center justify-center"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div>
                    )}
                    <p className="text-sm font-bold">Peça para o cliente escanear com a câmera do celular</p>
                    <p className="text-xs text-muted-foreground">Ele paga no Pix ou no cartão. Esta tela muda sozinha quando o pagamento cair.</p>
                    <div className="flex items-center justify-center gap-2 text-xs text-slate-500">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" /> Aguardando pagamento…
                    </div>
                    <a href={checkoutUrl} target="_blank" rel="noopener noreferrer" className="block text-xs underline text-slate-500">
                      Abrir a página de pagamento neste celular
                    </a>
                  </div>
                ) : (
                  <button type="button" onClick={() => charge.mutate()} disabled={charge.isPending}
                    className="flex items-center justify-center gap-2 w-full rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-black py-4 text-base">
                    {charge.isPending ? <Loader2 className="w-5 h-5 animate-spin" /> : <QrCode className="w-5 h-5" />}
                    Gerar QR Pix
                  </button>
                )}
                {charge.isError && <p className="text-sm text-center text-red-600">{(charge.error as Error).message}</p>}
              </section>
            )}

            <section className="pt-1">
              {data.delivery_confirmed_at ? (
                <div className="flex items-center justify-center gap-2 text-sm font-bold text-emerald-700">
                  <CheckCircle2 className="w-4 h-4" /> Entrega confirmada em {hora(data.delivery_confirmed_at)}
                </div>
              ) : (
                <ConfirmDelivery onConfirm={() => confirm.mutate()} pending={confirm.isPending} unpaid={!data.paid} />
              )}
              {confirm.isError && <p className="text-sm text-center text-red-600 mt-2">{(confirm.error as Error).message}</p>}
            </section>
          </>
        )}
      </div>
    </main>
  );
}

/** Botão de confirmar com segunda etapa (evita toque sem querer); avisa se ainda não pagou. */
function ConfirmDelivery({ onConfirm, pending, unpaid }: { onConfirm: () => void; pending: boolean; unpaid: boolean }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" onClick={() => setAsking(true)}
        className="w-full rounded-2xl border-2 border-slate-900 font-black py-3.5 text-sm uppercase tracking-wide">
        Confirmar entrega
      </button>
    );
  }
  return (
    <div className="rounded-2xl border-2 border-slate-900 p-3 space-y-2 text-center">
      <p className="text-sm font-bold">Entregou o pedido ao cliente?</p>
      {unpaid && <p className="text-xs text-amber-700">Atenção: o pagamento ainda não caiu.</p>}
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={() => setAsking(false)} className="rounded-xl border font-bold py-2.5 text-sm">Voltar</button>
        <button type="button" onClick={onConfirm} disabled={pending}
          className="rounded-xl bg-slate-900 text-white font-bold py-2.5 text-sm disabled:opacity-60">
          {pending ? "Salvando…" : "Sim, entreguei"}
        </button>
      </div>
    </div>
  );
}

function Notice({ title, text, action }: { icon: "alert"; title: string; text: string; action?: { label: string; onClick: () => void } }) {
  return (
    <div className="text-center space-y-3 py-6">
      <AlertTriangle className="w-10 h-10 text-amber-500 mx-auto" />
      <div className="font-black">{title}</div>
      <p className="text-sm text-muted-foreground">{text}</p>
      {action && (
        <button type="button" onClick={action.onClick} className="rounded-xl bg-slate-900 text-white font-bold px-4 py-2.5 text-sm">{action.label}</button>
      )}
    </div>
  );
}

/** QR do checkout gerado no próprio aparelho (biblioteca carregada só nesta página). */
function useQrDataUrl(text: string | null): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setSrc(null);
    if (!text) return;
    import("qrcode")
      .then((QR) => QR.toDataURL(text, { width: 512, margin: 2, errorCorrectionLevel: "M" }))
      .then((url) => { if (alive) setSrc(url); })
      .catch((e) => console.warn("qr", e));
    return () => { alive = false; };
  }, [text]);
  return src;
}
