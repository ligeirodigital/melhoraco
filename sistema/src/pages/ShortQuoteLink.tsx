import { useEffect, useState } from "react";
import { Navigate, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

/** Link curto do orçamento (/o/<código>): abre a página do orçamento (/p/q_<id>_<token>). */
export default function ShortQuoteLink() {
  const { code = "" } = useParams();
  const [slug, setSlug] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    if (!/^[a-z0-9]{8}$/i.test(code)) {
      setSlug(null);
      return;
    }
    supabase.rpc("public_quote_slug" as never, { p_code: code } as never).then(({ data, error }) => {
      setSlug(error ? null : ((data as unknown as string | null) ?? null));
    });
  }, [code]);

  if (slug) return <Navigate to={`/p/${slug}`} replace />;
  if (slug === null) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6 text-center text-slate-600">
        Link do orçamento não encontrado. Fale com a Melhoraço pelo WhatsApp.
      </div>
    );
  }
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-950 text-white">
      <Loader2 className="w-8 h-8 animate-spin" />
    </div>
  );
}
