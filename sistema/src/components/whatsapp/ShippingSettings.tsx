// Frete pelos Correios (PAC/Sedex) via Melhor Envio: configuração, token e teste de cotação. Só admin.
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, KeyRound, Loader2, Package, Save, Truck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { toErrorMessage } from "@/lib/reportError";

interface Box { height: number; width: number; length: number; base_kg: number; per_digit_kg: number }
interface Settings {
  enabled: boolean;
  origin_cep: string | null;
  boxes: Record<string, Box>;
  extra_fee: number;
  quote_text: string;
  choice_text: string;
}
interface TestResult {
  city?: string; uf?: string; local?: boolean; error?: string;
  package?: { height: number; width: number; length: number; weight: number };
  options?: Array<{ label: string; price: number; days: number | null }>;
}

const SIZES = ["15", "20", "30"] as const;
const EMPTY_BOX: Box = { height: 0, width: 0, length: 0, base_kg: 0, per_digit_kg: 0 };
const KEY = ["shipping-settings"] as const;
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const num = (v: string) => Number(v.replace(",", ".")) || 0;

export function ShippingSettings() {
  const qc = useQueryClient();
  const [form, setForm] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  const [token, setToken] = useState("");
  const [savingToken, setSavingToken] = useState(false);
  const [test, setTest] = useState({ cep: "", digitos: "3", tamanho: "15" });
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);

  const settings = useQuery({
    queryKey: KEY,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("shipping_settings").select("*").eq("id", 1).single();
      if (error) throw error;
      return data as unknown as Settings;
    },
  });
  const tokenSet = useQuery({
    queryKey: ["shipping-token-set"],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("shipping_token_set");
      if (error) throw error;
      return !!data;
    },
  });

  useEffect(() => {
    if (settings.data) setForm({ ...settings.data, boxes: settings.data.boxes ?? {} });
  }, [settings.data]);

  if (settings.error) return null; // não é admin
  if (!form) return <div className="h-40 rounded-2xl bg-slate-50 animate-pulse" />;

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setForm({ ...form, [k]: v });
  const setBox = (size: string, field: keyof Box, value: string) =>
    set("boxes", { ...form.boxes, [size]: { ...EMPTY_BOX, ...form.boxes[size], [field]: num(value) } });

  const save = async () => {
    setSaving(true);
    try {
      const { error } = await supabase.from("shipping_settings").update({
        enabled: form.enabled,
        origin_cep: form.origin_cep?.replace(/\D/g, "") || null,
        boxes: form.boxes as unknown as Json,
        extra_fee: form.extra_fee,
        quote_text: form.quote_text,
        choice_text: form.choice_text,
        updated_at: new Date().toISOString(),
      }).eq("id", 1);
      if (error) throw error;
      toast.success("Frete salvo");
      qc.invalidateQueries({ queryKey: KEY });
    } catch (e) {
      toast.error(toErrorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const saveToken = async () => {
    setSavingToken(true);
    try {
      const { error } = await supabase.rpc("set_shipping_token", { p_token: token });
      if (error) throw error;
      setToken("");
      toast.success(token.trim() ? "Token guardado" : "Token removido");
      qc.invalidateQueries({ queryKey: ["shipping-token-set"] });
    } catch (e) {
      toast.error(toErrorMessage(e));
    } finally {
      setSavingToken(false);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setResult(null);
    try {
      const { data, error } = await supabase.functions.invoke("melhoraco-frete", {
        body: { cep: test.cep, digitos: Number(test.digitos), tamanho: Number(test.tamanho) },
      });
      if (error) {
        const ctx = (error as { context?: Response }).context;
        const body = ctx ? await ctx.json().catch(() => null) : null;
        setResult(body ?? { error: error.message });
      } else setResult(data as TestResult);
    } finally {
      setTesting(false);
    }
  };

  const ready = !!form.origin_cep && !!form.boxes["15"]?.height && !!tokenSet.data;

  return (
    <section className="space-y-4 rounded-3xl border bg-white p-4 sm:p-5" aria-label="Frete pelos Correios">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <Truck className="w-5 h-5 text-primary" />
          <div>
            <h3 className="font-black">Frete pelos Correios (Melhor Envio)</h3>
            <p className="text-xs text-muted-foreground">Cliente de fora de Fortaleza e região manda o CEP depois do orçamento: o robô cota PAC e Sedex e, quando ele escolhe, soma o frete no orçamento.</p>
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm font-bold">
          Ligado
          <Switch checked={form.enabled} onCheckedChange={(v) => set("enabled", v)} disabled={!ready && !form.enabled} />
        </label>
      </div>
      {!ready && <p className="rounded-xl bg-amber-50 p-2 text-xs">Para ligar: guarde o token, o CEP de origem e a caixa de 15 cm.</p>}

      <div className="rounded-2xl border p-3 space-y-2">
        <div className="flex items-center gap-2 text-sm font-bold">
          <KeyRound className="w-4 h-4" /> Token do Melhor Envio
          {tokenSet.data && <span className="inline-flex items-center gap-1 text-emerald-700"><CheckCircle2 className="w-4 h-4" />guardado</span>}
        </div>
        <p className="text-xs text-muted-foreground">No Melhor Envio: Integrações → Área Dev / Permissões de acesso → gerar token (com permissão de cotação). Cole aqui; ele fica só no servidor e não aparece de novo.</p>
        <div className="flex gap-2">
          <Input type="password" autoComplete="off" placeholder={tokenSet.data ? "Colar um token novo para trocar" : "Cole o token aqui"} value={token} onChange={(e) => setToken(e.target.value)} />
          <Button onClick={saveToken} disabled={savingToken || !token.trim()}>{savingToken ? <Loader2 className="w-4 h-4 animate-spin" /> : "Guardar"}</Button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label className="font-bold">CEP de onde sai a encomenda</Label>
          <Input inputMode="numeric" placeholder="60000-000" value={form.origin_cep ?? ""} onChange={(e) => set("origin_cep", e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label className="font-bold">Acréscimo por envio (R$)</Label>
          <Input inputMode="decimal" value={String(form.extra_fee ?? 0).replace(".", ",")} onChange={(e) => set("extra_fee", num(e.target.value))} />
          <p className="text-xs text-muted-foreground">Embalagem ou margem, somado ao PAC e ao Sedex.</p>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center gap-2 text-sm font-bold"><Package className="w-4 h-4" /> Caixa por tamanho do número</div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr><th className="text-left font-normal py-1">Tamanho</th><th className="font-normal">Altura (cm)</th><th className="font-normal">Largura (cm)</th><th className="font-normal">Comprimento (cm)</th><th className="font-normal">Peso da caixa (kg)</th><th className="font-normal">Peso por algarismo (kg)</th></tr>
            </thead>
            <tbody>
              {SIZES.map((size) => {
                const b = { ...EMPTY_BOX, ...form.boxes[size] };
                return (
                  <tr key={size}>
                    <td className="py-1 font-bold">{size} cm</td>
                    {(["height", "width", "length", "base_kg", "per_digit_kg"] as const).map((f) => (
                      <td key={f} className="px-1"><Input className="h-8" inputMode="decimal" value={b[f] ? String(b[f]).replace(".", ",") : ""} onChange={(e) => setBox(size, f, e.target.value)} /></td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">Sem caixa de 20 ou 30 cm, o robô usa a de 15 cm.</p>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1.5">
          <Label className="font-bold">Mensagem com as opções</Label>
          <p className="text-xs text-muted-foreground">{"{cidade}, {uf} e {opcoes} (uma linha para PAC e outra para Sedex)."}</p>
          <Textarea rows={5} value={form.quote_text} onChange={(e) => set("quote_text", e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label className="font-bold">Quando o cliente escolhe</Label>
          <p className="text-xs text-muted-foreground">{"{servico}, {frete}, {prazo} e {total}. Mantenha “Seu orçamento Melhoraço” e “por *{total}*” para o fechamento seguir."}</p>
          <Textarea rows={5} value={form.choice_text} onChange={(e) => set("choice_text", e.target.value)} />
        </div>
      </div>

      <div className="flex justify-end">
        <Button onClick={save} disabled={saving}>{saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}<span className="ml-1">Salvar frete</span></Button>
      </div>

      <div className="rounded-2xl bg-slate-50 p-3 space-y-2">
        <div className="text-sm font-bold">Testar cotação</div>
        <div className="flex flex-wrap gap-2 items-end">
          <label className="space-y-1"><span className="text-xs text-muted-foreground">CEP do cliente</span><Input className="w-36" inputMode="numeric" value={test.cep} onChange={(e) => setTest({ ...test, cep: e.target.value })} /></label>
          <label className="space-y-1"><span className="text-xs text-muted-foreground">Algarismos</span><Input className="w-20" inputMode="numeric" value={test.digitos} onChange={(e) => setTest({ ...test, digitos: e.target.value })} /></label>
          <label className="space-y-1"><span className="text-xs text-muted-foreground">Tamanho</span>
            <select className="h-10 rounded-md border bg-white px-2 text-sm" value={test.tamanho} onChange={(e) => setTest({ ...test, tamanho: e.target.value })}>
              {SIZES.map((s) => <option key={s} value={s}>{s} cm</option>)}
            </select>
          </label>
          <Button variant="outline" onClick={runTest} disabled={testing || test.cep.replace(/\D/g, "").length !== 8}>{testing ? <Loader2 className="w-4 h-4 animate-spin" /> : "Cotar"}</Button>
        </div>
        <p className="text-xs text-muted-foreground">Salve antes de testar: a cotação usa o que está gravado.</p>
        {result && (
          <div className="text-sm space-y-1">
            {result.city && <div><b>{result.city}/{result.uf}</b>{result.local ? " — Fortaleza e região: entrega própria, o robô não cota Correios" : ""}</div>}
            {result.package && <div className="text-xs text-muted-foreground">Caixa {result.package.height}×{result.package.width}×{result.package.length} cm, {result.package.weight.toLocaleString("pt-BR")} kg</div>}
            {result.options?.map((o) => <div key={o.label}>{o.label}: <b>{brl(o.price)}</b>{o.days ? ` · ${o.days} dias úteis` : ""}</div>)}
            {result.error && <div className="text-red-700">{result.error}</div>}
          </div>
        )}
      </div>
    </section>
  );
}
