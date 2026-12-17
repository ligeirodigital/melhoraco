/**
 * Despesa de logística (passo 3 da logística/motoboy).
 *
 * A categoria "Logistica" é gravada em `direct_expenses` (não em
 * `cash_flow_transactions`), porque é de lá que a RPC `order_profit` soma o
 * custo de entrega por pedido (`category = 'Logistica'` + `quote_id`) e a DRE
 * já conta `direct_expenses` na linha de logística. Gravar nos dois lugares
 * contaria o mesmo dinheiro duas vezes na DRE.
 */

export type DeliveryMethod = "motoboy" | "uber_flash" | "99_entrega" | "correios";

export const DELIVERY_METHODS: { value: DeliveryMethod; label: string }[] = [
  { value: "motoboy", label: "Motoboy" },
  { value: "uber_flash", label: "Uber Flash" },
  { value: "99_entrega", label: "99 Entrega" },
  { value: "correios", label: "Correios" },
];

/** Nome exato que a RPC do lucro real procura em direct_expenses.category. */
export const LOGISTICS_CATEGORY = "Logistica";

export function deliveryMethodLabel(method?: string | null): string | null {
  return DELIVERY_METHODS.find((m) => m.value === method)?.label ?? null;
}

const normalize = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();

/** Aceita "Logistica", "Logística" e variações de caixa/espaço. */
export function isLogisticsCategory(category?: string | null): boolean {
  return !!category && normalize(category) === "logistica";
}

export const onlyDigits = (value: string) => value.replace(/\D/g, "");

export interface LogisticsExpenseInput {
  clientId?: string | null;
  /** undefined = ainda não escolheu; null = "sem pedido" (escolha explícita). */
  quoteId?: string | null;
  deliveryMethod?: DeliveryMethod | "" | null;
  courierId?: string | null;
}

/**
 * Validação do front, alinhada às travas do banco:
 * motoboy exige courier_id; os outros métodos exigem courier_id nulo.
 * Retorna a mensagem de erro ou null quando está tudo certo.
 */
export function validateLogisticsExpense(input: LogisticsExpenseInput): string | null {
  if (!input.clientId) return "Informe o cliente da entrega.";
  if (input.quoteId === undefined)
    return "Escolha o pedido do cliente (ou \"sem pedido\", sabendo que não entra no lucro por pedido).";
  if (!input.deliveryMethod) return "Informe a forma de entrega.";
  if (!DELIVERY_METHODS.some((m) => m.value === input.deliveryMethod))
    return "Forma de entrega inválida.";
  if (input.deliveryMethod === "motoboy" && !input.courierId)
    return "Selecione o motoboy (ou cadastre um novo).";
  if (input.deliveryMethod !== "motoboy" && input.courierId)
    return "Motoboy só pode ser informado quando a forma de entrega é Motoboy.";
  return null;
}

/** Descrição pré-preenchida (editável): "Entrega — <cliente> — <forma>". */
export function buildLogisticsDescription(
  clientName?: string | null,
  method?: DeliveryMethod | "" | null,
): string {
  const label = deliveryMethodLabel(method);
  if (!clientName && !label) return "";
  return ["Entrega", clientName || null, label].filter(Boolean).join(" — ");
}

export interface QuoteLike {
  id: string;
  client_id: string;
  status?: string | null;
  delivery_type?: string | null;
  created_at: string;
  approved_at?: string | null;
}

const quoteTime = (q: QuoteLike) =>
  new Date(q.approved_at || q.created_at).getTime() || 0;

/** Pedidos do cliente, recentes primeiro. */
export function quotesForClient<T extends QuoteLike>(quotes: T[], clientId: string): T[] {
  return quotes
    .filter((q) => q.client_id === clientId)
    .sort((a, b) => quoteTime(b) - quoteTime(a));
}

/**
 * Pedido pré-selecionado: o aprovado de entrega mais recente do cliente
 * (delivery_type diferente de "retirada"). Sem nenhum, null ("sem pedido").
 */
export function pickDefaultQuote<T extends QuoteLike>(quotes: T[], clientId: string): T | null {
  return (
    quotesForClient(quotes, clientId).find(
      (q) => q.status === "aprovado" && q.delivery_type !== "retirada",
    ) ?? null
  );
}

export function validateNewCourier(name: string, phone: string): string | null {
  if (!name.trim()) return "Informe o nome do motoboy.";
  const digits = onlyDigits(phone);
  if (digits.length < 10 || digits.length > 13)
    return "Informe o telefone do motoboy com DDD (só números).";
  return null;
}
