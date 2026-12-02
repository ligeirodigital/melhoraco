import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Loader2, Plus } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { formatCurrency } from "@/lib/formatQuote";
import { reportError } from "@/lib/reportError";
import { cn } from "@/lib/utils";

export type Accessory = { id: string; name: string; description?: string | null; price: number; image_url?: string | null; in_quote: boolean };

interface Props {
  quoteId: string;
  token: string;
  onChanged: () => Promise<void> | void;
}

/** Acessórios para quem vai instalar sozinho (silicone, broca, gabarito): entra no pedido com um toque. */
export function PublicAccessories({ quoteId, token, onChanged }: Props) {
  const [items, setItems] = useState<Accessory[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc("get_public_accessories" as never, { p_quote_id: quoteId, p_token: token } as never);
    if (!error && Array.isArray(data)) setItems(data as unknown as Accessory[]);
  }, [quoteId, token]);

  useEffect(() => { load(); }, [load]);

  const toggle = async (a: Accessory) => {
    setBusy(a.id);
    try {
      const { data, error } = await supabase.rpc("toggle_public_quote_accessory" as never, {
        p_quote_id: quoteId, p_token: token, p_product_id: a.id, p_on: !a.in_quote,
      } as never);
      if (error) throw error;
      const res = data as { ok?: boolean; reason?: string } | null;
      if (!res?.ok) throw new Error(res?.reason || "update_failed");
      setItems((list) => list.map((x) => (x.id === a.id ? { ...x, in_quote: !a.in_quote } : x)));
      await onChanged();
    } catch (e) {
      reportError(e, { scope: "public-checkout/accessory", fallbackMessage: "Não conseguimos atualizar o pedido. Tente de novo." });
    } finally {
      setBusy(null);
    }
  };

  if (!items.length) return null;
  return (
    <div className="space-y-2">
      <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Vai instalar você mesmo? Leve junto</p>
      <div className="space-y-2">
        {items.map((a) => (
          <button
            key={a.id}
            type="button"
            role="switch"
            aria-checked={a.in_quote}
            disabled={busy !== null}
            onClick={() => toggle(a)}
            className={cn(
              "w-full min-h-[52px] flex items-center justify-between gap-3 rounded-lg border-2 p-3 text-left transition-colors",
              a.in_quote ? "border-green-600 bg-green-50" : "border-slate-200 hover:border-slate-400",
            )}
          >
            <span className="min-w-0">
              <span className="block font-bold text-slate-900 text-sm">{a.name}</span>
              {a.description && <span className="block text-xs text-slate-500 truncate">{a.description}</span>}
            </span>
            <span className="flex items-center gap-2 font-bold text-sm text-slate-900 shrink-0">
              + {formatCurrency(Number(a.price))}
              {busy === a.id ? <Loader2 className="w-5 h-5 animate-spin" /> : a.in_quote ? <CheckCircle2 className="w-5 h-5 text-green-600" /> : <Plus className="w-5 h-5 text-slate-400" />}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
