import { describe, expect, it } from "vitest";
import { displayItems, formatWhatsApp, numberFromDetails } from "./formatQuote";
import { normalizeHouseNumber } from "@/components/quote/HouseNumberEntry";
import { parseProductionItem } from "./productionQueue";

describe("número da casa como um produto só", () => {
  it("número inteiro (forma nova): uma linha com 3 dígitos", () => {
    const [it] = displayItems([{ product_name: "Números de inox 30 cm (245)", quantity: 3, unit_price: 180 }]);
    expect(it).toMatchObject({ title: "Números de inox 30 cm", number: "245", quantityLabel: "3 dígitos", total: 540 });
  });
  it("pedidos antigos, um item por algarismo, viram uma linha", () => {
    const list = displayItems([
      { product_name: "Números de inox 30 cm (2)", quantity: 1, unit_price: 180 },
      { product_name: "Números de inox 30 cm (4)", quantity: 1, unit_price: 180 },
      { product_name: "Números de inox 30 cm (5)", quantity: 1, unit_price: 180 },
    ]);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ number: "245", quantity: 3, total: 540 });
  });
  it("tamanhos diferentes ficam separados; outros produtos em unidades", () => {
    const list = displayItems([
      { product_name: "Números de inox 15 cm (12)", quantity: 2, unit_price: 59 },
      { product_name: "Números de inox 30 cm (7)", quantity: 1, unit_price: 180 },
      { product_name: "Bisnaga de silicone", quantity: 2, unit_price: 15 },
    ]);
    expect(list.map((i) => [i.title, i.number, i.quantityLabel])).toEqual([
      ["Números de inox 15 cm", "12", "2 dígitos"],
      ["Números de inox 30 cm", "7", "1 dígito"],
      ["Bisnaga de silicone", null, "2 un"],
    ]);
  });
  it("duas casas no mesmo tamanho", () => {
    expect(numberFromDetails(["245", "1302"])).toBe("245, 1302");
    expect(numberFromDetails(["2", "4", "5"])).toBe("245");
  });
  it("mensagem do WhatsApp não fala em 3x", () => {
    const text = formatWhatsApp({
      client: { name: "Ana" }, items: [{ product_name: "Números de inox 30 cm (245)", quantity: 3, unit_price: 180 }],
      delivery_fee: 0, installation_fee: 0,
    } as never);
    expect(text).toContain("Números de inox 30 cm · nº *245* (3 dígitos) R$");
    expect(text).not.toContain("3x");
  });
  it("campo do número da casa", () => {
    expect(normalizeHouseNumber(" 151a ")).toBe("151A");
    expect(normalizeHouseNumber("12-3")).toBeNull();
  });
  it("produção continua lendo o número inteiro", () => {
    expect(parseProductionItem({ product_name: "Números de inox 30 cm (245)", quantity: 3 }).pieces).toEqual(["2", "4", "5"]);
  });
});
