import { describe, expect, it } from "vitest";
import {
  addressIssues,
  buildRouteMessage,
  findAnyCourierForPhone,
  findCourierForPhone,
  isReadyForDelivery,
  mapsDirectionsUrls,
  MAX_STOPS_PER_MAPS_LINK,
  moveStop,
  orderStops,
  splitRouteCost,
  STORE_ORIGIN,
  type RouteStop,
} from "./courierRoute";

const stop = (partial: Partial<RouteStop> & { quoteId: string }): RouteStop => ({
  clientId: `c-${partial.quoteId}`,
  clientName: `Cliente ${partial.quoteId}`,
  address: `Rua ${partial.quoteId}, 100 - Centro, Fortaleza - CE, 60000-000`,
  amount: 0,
  link: `https://exemplo.test/entrega/token${partial.quoteId}`,
  ...partial,
});

describe("marcação de motoboy (couriers.phone)", () => {
  const couriers = [
    { id: "m1", name: "João Motoboy", phone: "5585987654321", active: true },
    { id: "m2", name: "Antigo", phone: "85912345678", active: false },
  ];

  it("casa conversa com/sem 55 e com/sem formatação", () => {
    expect(findCourierForPhone(couriers, "5585987654321")?.id).toBe("m1");
    expect(findCourierForPhone(couriers, "(85) 98765-4321")?.id).toBe("m1");
    expect(findCourierForPhone(couriers, "85987654321")?.id).toBe("m1");
  });

  it("desativado não marca; findAny encontra para reativar", () => {
    expect(findCourierForPhone(couriers, "5585912345678")).toBeNull();
    expect(findAnyCourierForPhone(couriers, "5585912345678")?.id).toBe("m2");
  });

  it("Instagram e telefone vazio nunca são motoboy", () => {
    expect(findCourierForPhone(couriers, "ig:12345678")).toBeNull();
    expect(findCourierForPhone(couriers, "")).toBeNull();
    expect(findCourierForPhone(couriers, null)).toBeNull();
  });
});

describe("isReadyForDelivery", () => {
  it("aprovado + entrega + não confirmado entra", () => {
    expect(isReadyForDelivery({ status: "aprovado", delivery_type: "entrega", delivery_confirmed_at: null })).toBe(true);
    expect(isReadyForDelivery({ status: "aprovado", delivery_type: null, delivery_confirmed_at: null })).toBe(true);
  });

  it("retirada, correios, não aprovado e já entregue ficam fora", () => {
    expect(isReadyForDelivery({ status: "aprovado", delivery_type: "retirada" })).toBe(false);
    expect(isReadyForDelivery({ status: "aprovado", delivery_type: "correios" })).toBe(false);
    expect(isReadyForDelivery({ status: "pendente", delivery_type: "entrega" })).toBe(false);
    expect(isReadyForDelivery({ status: "aprovado", delivery_type: "entrega", delivery_confirmed_at: "2026-12-17T10:00:00Z" })).toBe(false);
  });
});

describe("addressIssues", () => {
  it("endereço completo não sinaliza", () => {
    expect(addressIssues("Av. Bezerra de Menezes, 1200 - São Gerardo, Fortaleza - CE, 60325-000")).toEqual([]);
  });

  it("sinaliza vazio, sem número e sem CEP", () => {
    expect(addressIssues("")).toEqual(["sem endereço"]);
    expect(addressIssues(null)).toEqual(["sem endereço"]);
    expect(addressIssues("Rua das Flores, Centro")).toContain("sem número");
    expect(addressIssues("Rua das Flores, 123 - Centro, Fortaleza")).toContain("sem CEP");
  });
});

describe("orderStops", () => {
  it("sem coordenadas mantém a ordem de seleção", () => {
    const stops = [stop({ quoteId: "b" }), stop({ quoteId: "a" })];
    expect(orderStops(stops, { lat: -3.73, lng: -38.52 }).map((s) => s.quoteId)).toEqual(["b", "a"]);
    expect(orderStops(stops).map((s) => s.quoteId)).toEqual(["b", "a"]);
  });

  it("com coordenadas ordena pelo vizinho mais próximo a partir da origem", () => {
    // Origem no centro; "perto" a ~1km, "longe" a ~10km, "meio" entre os dois.
    const stops = [
      stop({ quoteId: "longe", lat: -3.83, lng: -38.52 }),
      stop({ quoteId: "perto", lat: -3.74, lng: -38.52 }),
      stop({ quoteId: "meio", lat: -3.78, lng: -38.52 }),
    ];
    expect(orderStops(stops, { lat: -3.73, lng: -38.52 }).map((s) => s.quoteId)).toEqual([
      "perto",
      "meio",
      "longe",
    ]);
  });

  it("uma parada sem coordenada desliga a otimização (não mistura critérios)", () => {
    const stops = [
      stop({ quoteId: "b", lat: -3.83, lng: -38.52 }),
      stop({ quoteId: "a" }),
    ];
    expect(orderStops(stops, { lat: -3.73, lng: -38.52 }).map((s) => s.quoteId)).toEqual(["b", "a"]);
  });
});

