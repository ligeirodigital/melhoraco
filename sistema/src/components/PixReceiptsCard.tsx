// Comprovantes de Pix mandados no WhatsApp esperando conferência. A IA lê; quem confirma é o atendente.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, ExternalLink, Receipt, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { confirmAction } from "@/lib/confirmAction";
import { toErrorMessage } from "@/lib/reportError";
import { cn } from "@/lib/utils";

interface PixReceiptRow {
  id: string;
  quote_id: string;
  storage_path: string | null;
  expected_total: number | null;
  amount: number | null;
  paid_at_text: string | null;
  payer: string | null;
  receiver: string | null;
  receiver_key: string | null;
  txid: string | null;
  bank: string | null;
  matches_total: boolean | null;
  matches_receiver: boolean | null;
  created_at: string;
  quote: { client: { name: string | null } | null } | null;
}

const KEY = ["pix-receipts-pending"] as const;
const brl = (v: number | null) => (v == null ? "—" : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));

function Check({ ok, yes, no, unknown }: { ok: boolean | null; yes: string; no: string; unknown: string }) {
  const Icon = ok ? CheckCircle2 : AlertTriangle;
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold",
      ok ? "bg-emerald-50 text-emerald-700" : ok === false ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-700")}>
      <Icon className="w-3.5 h-3.5" />{ok ? yes : ok === false ? no : unknown}
    </span>
  );
}

function ReceiptItem({ r, onDecide, busy }: { r: PixReceiptRow; onDecide: (r: PixReceiptRow, ok: boolean) => void; busy: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!r.storage_path) return;
    supabase.storage.from("comprovantes-pix").createSignedUrl(r.storage_path, 600).then(({ data }) => setUrl(data?.signedUrl ?? null));
  }, [r.storage_path]);
  return (
    <li className="rounded-2xl border p-3 flex gap-3">
      {url ? (
        <a href={url} target="_blank" rel="noreferrer" className="shrink-0" title="Abrir o comprovante">
          <img src={url} alt="Comprovante de Pix" className="w-20 h-28 object-cover rounded-xl border" />
        </a>
      ) : <div className="w-20 h-28 shrink-0 rounded-xl bg-slate-100" />}
      <div className="min-w-0 flex-1 space-y-1.5 text-sm">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-black">{r.quote?.client?.name?.trim() || "Cliente"}</span>
          <span className="text-muted-foreground">pagou <b className="text-slate-900">{brl(r.amount)}</b> · pedido {brl(r.expected_total)}</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Check ok={r.matches_total} yes="Valor confere" no="Valor diferente" unknown="Valor não lido" />
          <Check ok={r.matches_receiver} yes="Recebedor é a loja" no="Recebedor diferente" unknown="Recebedor não lido" />
        </div>
        <div className="text-xs text-muted-foreground">
          {[r.paid_at_text, r.payer && `de ${r.payer}`, r.receiver && `para ${r.receiver}`, r.receiver_key, r.bank].filter(Boolean).join(" · ")}
        </div>
        <p className="text-xs text-muted-foreground">Confira no extrato ou no app do banco antes de confirmar.</p>
        <div className="flex flex-wrap gap-2 pt-1">
          <Button size="sm" disabled={busy} onClick={() => onDecide(r, true)}><CheckCircle2 className="w-4 h-4" /><span className="ml-1">Caiu, confirmar</span></Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onDecide(r, false)}><XCircle className="w-4 h-4" /><span className="ml-1">Não caiu</span></Button>
          <Button size="sm" variant="ghost" asChild><Link to={`/quotes/${r.quote_id}`}>Pedido <ExternalLink className="w-3.5 h-3.5 ml-1" /></Link></Button>
        </div>
      </div>
    </li>
  );
}

export function PixReceiptsCard() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const receipts = useQuery({
    queryKey: KEY,
    retry: false,
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("pix_receipts")
        .select("id, quote_id, storage_path, expected_total, amount, paid_at_text, payer, receiver, receiver_key, txid, bank, matches_total, matches_receiver, created_at, quote:quote_id(client:client_id(name))")
        .eq("status", "pendente")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as unknown as PixReceiptRow[];
    },
  });

  const decide = async (r: PixReceiptRow, ok: boolean) => {
    if (ok && !(await confirmAction({
      title: "Confirmar o pagamento?",
      // Comprovante menor que o pedido vira pagamento parcial: o pedido só fica Pago quando o total entrar.
      description: r.amount != null && r.expected_total != null && Number(r.amount) < Number(r.expected_total) - 0.009
        ? `Registra ${brl(r.amount)} como recebido no pedido de ${r.quote?.client?.name ?? "cliente"} (total ${brl(r.expected_total)}). O pedido continua com o restante a receber.`
        : `O pedido de ${r.quote?.client?.name ?? "cliente"} passa para Pago (${brl(r.amount ?? r.expected_total)}) e o cliente recebe o aviso de pagamento confirmado.`,
      confirmLabel: "Confirmar",
    }))) return;
    setBusy(r.id);
    try {
      const { error } = await supabase.rpc("decide_pix_receipt", { p_id: r.id, p_ok: ok });
      if (error) throw error;
      toast.success(ok ? "Pagamento confirmado" : "Comprovante marcado como não recebido");
      await qc.invalidateQueries({ queryKey: KEY });
    } catch (e) {
      toast.error(toErrorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const list = receipts.data ?? [];
  if (receipts.error || list.length === 0) return null;
  return (
    <section id="comprovantes" className="rounded-3xl border-2 border-amber-300 bg-white p-4 space-y-3" aria-label="Comprovantes de Pix para conferir">
      <div className="flex items-center gap-2">
        <Receipt className="w-5 h-5 text-amber-600" />
        <h2 className="font-black">{list.length === 1 ? "1 comprovante de Pix para conferir" : `${list.length} comprovantes de Pix para conferir`}</h2>
      </div>
      <p className="text-xs text-muted-foreground">Clientes que pagaram na chave do celular. A leitura é automática, mas o dinheiro só é confirmado por você.</p>
      <ul className="space-y-2">{list.map((r) => <ReceiptItem key={r.id} r={r} onDecide={decide} busy={busy === r.id} />)}</ul>
    </section>
  );
}
