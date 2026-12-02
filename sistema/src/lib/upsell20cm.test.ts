import { describe, expect, it } from "vitest";
import {
  detectInstallChoice, detectSizeUpgrade, houseNumberInSentence, parseHouseNumber, parseSizedHouse, quoteValues, renderHousesQuote,
  renderInstallQuote, renderSizeQuote,
} from "../../supabase/functions/_shared/whatsappAutomation";

const QUOTE = "Seu orçamento Melhoraço ✅\n\nCasa {numero} · 15cm\n\nDe {de} ➜ por *{total}*\n\n📏 Mais destaque: em 20cm fica {total_20}\n🔧 Com instalação: {total_instalacao}\n\nPrefere Pix ou cartão?";

describe("oferta de 20 cm e instalação no orçamento", () => {
  it("mostra as duas opções com preço, e o total do fechamento continua o de 15cm", () => {
    const m = renderHousesQuote(QUOTE, ["226"], 59, 90, 120);
    expect(m).toContain("por *R$177*");
    expect(m).toContain("em 20cm fica R$360");
    expect(m).toContain("Com instalação: R$277");
    expect(quoteValues(m).total).toBe("R$177");
  });
  it("sem preço do 20cm no catálogo, a linha some", () => {
    const m = renderHousesQuote(QUOTE, ["226"], 59, 90, null);
    expect(m).not.toContain("20cm");
    expect(m).toContain("Com instalação: R$277");
  });
  it("orçamento de 20cm também mostra a instalação", () => {
    expect(renderSizeQuote("por *{total}*\nCom instalação: {total_instalacao}", "226", 20, 120)).toBe("por *R$360*\nCom instalação: R$460");
  });
  it("orçamento com instalação tem o total novo no padrão do fechamento", () => {
    const m = renderInstallQuote("Seu orçamento Melhoraço ✅\nNúmeros: {numeros}\nInstalação: {instalacao}\nTotal: por *{total}*\n3x de {parcela}", 277);
    expect(m).toBe("Seu orçamento Melhoraço ✅\nNúmeros: R$177\nInstalação: R$100\nTotal: por *R$277*\n3x de R$92,33");
    expect(quoteValues(m).total).toBe("R$277");
  });
  it("entende o pedido de outro tamanho", () => {
    expect(detectSizeUpgrade("20cm")).toBe(20);
    expect(detectSizeUpgrade("Quero de 20")).toBe(20);
    expect(detectSizeUpgrade("e de 30 cm, quanto fica?")).toBe(30);
    expect(detectSizeUpgrade("pode ser o de 20 centímetros")).toBe(20);
    expect(detectSizeUpgrade("226")).toBeNull();
    expect(detectSizeUpgrade("dia 20")).toBeNull();
    expect(detectSizeUpgrade("226 20cm")).toBeNull(); // número e tamanho: é orçamento novo
  });
  it("não confunde com número de casa", () => {
    expect(parseHouseNumber("20cm")).toBeNull();
    expect(parseSizedHouse("20cm")).toBeNull();
    expect(houseNumberInSentence("quero de 20cm")).toBeNull();
  });
  it("entende quando o cliente escolhe a instalação", () => {
    expect(detectInstallChoice("com instalação")).toBe(true);
    expect(detectInstallChoice("Quero instalado")).toBe(true);
    expect(detectInstallChoice("pode ser com instalação por favor")).toBe(true);
    expect(detectInstallChoice("vocês instalam?")).toBe(false);
    expect(detectInstallChoice("quanto fica com instalação")).toBe(false);
    expect(detectInstallChoice("sem instalação")).toBe(false);
    expect(detectInstallChoice("não precisa instalar")).toBe(false);
    expect(detectInstallChoice("sim")).toBe(false);
    expect(detectInstallChoice("sim", true)).toBe(true);
    expect(detectInstallChoice("quero sim!", true)).toBe(true);
    expect(detectInstallChoice("sim, no pix", true)).toBe(false);
  });
});
