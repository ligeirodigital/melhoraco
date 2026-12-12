/** Área de entrega pelo endereço (mesma regra do servidor, melhoraco.delivery_area). */
export function deliveryArea(address: string | null | undefined): "fortaleza" | "metro" | null {
  const t = (address ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (/(caucaia|maracanau|eusebio)/.test(t)) return "metro";
  if (t.includes("fortaleza")) return "fortaleza";
  return null;
}
