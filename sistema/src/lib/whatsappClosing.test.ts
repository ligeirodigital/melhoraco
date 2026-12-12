import { describe, expect, it } from "vitest";
import { brlShort, cardClosingMessage, pixClosingMessage, pixLinkClosingMessage } from "./whatsappClosing";

describe("fechamento do roteiro", () => {
  it("Pix com total e chave", () => {
    const m = pixClosingMessage(236);
    expect(m).toContain("Total: *R$236*");
    expect(m).toContain("Chave Pix (celular): 85992753337");
  });
  it("Pix pelo link, sem a chave", () => {
    const m = pixLinkClosingMessage(236, "https://melhoraco.vercel.app/sistema/pagar/abcd2345");
    expect(m).toContain("Total: *R$236* no Pix");
    expect(m).toContain("/pagar/abcd2345");
    expect(m).not.toContain("85992753337");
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

import { balanceLinkMessage as _balance } from "./whatsappClosing";
describe("mensagem do restante", () => {
  it("agradece o que entrou e cobra só o que falta, com parcelas", () => {
    const m = _balance(100, 210, "https://x/pagar/abc");
    expect(m).toContain("Recebemos R$100");
    expect(m).toContain("Falta *R$210*");
    expect(m).toContain("3x de R$70");
    expect(m).toContain("https://x/pagar/abc");
  });
});
