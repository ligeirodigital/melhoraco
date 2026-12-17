import React, { useMemo, useState } from "react";
import { AlertTriangle, Plus, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import type { DbClient, DbCourier, FullQuote } from "@/lib/cloudStore";
import {
  DELIVERY_METHODS,
  onlyDigits,
  pickDefaultQuote,
  quotesForClient,
  validateNewCourier,
  type DeliveryMethod,
} from "@/lib/logisticsExpense";

export interface LogisticsExpenseValue {
  clientId: string | null;
  /** undefined = ainda não escolheu; null = "sem pedido" (escolha explícita). */
  quoteId: string | null | undefined;
  deliveryMethod: DeliveryMethod | "";
  courierId: string | null;
}

export const emptyLogisticsValue: LogisticsExpenseValue = {
  clientId: null,
  quoteId: undefined,
  deliveryMethod: "",
  courierId: null,
};

interface Props {
  value: LogisticsExpenseValue;
  onChange: (value: LogisticsExpenseValue) => void;
  clients: DbClient[];
  quotes: FullQuote[];
  couriers: DbCourier[];
  onCreateCourier: (name: string, phone: string) => Promise<DbCourier>;
}

const labelClass = "text-xs font-black uppercase tracking-widest text-slate-400";
const inputClass = "h-12 sm:h-14 rounded-2xl border-slate-100 bg-slate-50 focus:bg-white transition-all font-bold";
const selectClass = "h-12 sm:h-14 rounded-2xl border-slate-100 bg-slate-50 font-bold";

const quoteLabel = (q: FullQuote) => {
  const date = new Date(q.approved_at || q.created_at).toLocaleDateString("pt-BR");
  const kind = q.delivery_type === "retirada" ? "retirada" : "entrega";
  return `#${q.id.slice(0, 8)} · ${date} · ${q.status} · ${kind}`;
};

/**
 * Campos extras da despesa de logística: cliente (busca), pedido do cliente,
 * forma de entrega e motoboy (com cadastro inline) quando a forma é Motoboy.
 */
export const LogisticsExpenseFields = ({ value, onChange, clients, quotes, couriers, onCreateCourier }: Props) => {
  const [clientSearch, setClientSearch] = useState("");
  const [showNewCourier, setShowNewCourier] = useState(false);
  const [newCourierName, setNewCourierName] = useState("");
  const [newCourierPhone, setNewCourierPhone] = useState("");
  const [savingCourier, setSavingCourier] = useState(false);

  const selectedClient = clients.find((c) => c.id === value.clientId) || null;
  const clientQuotes = useMemo(
    () => (value.clientId ? quotesForClient(quotes, value.clientId) : []),
    [quotes, value.clientId],
  );
  const activeCouriers = couriers.filter((c) => c.active);
  // Motoboy já vinculado mas desativado continua visível ao editar.
  const courierOptions =
    value.courierId && !activeCouriers.some((c) => c.id === value.courierId)
      ? [...activeCouriers, ...couriers.filter((c) => c.id === value.courierId)]
      : activeCouriers;

  const searchResults = useMemo(() => {
    const term = clientSearch.trim().toLowerCase();
    const digits = onlyDigits(clientSearch);
    if (!term) return [];
    return clients
      .filter(
        (c) =>
          c.name?.toLowerCase().includes(term) ||
          (digits.length >= 4 && onlyDigits(c.phone || "").includes(digits)),
      )
      .slice(0, 8);
  }, [clients, clientSearch]);

  const pickClient = (client: DbClient) => {
    setClientSearch("");
    // Pré-seleciona o pedido aprovado de entrega mais recente do cliente.
    const defaultQuote = pickDefaultQuote(quotes, client.id);
    onChange({ ...value, clientId: client.id, quoteId: defaultQuote?.id ?? null });
  };

  const handleCreateCourier = async () => {
    const problem = validateNewCourier(newCourierName, newCourierPhone);
    if (problem) return toast.error(problem);
    setSavingCourier(true);
    try {
      const courier = await onCreateCourier(newCourierName.trim(), onlyDigits(newCourierPhone));
      onChange({ ...value, courierId: courier.id });
      setShowNewCourier(false);
      setNewCourierName("");
      setNewCourierPhone("");
    } catch {
      // O erro já é mostrado pela mutation (toast).
    } finally {
      setSavingCourier(false);
    }
  };

  return (
    <div className="col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6 rounded-3xl border border-slate-100 bg-slate-50/60 p-4 sm:p-6">
      <div className="col-span-2 space-y-2 relative">
        <Label className={labelClass}>Cliente *</Label>
        {selectedClient ? (
          <div className="flex items-center gap-2">
            <div className={`${inputClass} flex-1 flex items-center px-4 bg-white border`}>
              {selectedClient.name}
              {selectedClient.phone ? <span className="ml-2 text-slate-400 font-medium">{selectedClient.phone}</span> : null}
            </div>
            <Button
              type="button"
              variant="ghost"
              aria-label="Trocar cliente"
              className="h-12 w-12 rounded-2xl"
              onClick={() => onChange({ ...value, clientId: null, quoteId: undefined })}
            >
              <X className="w-4 h-4" />
            </Button>
          </div>
        ) : (
          <>
            <div className="relative">
              <Search className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
              <Input
                value={clientSearch}
                onChange={(e) => setClientSearch(e.target.value)}
                placeholder="Buscar cliente por nome ou telefone..."
                className={`${inputClass} pl-11 bg-white`}
              />
            </div>
            {searchResults.length > 0 && (
              <div className="absolute z-20 left-0 right-0 mt-2 rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden">
                {searchResults.map((client) => (
                  <button
                    key={client.id}
                    type="button"
                    className="w-full text-left px-4 py-3 font-bold text-slate-900 hover:bg-slate-50"
                    onClick={() => pickClient(client)}
                  >
                    {client.name}
                    {client.phone ? <span className="ml-2 text-slate-400 font-medium">{client.phone}</span> : null}
                  </button>
                ))}
              </div>
            )}
            {clientSearch.trim() && searchResults.length === 0 && (
              <p className="text-sm font-medium text-slate-400">Nenhum cliente encontrado.</p>
            )}
          </>
        )}
      </div>

      <div className="space-y-2">
        <Label className={labelClass}>Pedido *</Label>
        <Select
          value={value.quoteId === undefined ? "" : value.quoteId ?? "__none__"}
          onValueChange={(v) => onChange({ ...value, quoteId: v === "__none__" ? null : v })}
          disabled={!value.clientId}
        >
          <SelectTrigger className={selectClass}>
            <SelectValue placeholder={value.clientId ? "Selecione o pedido..." : "Escolha o cliente primeiro"} />
          </SelectTrigger>
          <SelectContent className="rounded-2xl">
            {clientQuotes.map((q) => (
              <SelectItem key={q.id} value={q.id}>{quoteLabel(q)}</SelectItem>
            ))}
            <SelectItem value="__none__">Sem pedido</SelectItem>
          </SelectContent>
        </Select>
        {value.quoteId === null && (
          <p className="flex items-start gap-1.5 text-xs font-bold text-amber-600">
            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            Sem pedido, este custo não entra no lucro por pedido (aparece só como logística sem pedido no mês).
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label className={labelClass}>Forma de entrega *</Label>
        <Select
          value={value.deliveryMethod}
          onValueChange={(v: string) =>
            onChange({
              ...value,
              deliveryMethod: v as DeliveryMethod,
              courierId: v === "motoboy" ? value.courierId : null,
            })
          }
        >
          <SelectTrigger className={selectClass}>
            <SelectValue placeholder="Selecione..." />
          </SelectTrigger>
          <SelectContent className="rounded-2xl">
            {DELIVERY_METHODS.map((m) => (
              <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {value.deliveryMethod === "motoboy" && (
        <div className="col-span-2 space-y-2">
          <Label className={labelClass}>Motoboy *</Label>
          {!showNewCourier ? (
            <div className="flex gap-2">
              <Select
                value={value.courierId ?? ""}
                onValueChange={(v) => onChange({ ...value, courierId: v })}
              >
                <SelectTrigger className={`${selectClass} flex-1`}>
                  <SelectValue placeholder="Selecione o motoboy..." />
                </SelectTrigger>
                <SelectContent className="rounded-2xl">
                  {courierOptions.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}{c.active ? "" : " (desativado)"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                type="button"
                variant="outline"
                className="h-12 sm:h-14 rounded-2xl font-black px-4 gap-1 shrink-0"
                onClick={() => setShowNewCourier(true)}
              >
                <Plus className="w-4 h-4" /> NOVO
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto_auto] gap-2">
              <Input
                value={newCourierName}
                onChange={(e) => setNewCourierName(e.target.value)}
                placeholder="Nome do motoboy"
                className={`${inputClass} bg-white`}
              />
              <Input
                value={newCourierPhone}
                onChange={(e) => setNewCourierPhone(e.target.value)}
                placeholder="Telefone com DDD"
                inputMode="tel"
                className={`${inputClass} bg-white`}
              />
              <Button
                type="button"
                className="h-12 sm:h-14 rounded-2xl font-black px-5"
                disabled={savingCourier}
                onClick={handleCreateCourier}
              >
                {savingCourier ? "SALVANDO..." : "CADASTRAR"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="h-12 sm:h-14 rounded-2xl font-black px-4"
                onClick={() => setShowNewCourier(false)}
              >
                CANCELAR
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
