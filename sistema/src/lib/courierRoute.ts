/**
 * Rota do motoboy (passo 4 da logística/motoboy): regras puras da marcação de
 * motoboy no WhatsApp, da ordem das paradas, do link do Google Maps e da
 * mensagem única enviada ao motoboy.
 *
 * A marcação não tem coluna nova: um contato é motoboy quando existe registro
 * ativo em `melhoraco.couriers` com o mesmo telefone (cruzamento pelos 8
 * últimos dígitos, como o cadastro de clientes em whatsappInbox.phoneKey —
 * convive com "55 85 9xxxx", "(85) xxxx" e celular antigo sem o 9).
 *
 * Nada aqui envia mensagem nem expõe custo/margem: só monta texto e links.
 */
import { mapsPathSegment, mapsUrl } from "./deliveryLink";
import { onlyDigits } from "./logisticsExpense";
import { phoneKey } from "./whatsappInbox";

/** Origem fixa da rota (loja). Constante única: não espalhar a string. */
export const STORE_ORIGIN = "Av. Vinte de Janeiro, 1657";

/**
 * Limite prático do Google Maps Directions por URL: 9 waypoints + destino
 * = 10 paradas por link. Acima disso a rota é dividida em links encadeados.
 */
export const MAX_STOPS_PER_MAPS_LINK = 10;

export interface CourierLike {
  id: string;
  name: string;
  phone: string;
  active: boolean;
}

/** Telefone para gravar em couriers.phone: só dígitos, como veio da conversa. */
export const courierPhoneDigits = (phone: string | null | undefined) => onlyDigits(phone ?? "");

/**
 * Motoboy ativo deste telefone, se houver. Conversa do Instagram ("ig:<id>")
 * nunca é motoboy. Registro desativado não marca a conversa.
 */
export function findCourierForPhone<T extends CourierLike>(
  couriers: T[],
  phone: string | null | undefined,
): T | null {
  if (!phone || phone.startsWith("ig:")) return null;
  const key = phoneKey(phone);
  if (!key) return null;
  return couriers.find((c) => c.active && phoneKey(c.phone) === key) ?? null;
}

/** Qualquer registro (ativo ou não) deste telefone — para reativar ao marcar de novo. */
export function findAnyCourierForPhone<T extends CourierLike>(
  couriers: T[],
  phone: string | null | undefined,
): T | null {
  if (!phone || phone.startsWith("ig:")) return null;
  const key = phoneKey(phone);
  if (!key) return null;
  return couriers.find((c) => phoneKey(c.phone) === key) ?? null;
}

// ---------- Pedidos prontos para entrega ----------

export interface ReadyQuoteLike {
  status?: string | null;
  delivery_type?: string | null;
  delivery_confirmed_at?: string | null;
}

/**
 * Pronto para o motoboy: aprovado, é entrega (não retirada nem correios —
 * correios não vai de motoboy) e ainda não confirmado como entregue.
 * delivery_type vazio conta como entrega (pedidos antigos sem o campo,
 * mesmo critério do passo 3: diferente de "retirada").
 */
export function isReadyForDelivery(q: ReadyQuoteLike): boolean {
  return (
    q.status === "aprovado" &&
    q.delivery_type !== "retirada" &&
    q.delivery_type !== "correios" &&
    !q.delivery_confirmed_at
  );
}

/**
 * Sinais de endereço fraco para rota/Maps: vazio, curto demais, sem número
 * ou sem CEP. Retorna os avisos (vazio = endereço ok); não bloqueia o envio,
 * só sinaliza na seleção.
 */
export function addressIssues(address: string | null | undefined): string[] {
  const a = (address ?? "").trim();
  if (!a) return ["sem endereço"];
  const issues: string[] = [];
  if (a.length < 12) issues.push("endereço muito curto");
  if (!/\d/.test(a)) issues.push("sem número");
  if (!/\d{5}-?\d{3}/.test(a)) issues.push("sem CEP");
  return issues;
}

// ---------- Ordem das paradas ----------

export interface RouteStop {
  quoteId: string;
  clientId: string | null;
  clientName: string;
  address: string;
  /** Saldo a receber na entrega; 0 = já pago. */
  amount: number;
  /** Link /entrega/<token> já gerado. */
  link: string;
  /** Coordenadas quando houver (hoje o cadastro não guarda; ver PR). */
  lat?: number | null;
  lng?: number | null;
}

const hasCoords = (s: { lat?: number | null; lng?: number | null }) =>
  typeof s.lat === "number" && typeof s.lng === "number" &&
  Number.isFinite(s.lat) && Number.isFinite(s.lng);

