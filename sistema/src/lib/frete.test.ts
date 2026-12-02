import { describe, expect, it } from "vitest";
import {
  detectShippingChoice, isLocalCity, packageFor, parseCep, parseMelhorEnvio, renderShippingChoice, renderShippingQuote, sizeFromItems,
} from "../../supabase/functions/_shared/frete";

describe("parseCep", () => {
  it("acha o CEP em vários formatos", () => {
    expect(parseCep("meu cep é 63010-475")).toBe("63010475");
    expect(parseCep("CEP 01310100")).toBe("01310100");
    expect(parseCep("63.010-475")).toBe("63010475");
  });
  it("ignora telefone e mensagem sem CEP", () => {
    expect(parseCep("85 99275-3337")).toBeNull();
    expect(parseCep("5585992753337")).toBeNull();
    expect(parseCep("casa 866")).toBeNull();
    expect(parseCep("60100000 ou 60200000")).toBeNull();
  });
});

describe("isLocalCity", () => {
  it("Fortaleza e região metropolitana", () => {
    expect(isLocalCity("Fortaleza", "CE")).toBe(true);
    expect(isLocalCity("Maracanaú", "CE")).toBe(true);
    expect(isLocalCity("São Gonçalo do Amarante", "CE")).toBe(true);
    expect(isLocalCity("Juazeiro do Norte", "CE")).toBe(false);
    expect(isLocalCity("Cascavel", "PR")).toBe(false);
  });
});

describe("detectShippingChoice", () => {
  it("lê PAC ou Sedex", () => {
    expect(detectShippingChoice("pode ser o PAC")).toBe("pac");
    expect(detectShippingChoice("Sedex")).toBe("sedex");
    expect(detectShippingChoice("pac ou sedex?")).toBeNull();
    expect(detectShippingChoice("espaço")).toBeNull();
  });
});

describe("packageFor", () => {
  const boxes = { "15": { height: 4, width: 20, length: 30, base_kg: 0.2, per_digit_kg: 0.1 } };
  it("soma o peso por algarismo e usa a caixa de 15 como padrão", () => {
    expect(packageFor({ boxes }, 3, 15)).toEqual({ height: 4, width: 20, length: 30, weight: 0.5 });
    expect(packageFor({ boxes }, 3, 20)).toEqual({ height: 4, width: 20, length: 30, weight: 0.5 });
  });
  it("sem caixa configurada não cota", () => {
    expect(packageFor({ boxes: {} }, 3, 15)).toBeNull();
  });
});

describe("Melhor Envio", () => {
  it("pega PAC e Sedex, soma o acréscimo e ordena pelo preço", () => {
    const body = [
      { id: 2, name: "SEDEX", price: "65.40", delivery_time: 3 },
      { id: 1, name: "PAC", custom_price: "38.10", custom_delivery_time: 8 },
      { id: 3, name: ".Package", price: "30.00" },
      { id: 17, error: "x" },
    ];
    expect(parseMelhorEnvio(body, 5)).toEqual([
      { service: "pac", label: "PAC", price: 43.1, days: 8 },
      { service: "sedex", label: "Sedex", price: 70.4, days: 3 },
    ]);
    expect(parseMelhorEnvio({ message: "Unauthenticated." }, 0)).toEqual([]);
  });
});

describe("mensagens", () => {
  const pac = { service: "pac" as const, label: "PAC", price: 43.1, days: 8 };
  it("lista as opções", () => {
    expect(renderShippingQuote("Frete para {cidade}/{uf}:\n{opcoes}", "Juazeiro do Norte", "CE", [pac]))
      .toBe("Frete para Juazeiro do Norte/CE:\n▫️ PAC: *R$43,10* (8 dias úteis)");
  });
  it("orçamento com frete mantém o padrão do total", () => {
    expect(renderShippingChoice("Seu orçamento Melhoraço com {servico} ({frete}, {prazo}) por *{total}*", pac, 220.1))
      .toBe("Seu orçamento Melhoraço com PAC (R$43,10, 8 dias úteis) por *R$220,10*");
  });
  it("tamanho pelos itens", () => {
    expect(sizeFromItems(["Números de inox 20 cm (7)"])).toBe(20);
    expect(sizeFromItems([null])).toBe(15);
  });
});

describe("endereço pelo CEP", () => {
  it("monta o endereço", async () => {
    const { formatAddress } = await import("../../supabase/functions/_shared/frete");
    expect(formatAddress({ city: "Fortaleza", uf: "CE", street: "Rua Ana Bilhar", district: "Meireles" }, "60160110"))
      .toBe("Rua Ana Bilhar, Meireles – Fortaleza/CE – CEP 60160-110");
    expect(formatAddress({ city: "Pindoretama", uf: "CE", street: "", district: "" }, "62860000"))
      .toBe("Pindoretama/CE – CEP 62860-000");
  });
  it("lê número e referência", async () => {
    const { addressDetails } = await import("../../supabase/functions/_shared/frete");
    expect(addressDetails("nº 120, perto da padaria")).toEqual({ number: "120", reference: "perto da padaria" });
    expect(addressDetails("casa 45 B")).toEqual({ number: "45B", reference: "" });
    expect(addressDetails("1500 apto 2")).toEqual({ number: "1500", reference: "apto 2" });
    expect(addressDetails("ok obrigado")).toBeNull();
    expect(addressDetails("60160-110")).toBeNull();
    expect(addressDetails("85 99275-3337")).toBeNull();
  });
});
