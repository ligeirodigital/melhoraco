export type CatalogMetadata = {
  name?: string | null;
  compare_at_price?: number | null;
  made_to_order?: boolean | null;
  lead_time_days?: number | null;
  stock_quantity?: number | null;
  image_url?: string | null;
};

export function discountPercent(price: number, previous?: number | null): number | null {
  if (!Number.isFinite(price) || price < 0 || previous == null || !Number.isFinite(previous) || previous <= price) return null;
  return Math.round((previous - price) / previous * 100);
}

export function isSoldOut(product: CatalogMetadata, variant?: { stock_quantity?: number | null } | null): boolean {
  if (product.made_to_order) return false;
  const stock = variant ? variant.stock_quantity : product.stock_quantity;
  return stock != null && stock <= 0;
}

export function sizeLabel(name?: string | null): string {
  const size = name?.match(/(\d+)\s*cm/i);
  return size ? `${size[1]} cm` : "Inox";
}

export function priceUnit(name?: string | null): string {
  return /n[uú]meros?/i.test(name ?? "") ? "por dígito" : "";
}

export function orderLabel(product: CatalogMetadata): string | null {
  if (!product.made_to_order) return null;
  return product.lead_time_days ? `Feito sob encomenda · pronto em até ${product.lead_time_days} dias` : "Feito sob encomenda";
}

export function itemCatalog(item: { product?: CatalogMetadata | null; products?: CatalogMetadata | null }): CatalogMetadata | null {
  return item.product ?? item.products ?? null;
}

/** Peças de inox de um número de fachada: cada dígito ou letra é uma peça ("125 / 340" = 6). */
export function countPieces(value: string): number {
  return (value.match(/[0-9A-Za-z]/g) ?? []).length;
}

/** Prazos padrão do orçamento (o banco usa os mesmos textos). */
export const DEADLINE_15 = "24hrs";
export const DEADLINE_SOB_MEDIDA = "7 dias úteis";

/** Prazo padrão pelos itens: algum 20/30 cm → 7 dias úteis; só 15 cm → 24hrs; sem tamanho → null. */
export function autoDeadline(names: Array<string | null | undefined>): string | null {
  const sizes = names.map((n) => n?.match(/\b(15|20|30)\s*cm\b/i)?.[1]).filter(Boolean);
  if (!sizes.length) return null;
  return sizes.some((s) => s !== "15") ? DEADLINE_SOB_MEDIDA : DEADLINE_15;
}

/** Prazo vazio ou um dos padrões: pode ser trocado automaticamente; texto escrito à mão fica. */
export function isAutoDeadline(value: string | null | undefined): boolean {
  const v = (value ?? "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return v === "" || v === "24hrs" || v === "24h" || v === "24 horas" || v === "7 dias uteis";
}

/** Prazo mostrado na LP: 15 cm sai em 24h; os demais tamanhos são feitos sob encomenda. */
export function sizeLeadTime(name?: string | null): string {
  return sizeLabel(name) === "15 cm" ? "Pronto em 24h" : "7 dias úteis · pagamento no pedido";
}
