// Fila de produção: pedidos pagos que ainda não foram entregues e a lista de algarismos a cortar.
// Regras puras (sem banco), testadas em productionQueue.test.ts.

export type ProductionStage = "pendente" | "em_producao" | "finalizado";

export interface ProductionItem {
  product_name: string | null;
  quantity: number | null;
}

export interface ProductionOrder {
  id: string;
  stage: string | null;
  payment_date: string | null;
  created_at: string;
  notes: string | null;
  items: ProductionItem[];
}

/** Pedido pago há mais tempo que isso, ainda sem baixa, é tratado como antigo (provavelmente já entregue). */
export const OLD_ORDER_DAYS = 45;

export interface ParsedItem {
  /** Altura em cm (15, 20, 30…), ou null quando o nome não diz. */
  size: number | null;
  /** Algarismos/letras a cortar (uma entrada por peça), ou null quando o item não é de algarismo. */
  pieces: string[] | null;
  label: string;
}

const strip = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/**
 * Lê o nome do item: "Números de inox 15 cm (7)" ×2 → 15 cm, ["7","7"];
 * "Numeros residenciais em aço inox de 10cm (12021202A)" → 10 cm, ["1","2",…,"A"];
 * "Numeros 205 com 30cm" → 30 cm, ["2","0","5"]; "Letreiro…" → sem peças.
 */
export function parseProductionItem(item: ProductionItem): ParsedItem {
  const label = (item.product_name ?? "Item").trim();
  const qty = Math.max(1, Math.round(Number(item.quantity) || 1));
  const plain = strip(label);
  const sizeMatch = plain.match(/(\d{1,3})\s*cm\b/);
  const size = sizeMatch ? Number(sizeMatch[1]) : null;
  if (!/numero/.test(plain)) return { size, pieces: null, label };

  const paren = label.match(/\(([0-9A-Za-z]{1,12})\)\s*$/);
  if (paren) {
    const chars = paren[1].toUpperCase().split("");
    // Um algarismo entre parênteses: a quantidade é o número de peças. Vários: é o número inteiro.
    return { size, pieces: chars.length === 1 ? Array(qty).fill(chars[0]) : chars, label };
  }
  // Número escrito no nome ("Numeros 205 com 30cm"): tira o tamanho e pega o único número que sobra.
  const rest = plain.replace(/(\d{1,3})\s*cm\b/g, " ");
  const nums = rest.match(/\b\d{1,5}[a-z]?\b/g) ?? [];
  if (nums.length === 1) {
    const chars = nums[0].toUpperCase().split("");
    return { size, pieces: Array.from({ length: qty }, () => chars).flat(), label };
  }
  return { size, pieces: null, label };
}

/** Números das casas anotados no pedido ("Casa 866 (orçamento automático 15cm)", "Número(s) desejado(s): 60"). */
export function houseNumbers(notes: string | null | undefined): string[] {
  const text = notes ?? "";
  const out = [...text.matchAll(/Casa ([0-9]{1,5}[A-Za-z]?) \(or[çc]amento autom[áa]tico/gi)].map((m) => m[1].toUpperCase());
  const site = text.match(/N[uú]mero\(s\) desejado\(s\):\s*([^\n]+)/i);
  if (site) out.push(...site[1].split(/[,;/e]+/).map((s) => s.trim()).filter((s) => /^\d{1,5}[A-Za-z]?$/.test(s)));
  return [...new Set(out)];
}

export function daysSince(iso: string | null | undefined, now = new Date()): number {
  if (!iso) return 0;
  return Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 86_400_000));
}

export function isOldOrder(order: Pick<ProductionOrder, "payment_date" | "created_at">, now = new Date()): boolean {
  return daysSince(order.payment_date ?? order.created_at, now) > OLD_ORDER_DAYS;
}

export interface CutGroup {
  size: number | null;
  total: number;
  /** Algarismo → quantidade, em ordem 0-9 e depois letras. */
  pieces: Array<{ char: string; count: number }>;
}

/** Lista de corte: soma as peças dos pedidos por tamanho. */
export function cutList(orders: ProductionOrder[]): { groups: CutGroup[]; other: string[] } {
  const bySize = new Map<number | null, Map<string, number>>();
  const other: string[] = [];
  for (const o of orders) {
    for (const it of o.items) {
      const p = parseProductionItem(it);
      if (!p.pieces) {
        other.push(p.label);
        continue;
      }
      const m = bySize.get(p.size) ?? new Map<string, number>();
      for (const ch of p.pieces) m.set(ch, (m.get(ch) ?? 0) + 1);
      bySize.set(p.size, m);
    }
  }
  const groups = [...bySize.entries()]
    .map(([size, m]) => {
      const pieces = [...m.entries()]
        .map(([char, count]) => ({ char, count }))
        .sort((a, b) => (/\d/.test(a.char) === /\d/.test(b.char) ? a.char.localeCompare(b.char) : /\d/.test(a.char) ? -1 : 1));
      return { size, total: pieces.reduce((s, p) => s + p.count, 0), pieces };
    })
    .sort((a, b) => (a.size ?? 999) - (b.size ?? 999));
  return { groups, other };
}

export const NEXT_STAGE: Record<ProductionStage, { stage: string; label: string }> = {
  pendente: { stage: "em_producao", label: "Começar" },
  em_producao: { stage: "finalizado", label: "Pronto" },
  finalizado: { stage: "entregue", label: "Entregue" },
};
