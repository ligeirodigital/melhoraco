import { describe, expect, it } from "vitest";
import {
  isLetterRequest,
  parseHouseNumber,
  priceQuote,
  promoUnit15cm,
} from "../../supabase/functions/_shared/whatsappAutomation";

describe("promoção de janeiro do número de 15cm", () => {
  it("preço por unidade conforme a quantidade de dígitos do pedido", () => {
    expect(promoUnit15cm(1)).toBe(79);
    expect(promoUnit15cm(2)).toBe(69);
    expect(promoUnit15cm(3)).toBe(59);
    expect(promoUnit15cm(10)).toBe(59);
    expect(promoUnit15cm(11)).toBe(49);
  });

  it("A, B ou C conta como dígito e entra no mesmo preço do número", () => {
    const casa = parseHouseNumber("151A");
    expect(casa?.digitos).toBe(4);
    expect(priceQuote(casa!.digitos, promoUnit15cm(casa!.digitos), 90).total).toBe(236);
  });

  it("detecta pedido de letras de 15cm em Arial negrito", () => {
    expect(isLetterRequest("quero letras em arial negrito 15cm")).toBe(true);
    expect(isLetterRequest("vocês fazem letras de 15 cm?")).toBe(true);
    expect(isLetterRequest("letreiro de inox para fachada")).toBe(false);
    expect(isLetterRequest("letra caixa 20cm")).toBe(false);
    expect(isLetterRequest("7630")).toBe(false);
  });
});
