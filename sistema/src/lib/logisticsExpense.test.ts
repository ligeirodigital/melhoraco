import { describe, expect, it } from "vitest";
import {
  buildLogisticsDescription,
  isLogisticsCategory,
  onlyDigits,
  pickDefaultQuote,
  quotesForClient,
  validateLogisticsExpense,
  validateNewCourier,
} from "./logisticsExpense";

describe("isLogisticsCategory", () => {
  it("reconhece com e sem acento", () => {
    expect(isLogisticsCategory("Logistica")).toBe(true);
    expect(isLogisticsCategory(" Logística ")).toBe(true);
    expect(isLogisticsCategory("Marketing")).toBe(false);
    expect(isLogisticsCategory(null)).toBe(false);
  });
});

describe("validateLogisticsExpense", () => {
  const base = { clientId: "c1", quoteId: "q1", deliveryMethod: "uber_flash" as const, courierId: null };

  it("aceita forma sem motoboy e sem courier", () => {
    expect(validateLogisticsExpense(base)).toBeNull();
  });

  it("exige cliente", () => {
    expect(validateLogisticsExpense({ ...base, clientId: null })).toMatch(/cliente/);
  });

  it("exige escolha de pedido, mas aceita 'sem pedido' explícito", () => {
    expect(validateLogisticsExpense({ ...base, quoteId: undefined })).toMatch(/pedido/);
    expect(validateLogisticsExpense({ ...base, quoteId: null })).toBeNull();
  });

  it("exige forma de entrega", () => {
    expect(validateLogisticsExpense({ ...base, deliveryMethod: "" })).toMatch(/forma/);
  });

  it("motoboy exige courier; outros métodos proíbem courier (travas do banco)", () => {
    expect(
      validateLogisticsExpense({ ...base, deliveryMethod: "motoboy", courierId: null }),
    ).toMatch(/motoboy/i);
    expect(
      validateLogisticsExpense({ ...base, deliveryMethod: "motoboy", courierId: "m1" }),
    ).toBeNull();
    expect(validateLogisticsExpense({ ...base, courierId: "m1" })).toMatch(/Motoboy só/);
  });
});

describe("buildLogisticsDescription", () => {
  it("monta 'Entrega — cliente — forma'", () => {
    expect(buildLogisticsDescription("Maria", "99_entrega")).toBe("Entrega — Maria — 99 Entrega");
    expect(buildLogisticsDescription("Maria", "")).toBe("Entrega — Maria");
    expect(buildLogisticsDescription(null, null)).toBe("");
  });
});

describe("pedidos do cliente", () => {
  const quotes = [
    { id: "q1", client_id: "c1", status: "aprovado", delivery_type: "entrega", created_at: "2026-12-01T10:00:00Z" },
    { id: "q2", client_id: "c1", status: "pendente", delivery_type: "entrega", created_at: "2026-12-10T10:00:00Z" },
    { id: "q3", client_id: "c1", status: "aprovado", delivery_type: "retirada", created_at: "2026-12-12T10:00:00Z" },
    { id: "q4", client_id: "c2", status: "aprovado", delivery_type: "entrega", created_at: "2026-12-15T10:00:00Z" },
    { id: "q5", client_id: "c1", status: "aprovado", delivery_type: "correios", created_at: "2026-12-05T10:00:00Z", approved_at: "2026-12-14T10:00:00Z" },
  ];

  it("lista recentes primeiro, só do cliente", () => {
    expect(quotesForClient(quotes, "c1").map((q) => q.id)).toEqual(["q5", "q3", "q2", "q1"]);
  });

  it("pré-seleciona o aprovado de entrega mais recente", () => {
    expect(pickDefaultQuote(quotes, "c1")?.id).toBe("q5");
    expect(pickDefaultQuote(quotes, "sem-pedidos")).toBeNull();
  });
});

describe("validateNewCourier", () => {
  it("exige nome e telefone com DDD, só dígitos ao gravar", () => {
    expect(validateNewCourier("", "85999998888")).toMatch(/nome/);
    expect(validateNewCourier("João", "9999")).toMatch(/telefone/);
    expect(validateNewCourier("João", "(85) 99999-8888")).toBeNull();
    expect(onlyDigits("(85) 99999-8888")).toBe("85999998888");
  });
});
