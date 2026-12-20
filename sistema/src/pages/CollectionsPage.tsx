// Cobranças: parcelas no boleto em aberto, por cliente, com cobrança pelo WhatsApp e baixa com a data do pagamento.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Copy, ExternalLink, Link2, Loader2, MessageCircle, ReceiptText, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { MainLayout } from "@/components/MainLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { confirmAction } from "@/lib/confirmAction";
import { toErrorMessage } from "@/lib/reportError";
import { cn } from "@/lib/utils";
import { openWhatsApp } from "@/lib/whatsappTemplates";
import { createQuotePayment, deleteQuotePaymentsByNote, quotePaymentsKey } from "@/lib/quotePayments";
import { queryKeys } from "@/lib/queryKeys";
import { appUrl } from "@/lib/appUrl";
import {
  chargeMessage, daysLate, dueOf, groupByQuote, installmentsUrl, matchesFilter, stateOf,
  type CollectionClient, type CollectionFilter, type CollectionGroup, type Installment,
} from "@/lib/collections";

type Row = Installment & { client: CollectionClient | null; payCode: string | null };

const KEY = ["collections"] as const;

const FILTERS: Array<{ id: CollectionFilter; label: string }> = [
  { id: "atrasadas", label: "Atrasadas" },
  { id: "proximas", label: "Vencem em 15 dias" },
  { id: "abertas", label: "Todas em aberto" },
  { id: "pagas", label: "Pagas" },
];

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
/** Meio-dia de Fortaleza no dia escolhido, para a data não "voltar um dia" no fuso. */
const noonOf = (day: string) => new Date(`${day}T12:00:00-03:00`).toISOString();
const ledgerNote = (i: Installment) => `Parcela ${i.installment_number}/${i.total_installments}`;

async function fetchCollections(): Promise<Row[]> {
  const { data, error } = await supabase
    .from("cash_flow_transactions")
    .select("id, quote_id, amount, status, due_date, transaction_date, paid_at, installment_number, total_installments")
    .eq("type", "income")
    .not("installment_number", "is", null)
    .order("due_date", { ascending: true });
  if (error) throw error;
  const rows = (data ?? []) as Installment[];
  const ids = [...new Set(rows.map((r) => r.quote_id).filter(Boolean))] as string[];
  const clients = new Map<string, CollectionClient | null>();
  if (ids.length) {
    const { data: quotes, error: qErr } = await supabase
      .from("quotes")
      .select("id, client:client_id(name, phone)")
      .in("id", ids);
    if (qErr) throw qErr;
    for (const q of (quotes ?? []) as unknown as Array<{ id: string; client: CollectionClient | null }>) clients.set(q.id, q.client);
  }
  // Código curto do link de pagamento das parcelas (/parcelas/<código>), um por pedido.
  const codes = new Map<string, string | null>();
  await Promise.all(ids.map(async (id) => {
    const { data: code, error: cErr } = await supabase.rpc("installments_pay_code" as never, { p_quote: id } as never);
    codes.set(id, cErr ? null : (code as unknown as string | null));
  }));
  return rows.map((r) => ({
    ...r,
    amount: Number(r.amount),
    client: r.quote_id ? clients.get(r.quote_id) ?? null : null,
    payCode: r.quote_id ? codes.get(r.quote_id) ?? null : null,
  }));
}

