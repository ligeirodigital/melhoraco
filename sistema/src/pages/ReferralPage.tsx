import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { Gift, Loader2, MessageCircle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import logo from "@/assets/logo.jfif";
import { WHATSAPP_LINK, WHATSAPP_NUMBER } from "@/components/reseller/ResellerData";
import { referralMessage, referrerLabel } from "@/lib/referralPage";

type Referral = { code: string; first_name: string | null; discount_pct: number };

/**
 * Página de indicação (/i/<código>), mandada no pós-venda: "a Anna te indicou", campo do número
 * da casa e botão que abre o WhatsApp com a mensagem pronta (o robô aplica o desconto pelo código).
 */
export default function ReferralPage() {
  const { code = "" } = useParams();
  const [ref, setRef] = useState<Referral | null | undefined>(undefined);
  const [house, setHouse] = useState("");

  useEffect(() => {
    if (!/^[a-z]{2,10}\d{2}$/i.test(code)) {
      setRef(null);
      return;
    }
    supabase.rpc("public_referral" as never, { p_code: code } as never).then(({ data, error }) => {
      setRef(error || !data ? null : (data as unknown as Referral));
    });
  }, [code]);

  if (ref === undefined) {
    return (
      <div className="min-h-screen grid place-items-center bg-white">
        <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
      </div>
    );
  }

  const who = referrerLabel(ref?.first_name ?? null);
  const pct = ref?.discount_pct ?? 10;
  const href = ref
    ? `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(referralMessage(ref.first_name, ref.code, house))}`
    : WHATSAPP_LINK;

  return (
    <div className="min-h-screen bg-white text-slate-900">
      <Helmet>
        <title>{`Indicação Melhoraço | ${pct}% de desconto`}</title>
        <meta name="robots" content="noindex" />
      </Helmet>
      <main className="mx-auto max-w-md px-5 py-10 space-y-7">
        <div className="flex items-center gap-2">
          <img src={logo} alt="Melhoraço" width={36} height={36} className="rounded-lg" />
          <span className="font-black tracking-tight">MELHORAÇO</span>
        </div>

        {ref ? (
          <>
            <div className="space-y-3">
              <span className="inline-flex items-center gap-2 rounded-full bg-green-50 text-green-700 px-3 py-1 text-sm font-bold">
                <Gift className="w-4 h-4" /> {pct}% de desconto
              </span>
              <h1 className="text-3xl font-black leading-tight">{who} te indicou a Melhoraço! 🎁</h1>
              <p className="text-slate-600">
                Números de casa em inox que não enferrujam e não desbotam. Pela indicação, você ganha{" "}
                <strong>{pct}% de desconto</strong> no seu pedido.
              </p>
            </div>

            <label className="block space-y-2">
              <span className="text-sm font-bold">Qual o número da sua casa?</span>
              <input
                value={house}
                onChange={(e) => setHouse(e.target.value.slice(0, 20))}
                inputMode="text"
                placeholder="Ex.: 125 ou 125-A"
                className="w-full h-14 rounded-xl border-2 border-slate-200 px-4 text-lg font-bold focus:border-green-600 outline-none"
              />
            </label>
          </>
        ) : (
          <div className="space-y-2">
            <h1 className="text-2xl font-black">Indicação não encontrada</h1>
            <p className="text-slate-600">Esse código não está mais valendo. Chame a gente no WhatsApp que a gente te atende.</p>
          </div>
        )}

        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center justify-center gap-2 h-14 rounded-xl bg-green-600 text-white text-base font-bold shadow-lg hover:bg-green-500"
        >
          <MessageCircle className="w-5 h-5" /> {ref ? "Pedir meu orçamento no WhatsApp" : "Falar no WhatsApp"}
        </a>
        {ref && <p className="text-xs text-center text-slate-400">Código de indicação: {ref.code}</p>}
      </main>
    </div>
  );
}
