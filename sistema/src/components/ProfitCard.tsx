// Lucro real por pedido (só admin): venda − material − taxa do cartão − anúncio − custo de entrega.
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Coins, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { toErrorMessage } from "@/lib/reportError";

interface ProfitOrder {
  id: string; client: string | null; origin: string | null; sold_on: string; payment: string;
  revenue: number; material: number; fee: number; ads: number; profit: number;
  delivery?: number; delivery_cost?: number;
}
interface Profit {
  month: string; ad_spend: number; sales: number; revenue: number; material: number; fees: number; profit: number;
  delivery?: number; delivery_cost?: number; delivery_unlinked?: number;
  settings: { card_fee_1x: number; card_fee_2x: number; card_fee_3x: number };
  orders: ProfitOrder[];
}

const brl = (v: number) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const monthStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
const monthLabel = (d: Date) => d.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });

export function ProfitCard() {
  const qc = useQueryClient();
  const [month, setMonth] = useState(() => monthStart(new Date()));
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ ads: "", fee1: "", fee2: "", fee3: "" });
  const [saving, setSaving] = useState(false);

  const profit = useQuery({
    queryKey: ["order-profit", iso(month)],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("order_profit", { p_month: iso(month) });
      if (error) throw error;
      return data as unknown as Profit;
    },
  });
  if (profit.error) return null; // não é admin
  const p = profit.data;
  const margin = p && p.revenue ? Math.round((p.profit / p.revenue) * 100) : 0;
  const isCurrent = iso(month) === iso(monthStart(new Date()));

  const openEdit = () => {
    if (!p) return;
    setForm({
      ads: String(p.ad_spend ?? 0).replace(".", ","),
      fee1: String(p.settings.card_fee_1x).replace(".", ","),
      fee2: String(p.settings.card_fee_2x).replace(".", ","),
      fee3: String(p.settings.card_fee_3x).replace(".", ","),
    });
    setEditing(true);
  };
  const num = (v: string) => Number(v.replace(/\./g, "").replace(",", ".")) || 0;
  const save = async () => {
    setSaving(true);
    try {
      const { error: e1 } = await supabase.from("ad_spend").upsert({ month: iso(month), channel: "meta", amount: num(form.ads), updated_at: new Date().toISOString() });
      if (e1) throw e1;
      const { error: e2 } = await supabase.from("profit_settings").update({
        card_fee_1x: num(form.fee1), card_fee_2x: num(form.fee2), card_fee_3x: num(form.fee3), updated_at: new Date().toISOString(),
      }).eq("id", 1);
      if (e2) throw e2;
      toast.success("Salvo");
      setEditing(false);
      qc.invalidateQueries({ queryKey: ["order-profit"] });
    } catch (e) {
      toast.error(toErrorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const tiles = p ? [
    { label: "Faturado", value: brl(p.revenue), sub: `${p.sales} ${p.sales === 1 ? "venda" : "vendas"}` },
    { label: "Material", value: `− ${brl(p.material)}` },
    { label: "Taxas do cartão", value: `− ${brl(p.fees)}` },
    { label: "Anúncio", value: `− ${brl(p.ad_spend)}`, sub: p.sales ? `${brl(p.ad_spend / p.sales)} por venda` : undefined },
    { label: "Entrega", value: `− ${brl((p.delivery || 0) + (p.delivery_cost || 0))}` },
  ] : [];

  return (
    <section className="rounded-3xl border bg-white p-4 sm:p-5 space-y-4" aria-label="Lucro real por pedido">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Coins className="w-5 h-5 text-emerald-600" />
          <div>
            <div className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Lucro real</div>
            <div className="text-sm text-muted-foreground">Venda − material − taxa do cartão − anúncio − entrega</div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" aria-label="Mês anterior" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}><ChevronLeft className="w-4 h-4" /></Button>
          <span className="text-sm font-bold capitalize w-36 text-center">{monthLabel(month)}</span>
          <Button variant="ghost" size="icon" aria-label="Próximo mês" disabled={isCurrent} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}><ChevronRight className="w-4 h-4" /></Button>
          <Button variant="ghost" size="icon" aria-label="Ajustar anúncio e taxas" onClick={openEdit}><Settings2 className="w-4 h-4" /></Button>
        </div>
      </div>

      {editing && (
        <div className="rounded-2xl border bg-slate-50 p-3 grid grid-cols-2 sm:grid-cols-5 gap-2 items-end text-sm">
          <label className="space-y-1 col-span-2 sm:col-span-1"><span className="text-xs text-muted-foreground">Anúncio no mês, com imposto (R$)</span>
            <Input value={form.ads} onChange={(e) => setForm({ ...form, ads: e.target.value })} inputMode="decimal" /></label>
          <label className="space-y-1"><span className="text-xs text-muted-foreground">Cartão 1x (%)</span>
            <Input value={form.fee1} onChange={(e) => setForm({ ...form, fee1: e.target.value })} inputMode="decimal" /></label>
          <label className="space-y-1"><span className="text-xs text-muted-foreground">Cartão 2x (%)</span>
            <Input value={form.fee2} onChange={(e) => setForm({ ...form, fee2: e.target.value })} inputMode="decimal" /></label>
          <label className="space-y-1"><span className="text-xs text-muted-foreground">Cartão 3x (%)</span>
            <Input value={form.fee3} onChange={(e) => setForm({ ...form, fee3: e.target.value })} inputMode="decimal" /></label>
          <div className="flex gap-2 col-span-2 sm:col-span-1">
            <Button size="sm" onClick={save} disabled={saving}>Salvar</Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancelar</Button>
          </div>
          <p className="col-span-2 sm:col-span-5 text-xs text-muted-foreground">O anúncio da Meta entra sozinho todo dia (gasto + imposto, aba Resultados); só mude à mão se precisar corrigir. Taxas da InfinitePay pelo link de pagamento; confira no app as do seu plano. Pix e dinheiro não têm taxa.</p>
        </div>
      )}

      {!p ? (
        <div className="h-24 rounded-xl bg-slate-50 animate-pulse" />
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
            {tiles.map((t) => (
              <div key={t.label} className="rounded-2xl bg-slate-50 p-3">
                <div className="text-xs text-muted-foreground">{t.label}</div>
                <div className="text-lg font-black tabular-nums">{t.value}</div>
                {t.sub && <div className="text-xs text-muted-foreground">{t.sub}</div>}
              </div>
            ))}
            <div className={cn("rounded-2xl p-3 col-span-2 sm:col-span-1", p.profit >= 0 ? "bg-emerald-50" : "bg-red-50")}>
              <div className="text-xs text-muted-foreground">Lucro por pedido (com anúncio e taxas)</div>
              <div className={cn("text-lg font-black tabular-nums", p.profit >= 0 ? "text-emerald-700" : "text-red-700")}>{brl(p.profit)}</div>
              <div className="text-xs text-muted-foreground">{margin}% do faturado</div>
            </div>
          </div>

          {p.orders.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground border-b">
                    <th className="py-2 pr-3 font-bold">Pedido</th>
                    <th className="py-2 px-2 font-bold text-right">Venda</th>
                    <th className="py-2 px-2 font-bold text-right">Material</th>
                    <th className="py-2 px-2 font-bold text-right">Taxa</th>
                    <th className="py-2 px-2 font-bold text-right">Anúncio</th>
                    <th className="py-2 px-2 font-bold text-right">Taxa de entrega</th>
                    <th className="py-2 pl-2 font-bold text-right">Lucro</th>
                  </tr>
                </thead>
                <tbody>
                  {p.orders.map((o) => (
                    <tr key={o.id} className="border-b last:border-0">
                      <td className="py-2 pr-3">
                        <Link to={`/quotes/${o.id}`} className="font-bold hover:underline line-clamp-1">{o.client || "Cliente"}</Link>
                        <div className="text-xs text-muted-foreground">
                          {new Date(`${o.sold_on}T12:00:00`).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} · {o.payment}{o.origin ? ` · ${o.origin}` : ""}
                        </div>
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums">{brl(o.revenue)}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-muted-foreground">{brl(o.material)}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-muted-foreground">{brl(o.fee)}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-muted-foreground">{brl(o.ads)}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-muted-foreground">
                        {(o.delivery || 0) + (o.delivery_cost || 0) > 0 ? `− ${brl((o.delivery || 0) + (o.delivery_cost || 0))}` : "—"}
                      </td>
                      <td className={cn("py-2 pl-2 text-right tabular-nums font-bold", o.profit < 0 && "text-red-600")}>{brl(o.profit)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="pt-2 text-xs text-muted-foreground">O anúncio do mês é dividido igualmente entre as vendas. A taxa de entrega é o custo lançado na despesa de logística do pedido.</p>
              {(p.delivery_unlinked || 0) > 0 && (
                <p className="pt-1 text-xs text-muted-foreground">Logística sem pedido no mês: {brl(p.delivery_unlinked || 0)} (não entra no lucro por pedido)</p>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
