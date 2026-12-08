import { useState } from "react";
import { Loader2, Ruler } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useLandingSizes } from "@/hooks/useLandingCatalog";
import { sizeLabel } from "@/lib/catalog";
import { formatCurrency } from "@/lib/formatQuote";
import { reportError } from "@/lib/reportError";
import { cn } from "@/lib/utils";

const INOX = /^n[uú]meros de inox (15|20|30)\s*cm/i;
const SIZES = ["15 cm", "20 cm", "30 cm"];

interface Props {
  quote: {
    id: string;
    client_view_token?: string | null;
    quote_items?: Array<{ product_name?: string | null; quantity?: number | null }> | null;
  };
  onUpdated: () => Promise<void> | void;
}

/** Página do orçamento: troca o tamanho dos números (15, 20 ou 30 cm); o prazo e o total acompanham. */
export function QuoteSizePicker({ quote, onUpdated }: Props) {
  const sizes = useLandingSizes().filter((p) => SIZES.includes(sizeLabel(p.name)));
  const [saving, setSaving] = useState<string | null>(null);
  const inox = (quote.quote_items ?? []).filter((i) => INOX.test(i.product_name ?? ""));
  if (!inox.length || sizes.length < 2 || !quote.client_view_token) return null;

  const current = sizeLabel(inox[0].product_name);
  const digits = inox.reduce((n, i) => n + Number(i.quantity || 0), 0);

  const choose = async (label: string) => {
    if (label === current || saving) return;
    setSaving(label);
    try {
      const { data, error } = await supabase.rpc("change_public_quote_size" as never, {
        p_quote_id: quote.id,
        p_token: quote.client_view_token,
        p_size: Number.parseInt(label, 10),
      } as never);
      if (error) throw error;
      const res = data as { ok?: boolean; reason?: string } | null;
      if (!res?.ok) throw new Error(res?.reason ?? "erro");
      await onUpdated();
    } catch (e) {
      reportError(e, { scope: "public-quote/size", fallbackMessage: "Não conseguimos trocar o tamanho. Tente de novo." });
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="space-y-2">
      <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest flex items-center gap-1.5">
        <Ruler className="w-3 h-3" /> Tamanho dos números
      </p>
      <div role="radiogroup" aria-label="Tamanho dos números" className="grid grid-cols-3 gap-2">
        {sizes.map((p) => {
          const label = sizeLabel(p.name);
          const active = label === current;
          return (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={!!saving}
              onClick={() => choose(label)}
              className={cn(
                "min-h-[72px] rounded-lg border-2 p-2 text-center transition-colors",
                active ? "border-green-600 bg-green-50" : "border-slate-200 hover:border-slate-400",
              )}
            >
              <span className="block font-extrabold text-slate-900">{saving === label ? <Loader2 className="w-4 h-4 animate-spin inline" /> : label}</span>
              <span className="block text-xs font-bold text-slate-700">{formatCurrency(digits * Number(p.price))}</span>
              <span className="block text-[11px] text-slate-500">{label === "15 cm" ? "Pronto em 24h" : "7 dias úteis"}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
