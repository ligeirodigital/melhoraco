/** Cidades da região metropolitana de Fortaleza (entrega por Uber Flash), sem acento e em minúsculas. */
export const METRO_CITIES = [
  "caucaia", "maracanau", "eusebio", "aquiraz", "cascavel", "chorozinho", "guaiuba", "horizonte", "itaitinga",
  "maranguape", "pacajus", "pacatuba", "paracuru", "paraipaba", "pindoretama", "sao goncalo do amarante",
  "sao luis do curu", "trairi",
];

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/**
 * Área de entrega pelo endereço (mesma regra do servidor, melhoraco.delivery_area): a cidade sai do
 * trecho entre vírgulas (", Itaitinga,"), então "Rua Caucaia, Fortaleza" continua Fortaleza.
 */
export function deliveryArea(address: string | null | undefined): "fortaleza" | "metro" | null {
  const parts = (address ?? "").split(",").map((p) => norm(p).replace(/\s*[-/]\s*ce$/, "").trim());
  if (parts.includes("fortaleza")) return "fortaleza";
  if (parts.some((p) => METRO_CITIES.includes(p))) return "metro";
  const t = norm(address ?? "");
  if (METRO_CITIES.some((c) => t.includes(c))) return "metro";
  if (t.includes("fortaleza")) return "fortaleza";
  return null;
}
