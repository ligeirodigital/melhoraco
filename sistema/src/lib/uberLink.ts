/**
 * Link do Uber para a entrega: o app só preenche o destino quando o link traz latitude e longitude
 * (só o endereço em texto não basta). A localização sai do OpenStreetMap; o CEP ajuda quando o
 * endereço completo não é encontrado.
 */
export type LatLng = { lat: number; lng: number };

const cache = new Map<string, LatLng | null>();

async function nominatim(q: string): Promise<LatLng | null> {
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=br&q=${encodeURIComponent(q)}`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) return null;
  const [hit] = (await res.json()) as Array<{ lat: string; lon: string }>;
  return hit ? { lat: Number(hit.lat), lng: Number(hit.lon) } : null;
}

/** Tentativas, da mais precisa para a mais ampla: endereço inteiro, rua + cidade, CEP. */
export function geocodeQueries(address: string): string[] {
  const parts = address.split(",").map((p) => p.trim()).filter(Boolean);
  const cep = address.match(/\b(\d{5})-?(\d{3})\b/);
  const noCep = parts.filter((p) => !/^\d{5}-?\d{3}$/.test(p));
  const city = noCep.length > 1 ? noCep[noCep.length - 1] : "";
  const qs = [
    `${noCep.join(", ")}, Ceará, Brasil`,
    city ? `${noCep[0]}, ${city}, Ceará, Brasil` : "",
    cep ? `${cep[1]}-${cep[2]}, Brasil` : "",
  ];
  return [...new Set(qs.filter(Boolean))];
}

export async function geocodeAddress(address: string): Promise<LatLng | null> {
  const key = address.trim().toLowerCase();
  if (cache.has(key)) return cache.get(key) ?? null;
  let found: LatLng | null = null;
  for (const q of geocodeQueries(address)) {
    try {
      found = await nominatim(q);
    } catch {
      found = null;
    }
    if (found) break;
  }
  cache.set(key, found);
  return found;
}

export function buildUberLink(address: string, nickname: string, dropoff: LatLng | null): string {
  const p = new URLSearchParams({ action: "setPickup", pickup: "my_location" });
  if (dropoff) {
    p.set("dropoff[latitude]", String(dropoff.lat));
    p.set("dropoff[longitude]", String(dropoff.lng));
  }
  p.set("dropoff[nickname]", nickname);
  p.set("dropoff[formatted_address]", address);
  return `https://m.uber.com/ul/?${p.toString()}`;
}

/**
 * Abre o Uber com o destino da entrega. A aba é aberta antes de buscar a localização (o celular
 * bloqueia janela aberta depois de esperar); devolve false quando não achou a localização.
 */
export async function openUberDelivery(address: string, nickname: string): Promise<boolean> {
  const win = window.open("", "_blank");
  const dropoff = await geocodeAddress(address);
  const url = buildUberLink(address, nickname, dropoff);
  if (win) win.location.href = url;
  else window.location.href = url;
  return !!dropoff;
}