/** Distância aproximada em km (haversine) — só para ordenar, não é rota real. */
export function distanceKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/**
 * Ordem otimizada por proximidade (vizinho mais próximo a partir da origem)
 * quando origem e TODAS as paradas têm coordenadas. Sem coordenadas em
 * qualquer parada, mantém a ordem de seleção (a prévia permite reordenar
 * manualmente) — não promete otimização que não dá para calcular.
 */
export function orderStops<T extends RouteStop>(
  stops: T[],
  origin?: { lat: number; lng: number } | null,
): T[] {
  if (!origin || stops.length < 2 || !stops.every(hasCoords)) return [...stops];
  const remaining = [...stops];
  const ordered: T[] = [];
  let current: { lat: number; lng: number } = origin;
  while (remaining.length) {
    let best = 0;
    let bestDist = Infinity;
    remaining.forEach((s, i) => {
      const d = distanceKm(current, { lat: s.lat!, lng: s.lng! });
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    const [next] = remaining.splice(best, 1);
    ordered.push(next);
    current = { lat: next.lat!, lng: next.lng! };
  }
  return ordered;
}

/** Move a parada uma posição para cima (-1) ou para baixo (+1); fora do limite, não muda. */
export function moveStop<T>(stops: T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  if (index < 0 || index >= stops.length || target < 0 || target >= stops.length) return [...stops];
  const next = [...stops];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

// ---------- Link da rota no Google Maps ----------

/**
 * Links de rota (Directions) na ordem das paradas: origem fixa, destino =
 * última parada do trecho, waypoints = paradas do meio. Acima de
 * MAX_STOPS_PER_MAPS_LINK paradas, divide em trechos encadeados (o trecho
 * seguinte sai da última parada do anterior) em vez de gerar link que o
 * Maps corta em silêncio.
 */
export function mapsDirectionsUrls(
  stops: Pick<RouteStop, "address">[],
  origin: string = STORE_ORIGIN,
): string[] {
  const addresses = stops.map((s) => s.address.trim()).filter(Boolean);
  if (!addresses.length) return [];
  const urls: string[] = [];
  let from = origin;
  for (let i = 0; i < addresses.length; i += MAX_STOPS_PER_MAPS_LINK) {
    const chunk = addresses.slice(i, i + MAX_STOPS_PER_MAPS_LINK);
    // Formato de caminho (/maps/dir/Origem/Parada1/Parada2): curto e legível
    // no WhatsApp, sem o ?api=1&origin=...%2C... do formato de query.
    urls.push(
      `https://www.google.com/maps/dir/${[from, ...chunk].map(mapsPathSegment).join("/")}`,
    );
    from = chunk[chunk.length - 1];
  }
  return urls;
}

// ---------- Mensagem única ----------

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Mensagem única da rota (formato WhatsApp). Sem custo/margem: só cliente,
 * endereço, valor a receber (ou já pago) e o link /entrega/<token>.
 */
export function buildRouteMessage(stops: RouteStop[], origin: string = STORE_ORIGIN): string {
  const routeUrls = mapsDirectionsUrls(stops, origin);
  const lines: string[] = [
    `🛵 *Rota de entregas Melhoraço* — ${stops.length} ${stops.length === 1 ? "parada" : "paradas"}`,
    `Saída: ${origin}`,
  ];
  if (routeUrls.length === 1) {
    lines.push("", "🗺️ *Rota no Maps*", routeUrls[0]);
  } else {
    routeUrls.forEach((url, i) =>
      lines.push("", `🗺️ *Rota no Maps (parte ${i + 1}/${routeUrls.length})*`, url),
    );
  }
  stops.forEach((stop, i) => {
    lines.push(
      "",
      `*${i + 1}. ${stop.clientName}*`,
      `📍 ${stop.address.trim()}`,
      `Maps: ${mapsUrl(stop.address)}`,
      stop.amount > 0 ? `💰 Receber: *${brl(stop.amount)}*` : "💰 Já pago",
      `🔗 Entrega: ${stop.link}`,
    );
  });
  return lines.join("\n");
}

// ---------- Rateio do custo da rota ----------

/**
 * Divide o custo total da rota igualmente entre as paradas, em centavos
 * exatos (o resto de centavos vai para as primeiras paradas). É só sugestão
 * para o lançamento: o valor de cada parada continua editável e nada é
 * lançado sem confirmação.
 */
export function splitRouteCost(total: number, stops: number): number[] {
  if (stops <= 0 || !(total > 0)) return Array.from({ length: Math.max(stops, 0) }, () => 0);
  const cents = Math.round(total * 100);
  const base = Math.floor(cents / stops);
  const rest = cents - base * stops;
  return Array.from({ length: stops }, (_, i) => (base + (i < rest ? 1 : 0)) / 100);
}
