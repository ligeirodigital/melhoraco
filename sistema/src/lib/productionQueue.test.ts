import { describe, expect, it } from "vitest";
import { cutList, daysSince, houseNumbers, isOldOrder, parseProductionItem, type ProductionOrder } from "./productionQueue";

describe("parseProductionItem", () => {
  it("um algarismo entre parênteses: quantidade vira peças", () => {
    expect(parseProductionItem({ product_name: "Números de inox 15 cm (7)", quantity: 2 })).toMatchObject({ size: 15, pieces: ["7", "7"] });
    expect(parseProductionItem({ product_name: "Numeros de casa de inox de 15cm (1)", quantity: 1 })).toMatchObject({ size: 15, pieces: ["1"] });
  });
  it("número inteiro entre parênteses", () => {
    expect(parseProductionItem({ product_name: "Numeros residenciais em aço inox de 10cm (1202A)", quantity: 5 }).pieces).toEqual(["1", "2", "0", "2", "A"]);
  });
  it("número no meio do nome", () => {
    expect(parseProductionItem({ product_name: "Numeros 205 com 30cm", quantity: 1 })).toMatchObject({ size: 30, pieces: ["2", "0", "5"] });
  });
  it("item sem algarismo definido", () => {
    expect(parseProductionItem({ product_name: "Numeros de casa de inox de 20cm", quantity: 1 })).toMatchObject({ size: 20, pieces: null });
    expect(parseProductionItem({ product_name: "Letreiro em aço inox Polido", quantity: 1 }).pieces).toBeNull();
  });
});

describe("houseNumbers", () => {
  it("lê as casas do robô e do site", () => {
    expect(houseNumbers("x\nCasa 866 (orçamento automático 15cm)\nCasa 12A (orçamento automático 15cm)")).toEqual(["866", "12A"]);
    expect(houseNumbers("Número(s) desejado(s): 60")).toEqual(["60"]);
    expect(houseNumbers(null)).toEqual([]);
  });
});

describe("cutList", () => {
  const order = (items: ProductionOrder["items"]): ProductionOrder => ({
    id: "x", stage: "pendente", payment_date: null, created_at: "2026-12-01T00:00:00Z", notes: null, items,
  });
  it("soma por tamanho e algarismo", () => {
    const { groups, other } = cutList([
      order([{ product_name: "Números de inox 15 cm (8)", quantity: 1 }, { product_name: "Números de inox 15 cm (6)", quantity: 2 }]),
      order([{ product_name: "Números de inox 15 cm (6)", quantity: 1 }, { product_name: "Numeros 205 com 30cm", quantity: 1 }]),
      order([{ product_name: "Letreiro em aço inox", quantity: 1 }]),
    ]);
    expect(groups).toEqual([
      { size: 15, total: 4, pieces: [{ char: "6", count: 3 }, { char: "8", count: 1 }] },
      { size: 30, total: 3, pieces: [{ char: "0", count: 1 }, { char: "2", count: 1 }, { char: "5", count: 1 }] },
    ]);
    expect(other).toEqual(["Letreiro em aço inox"]);
  });
});

describe("prazos", () => {
  const now = new Date("2026-12-02T12:00:00Z");
  it("conta dias desde o pagamento", () => {
    expect(daysSince("2026-11-30T12:00:00Z", now)).toBe(2);
    expect(daysSince(null, now)).toBe(0);
  });
  it("pedido de mais de 45 dias é antigo", () => {
    expect(isOldOrder({ payment_date: "2026-10-01T00:00:00Z", created_at: "2026-10-01T00:00:00Z" }, now)).toBe(true);
    expect(isOldOrder({ payment_date: "2026-11-20T00:00:00Z", created_at: "2026-11-20T00:00:00Z" }, now)).toBe(false);
  });
});