function StateChip({ i }: { i: Installment }) {
  const s = stateOf(i);
  const d = daysLate(i);
  const text = s === "paga" ? `paga em ${new Date(i.paid_at ?? i.transaction_date).toLocaleDateString("pt-BR")}`
    : s === "vencida" ? `${d} ${d === 1 ? "dia" : "dias"} de atraso`
    : s === "vence_hoje" ? "vence hoje"
    : `vence em ${-d} ${d === -1 ? "dia" : "dias"}`;
  return (
    <span className={cn("rounded-full px-2 py-0.5 text-xs font-bold whitespace-nowrap",
      s === "paga" ? "bg-emerald-100 text-emerald-700"
        : s === "vencida" ? (d > 30 ? "bg-red-600 text-white" : "bg-red-100 text-red-700")
        : s === "vence_hoje" ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-600")}>
      {text}
    </span>
  );
}

function ClientCard({ g, filter, busy, onPay, onReopen }: {
  g: CollectionGroup; filter: CollectionFilter; busy: string | null;
  onPay: (g: CollectionGroup, i: Installment, day: string) => void;
  onReopen: (g: CollectionGroup, i: Installment) => void;
}) {
  const [payDay, setPayDay] = useState<Record<string, string>>({});
  const name = g.client?.name?.trim() || "Cliente sem nome";
  const phone = g.client?.phone?.trim() || null;
  const visible = g.installments.filter((i) => matchesFilter(i, filter));
  const payCode = (g.installments[0] as Row | undefined)?.payCode ?? null;
  const payUrl = payCode ? installmentsUrl(appUrl(), payCode) : null;
  const message = chargeMessage(g, new Date(), payUrl);

  const charge = () => {
    if (!openWhatsApp(phone, message)) toast.error("Cliente sem telefone. Copie a mensagem e envie pelo celular.");
  };
  const copyText = async (text: string, ok: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(ok);
    } catch {
      toast.error("Não consegui copiar. Selecione o texto da prévia.");
    }
  };
  const copy = () => copyText(message, "Mensagem copiada");

  return (
    <li className="rounded-2xl border bg-white p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-black text-lg truncate">{name}</div>
          <div className="text-xs text-muted-foreground">{phone ?? "sem telefone cadastrado"} · pedido #{g.quoteId.slice(0, 8)}</div>
        </div>
        <div className="text-right">
          {g.overdue > 0 && <div className="text-sm font-black text-red-600">{brl(g.overdue)} vencido</div>}
          <div className="text-xs text-muted-foreground">{brl(g.open)} em aberto</div>
        </div>
      </div>

      <ul className="divide-y rounded-xl border">
        {visible.map((i) => {
          const paid = stateOf(i) === "paga";
          const day = payDay[i.id] ?? today();
          return (
            <li key={i.id} className="flex flex-wrap items-center gap-2 p-2">
              <ReceiptText className="w-4 h-4 text-muted-foreground shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-bold">Parcela {i.installment_number}/{i.total_installments} · {brl(Number(i.amount))}</div>
                <div className="text-xs text-muted-foreground">vence {new Date(dueOf(i)).toLocaleDateString("pt-BR")}</div>
              </div>
              <StateChip i={i} />
              {paid ? (
                <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => onReopen(g, i)} title="Reabrir parcela">
                  <RotateCcw className="w-4 h-4" />
                </Button>
              ) : (
                <div className="flex items-center gap-1">
                  <Input type="date" value={day} max={today()} aria-label="Data do pagamento"
                    onChange={(e) => setPayDay((s) => ({ ...s, [i.id]: e.target.value }))} className="h-8 w-[9.5rem] text-xs" />
                  <Button size="sm" disabled={!!busy || !day} onClick={() => onPay(g, i, day)}>
                    {busy === i.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <><CheckCircle2 className="w-4 h-4 mr-1" /> Paga</>}
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {g.open > 0 && (
        <details className="rounded-xl bg-slate-50 p-3 text-sm">
          <summary className="cursor-pointer font-bold">Ver mensagem de cobrança</summary>
          <pre className="mt-2 whitespace-pre-wrap font-sans text-sm">{message}</pre>
        </details>
      )}

      <div className="flex flex-wrap gap-2">
        {g.open > 0 && (
          <>
            <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700" onClick={charge} disabled={!phone}>
              <MessageCircle className="w-4 h-4 mr-1" /> Cobrar no WhatsApp
            </Button>
            <Button size="sm" variant="outline" onClick={copy}><Copy className="w-4 h-4 mr-1" /> Copiar mensagem</Button>
            {payUrl && (
              <Button size="sm" variant="outline" onClick={() => copyText(payUrl, "Link de pagamento copiado")}>
                <Link2 className="w-4 h-4 mr-1" /> Copiar link de pagamento
              </Button>
            )}
          </>
        )}
        <Button size="sm" variant="outline" asChild>
          <Link to={`/quotes/${g.quoteId}`}><ExternalLink className="w-4 h-4 mr-1" /> Abrir pedido</Link>
        </Button>
      </div>
    </li>
  );
}

export default function CollectionsPage() {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<CollectionFilter>("atrasadas");
  const [busy, setBusy] = useState<string | null>(null);
  const query = useQuery({ queryKey: KEY, queryFn: fetchCollections });

  const rows = useMemo(() => query.data ?? [], [query.data]);
  const all = useMemo(() => groupByQuote(rows), [rows]);
  const groups = useMemo(() => all.filter((g) => g.installments.some((i) => matchesFilter(i, filter))), [all, filter]);
  const totals = useMemo(() => {
    const sum = (f: CollectionFilter) => rows.filter((i) => matchesFilter(i, f)).reduce((a, i) => a + Number(i.amount || 0), 0);
    return { atrasadas: sum("atrasadas"), proximas: sum("proximas"), abertas: sum("abertas"), clientes: all.filter((g) => g.overdue > 0).length };
  }, [rows, all]);

  const refresh = (quoteId: string) => Promise.all([
    qc.invalidateQueries({ queryKey: KEY }),
    qc.invalidateQueries({ queryKey: queryKeys.quoteReceivables(quoteId) }),
    qc.invalidateQueries({ queryKey: quotePaymentsKey(quoteId) }),
    qc.invalidateQueries({ queryKey: ["quote-payments-all"] }),
    qc.invalidateQueries({ queryKey: ["receivables"] }),
    qc.invalidateQueries({ queryKey: ["cash-flow"] }),
  ]);

  const pay = async (g: CollectionGroup, i: Installment, day: string) => {
    setBusy(i.id);
    try {
      const paidAt = noonOf(day);
      const { error } = await supabase.rpc("set_quote_receivable_status", { p_receivable_id: i.id, p_status: "pago", p_paid_at: paidAt });
      if (error) throw error;
      // Também lança em "Pagamentos" do pedido, para o pedido mostrar o recebido e o recibo parcial.
      const registered = await createQuotePayment({ quoteId: g.quoteId, kind: "parcial", amount: Number(i.amount), paidAt, method: "Boleto", note: ledgerNote(i), onBlocked: "skip" });
      if (registered.excessAmount > 0) {
        toast.warning(`Parcela ${i.installment_number}/${i.total_installments} baixada, mas o pedido já estava recebido: o excedente não somou no recebido. Confira em Eventos de pagamento.`);
      } else {
        toast.success(`Parcela ${i.installment_number}/${i.total_installments} paga em ${new Date(paidAt).toLocaleDateString("pt-BR")}`);
      }
      await refresh(g.quoteId);
    } catch (e) {
      toast.error(toErrorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const reopen = async (g: CollectionGroup, i: Installment) => {
    if (!(await confirmAction({ title: `Reabrir a parcela ${i.installment_number}/${i.total_installments}?`, description: "Ela volta para em aberto e sai do fluxo de caixa e dos pagamentos do pedido.", confirmLabel: "Reabrir" }))) return;
    setBusy(i.id);
    try {
      const { error } = await supabase.rpc("set_quote_receivable_status", { p_receivable_id: i.id, p_status: "pendente" });
      if (error) throw error;
      await deleteQuotePaymentsByNote(g.quoteId, ledgerNote(i));
      toast.success("Parcela reaberta");
      await refresh(g.quoteId);
    } catch (e) {
      toast.error(toErrorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <MainLayout>
      <div className="p-4 md:p-8 space-y-6 max-w-4xl">
        <header className="space-y-1">
          <h1 className="text-3xl font-black tracking-tight">Cobranças</h1>
          <p className="text-sm text-muted-foreground">Parcelas no boleto: quem está atrasado, quanto falta e a mensagem pronta para cobrar.</p>
        </header>

        <section className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="rounded-2xl border bg-red-50 border-red-200 p-4">
            <div className="text-xs font-bold text-red-700">Vencido</div>
            <div className="text-xl font-black text-red-700">{brl(totals.atrasadas)}</div>
          </div>
          <div className="rounded-2xl border bg-white p-4">
            <div className="text-xs font-bold text-muted-foreground">Clientes atrasados</div>
            <div className="text-xl font-black">{totals.clientes}</div>
          </div>
          <div className="rounded-2xl border bg-amber-50 border-amber-200 p-4">
            <div className="text-xs font-bold text-amber-800">Vence em 15 dias</div>
            <div className="text-xl font-black text-amber-800">{brl(totals.proximas)}</div>
          </div>
          <div className="rounded-2xl border bg-white p-4">
            <div className="text-xs font-bold text-muted-foreground">Total a receber</div>
            <div className="text-xl font-black">{brl(totals.abertas)}</div>
          </div>
        </section>

        <nav className="flex flex-wrap gap-2" aria-label="Filtro">
          {FILTERS.map((f) => (
            <Button key={f.id} size="sm" variant={filter === f.id ? "default" : "outline"} onClick={() => setFilter(f.id)}>{f.label}</Button>
          ))}
        </nav>

        {query.isLoading ? (
          <div className="flex items-center gap-2 text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Carregando parcelas…</div>
        ) : query.error ? (
          <div className="text-sm text-red-600">Não consegui carregar as parcelas: {toErrorMessage(query.error)}</div>
        ) : groups.length === 0 ? (
          <div className="rounded-2xl border bg-white p-8 text-center text-sm text-muted-foreground">
            {filter === "atrasadas" ? "Nenhuma parcela atrasada. 🎉" : "Nada por aqui."}
          </div>
        ) : (
          <ul className="space-y-4">
            {groups.map((g) => <ClientCard key={g.quoteId} g={g} filter={filter} busy={busy} onPay={pay} onReopen={reopen} />)}
          </ul>
        )}

        <p className="text-xs text-muted-foreground">
          O link de pagamento abre uma página onde o cliente escolhe as parcelas e paga no Pix; a baixa é automática.
          As parcelas aparecem aqui quando o pedido é no boleto e as parcelas foram geradas no pedido (“Provisionar parcelas”).
          Marcar como paga usa a data escolhida no fluxo de caixa e lança o pagamento no pedido.
        </p>
      </div>
    </MainLayout>
  );
}