describe("moveStop", () => {
  it("sobe e desce; nas pontas não muda", () => {
    expect(moveStop(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveStop(["a", "b", "c"], 1, 1)).toEqual(["a", "c", "b"]);
    expect(moveStop(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"]);
    expect(moveStop(["a", "b", "c"], 2, 1)).toEqual(["a", "b", "c"]);
  });
});

describe("mapsDirectionsUrls", () => {
  it("formato de caminho legível: origem, paradas na ordem, sem encoding feio", () => {
    const [url] = mapsDirectionsUrls([
      stop({ quoteId: "1", address: "Rua Brigadeiro Torres, 1524, João XXIII, Fortaleza - CE" }),
      stop({ quoteId: "2" }),
    ]);
    expect(url).toBe(
      "https://www.google.com/maps/dir/Av.+Vinte+de+Janeiro,+1657/" +
        "Rua+Brigadeiro+Torres,+1524,+Joao+XXIII,+Fortaleza+-+CE/" +
        "Rua+2,+100+-+Centro,+Fortaleza+-+CE,+60000-000",
    );
    expect(url).not.toContain("%20");
    expect(url).not.toContain("%2C");
  });

  it("uma parada só: origem e destino", () => {
    const [url] = mapsDirectionsUrls([stop({ quoteId: "1" })]);
    expect(url.split("/maps/dir/")[1].split("/")).toHaveLength(2);
  });

  it("acima do limite divide em trechos encadeados", () => {
    const stops = Array.from({ length: MAX_STOPS_PER_MAPS_LINK + 2 }, (_, i) =>
      stop({ quoteId: String(i + 1) }),
    );
    const urls = mapsDirectionsUrls(stops);
    expect(urls).toHaveLength(2);
    // Segundo trecho sai da última parada do primeiro.
    expect(urls[1]).toContain(`maps/dir/Rua+${MAX_STOPS_PER_MAPS_LINK},`);
    expect(urls[1]).toContain(`Rua+${MAX_STOPS_PER_MAPS_LINK + 2},`);
  });

  it("sem paradas, sem link", () => {
    expect(mapsDirectionsUrls([])).toEqual([]);
  });
});

describe("buildRouteMessage", () => {
  it("monta a mensagem única com paradas numeradas, receber/já pago e links", () => {
    const msg = buildRouteMessage([
      stop({ quoteId: "1", clientName: "Maria Silva", address: "Rua A, 10 - Centro, Fortaleza - CE, 60000-000", amount: 149.9 }),
      stop({ quoteId: "2", clientName: "João Souza", address: "Rua B, 20 - Aldeota, Fortaleza - CE, 60150-000", amount: 0 }),
    ]);
    expect(msg).toContain("🛵 *Rota de entregas Melhoraço* — 2 paradas");
    expect(msg).toContain(`Saída: ${STORE_ORIGIN}`);
    expect(msg).toContain("🗺️ *Rota no Maps*\nhttps://www.google.com/maps/dir/Av.+Vinte+de+Janeiro,+1657/");
    expect(msg).not.toContain("%20");
    expect(msg).not.toContain("%2C");
    expect(msg).toContain("*1. Maria Silva*");
    expect(msg).toContain("Rua A, 10");
    expect(msg).toContain("💰 Receber: *R$");
    expect(msg).toContain("149,90");
    expect(msg).toContain("🔗 Entrega: https://exemplo.test/entrega/token1");
    expect(msg).toContain("*2. João Souza*");
    expect(msg).toContain("💰 Já pago");
    // Sem custo/margem na mensagem.
    expect(msg.toLowerCase()).not.toContain("custo");
    expect(msg.toLowerCase()).not.toContain("lucro");
  });

  it("singular com uma parada e aviso de partes acima do limite", () => {
    expect(buildRouteMessage([stop({ quoteId: "1" })])).toContain("— 1 parada");
    const many = Array.from({ length: MAX_STOPS_PER_MAPS_LINK + 1 }, (_, i) => stop({ quoteId: String(i + 1) }));
    const msg = buildRouteMessage(many);
    expect(msg).toContain("parte 1/2");
    expect(msg).toContain("parte 2/2");
  });
});

describe("splitRouteCost", () => {
  it("divide igualmente com centavos exatos", () => {
    expect(splitRouteCost(30, 3)).toEqual([10, 10, 10]);
    expect(splitRouteCost(10, 3)).toEqual([3.34, 3.33, 3.33]);
    expect(splitRouteCost(10, 3).reduce((a, b) => a + b, 0)).toBeCloseTo(10);
  });

  it("valor inválido zera (nada é lançado sozinho)", () => {
    expect(splitRouteCost(0, 2)).toEqual([0, 0]);
    expect(splitRouteCost(50, 0)).toEqual([]);
  });
});
