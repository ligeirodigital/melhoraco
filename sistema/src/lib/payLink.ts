export interface PayLink {
  quote_id?: string;
  /** O checkout guardado não bate com o total atual do orçamento: a página gera um novo. */
  needs_link?: boolean;
  first_name: string | null;
  paid: boolean;
  amount: number | null;
  items: { name: string; quantity: number }[];
  checkout_url: string | null;
  /** "sinal" quando o link é dos 50% de entrada; "saldo" quando já entrou uma parte e o link é só do restante. */
  kind?: "total" | "sinal" | "saldo" | null;
  /** Quanto já foi pago (pagamentos lançados no pedido). */
  received?: number | null;
}

/** "Números de inox 15 cm (7)" ×4 → "Números de inox 15 cm: 7, 0, 6, 3". */
export function summarizeItems(items: PayLink["items"]): string[] {
  const groups = new Map<string, string[]>();
  const plain: string[] = [];
  for (const it of items) {
    const m = it.name.match(/^(.*?)\s*\(([^)]+)\)$/);
    if (m) groups.set(m[1], [...(groups.get(m[1]) ?? []), m[2]]);
    else plain.push(it.quantity > 1 ? `${it.quantity}× ${it.name}` : it.name);
  }
  return [...[...groups].map(([name, parts]) => `${name}: ${parts.join(", ")}`), ...plain];
}
