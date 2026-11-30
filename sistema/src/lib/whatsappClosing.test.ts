import { describe, expect, it } from "vitest";
import { brlShort, cardClosingMessage, pixClosingMessage } from "./whatsappClosing";

describe("fechamento do roteiro", () => {
  it("Pix com total e chave", () => {
    const m = pixClosingMessage(236);
    expect(m).toContain("Total: *R$236*");
    expect(m).toContain("Chave Pix (celular): 85992753337");
  });
  it("cartão com parcela e link", () => {
    const m = cardClosingMessage(236, "https://pay.example/x");
    expect(m).toContain("3x de R$78,67 sem juros");
    expect(m).toContain("https://pay.example/x");
  });
  it("formata como o /interno", () => {
    expect(brlShort(1080)).toBe("R$1.080");
    expect(brlShort(92.333)).toBe("R$92,33");
  });
});
