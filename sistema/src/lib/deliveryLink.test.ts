import { describe, expect, it } from "vitest";
import { formatPhone, mapsUrl, motoboyMessage, phoneWithCountry, whatsappShareUrl, DELIVERY_TOKEN_RE } from "./deliveryLink";
import { isMotoboyOrderNsu, motoboyBalance, motoboyOrderNsu } from "../../supabase/functions/_shared/motoboy";

describe("identificador da cobrança do motoboy", () => {
  it("usa o order_nsu do pedido + -M e os centavos já recebidos", () => {
    expect(motoboyOrderNsu("MEL-20261217-0BFAAA", 0)).toBe("MEL-20261217-0BFAAA-M0");
    expect(motoboyOrderNsu("MEL-20261217-0BFAAA", 88.5)).toBe("MEL-20261217-0BFAAA-M8850");
  });

  it("o mesmo saldo gera o mesmo identificador (tocar de novo não cria outra cobrança)", () => {
    expect(motoboyOrderNsu("MEL-20261217-0BFAAA", 50)).toBe(motoboyOrderNsu("MEL-20261217-0BFAAA", 50.0000001));
  });

  it("o webhook reconhece só a cobrança do motoboy", () => {
    expect(isMotoboyOrderNsu("MEL-20261217-0BFAAA-M0")).toBe(true);
    expect(isMotoboyOrderNsu("MEL-20261217-0BFAAA-M8850")).toBe(true);
    expect(isMotoboyOrderNsu("MEL-20261217-0BFAAA")).toBe(false); // total
    expect(isMotoboyOrderNsu("MEL-20261217-0BFAAA-S")).toBe(false); // sinal
    expect(isMotoboyOrderNsu("MEL-20261217-0BFAAA-R8850")).toBe(false); // restante do cliente
    expect(isMotoboyOrderNsu("MEL-20261217-0BFAAA-PLQ2X")).toBe(false); // parcelas
    expect(isMotoboyOrderNsu("MEL-20261217-0BFAAA-MX")).toBe(false);
  });

  it("cobra só o saldo, nunca negativo", () => {
    expect(motoboyBalance(177, 0)).toBe(177);
    expect(motoboyBalance(177, 88.5)).toBe(88.5);
    expect(motoboyBalance(177, 200)).toBe(0);
    expect(motoboyBalance(0.3, 0.1)).toBe(0.2);
  });
});

describe("página e mensagem do motoboy", () => {
  it("aceita o token antigo (12) e o novo (20), e nada fora disso", () => {
    expect(DELIVERY_TOKEN_RE.test("jzyaph9qs69n")).toBe(true);
    expect(DELIVERY_TOKEN_RE.test("jzyaph9qs69nk7gbt49v")).toBe(true);
    expect(DELIVERY_TOKEN_RE.test("a".repeat(25))).toBe(false);
    expect(DELIVERY_TOKEN_RE.test("abc12345")).toBe(false); // pay_code do cliente
    expect(DELIVERY_TOKEN_RE.test("JZYAPH9QS69N")).toBe(false);
  });

  it("telefone para ligar/WhatsApp com 55 e formatado na tela", () => {
    expect(phoneWithCountry("8591887833")).toBe("5585991887833"); // celular antigo sem o 9
    expect(phoneWithCountry("8532221234")).toBe("558532221234"); // fixo fica igual
    expect(formatPhone("8591887833")).toBe("(85) 99188-7833");
    expect(phoneWithCountry("5585991887833")).toBe("5585991887833");
    expect(phoneWithCountry("123")).toBeNull();
    expect(formatPhone("85991887833")).toBe("(85) 99188-7833");
    expect(formatPhone("5585991887833")).toBe("(85) 99188-7833");
  });

  it("monta a mensagem com endereço, Maps, valor e link", () => {
    const msg = motoboyMessage({
      clientName: "Lucia Alves",
      address: "Rua A, 10 - Centro, Fortaleza",
      amount: 177,
      link: "https://melhoraco.vercel.app/sistema/entrega/jzyaph9qs69n",
    });
    expect(msg).toContain("*Lucia Alves*");
    expect(msg).toContain("📍 Rua A, 10 - Centro, Fortaleza");
    expect(mapsUrl("Rua Brigadeiro Torres, 1524, João XXIII, Fortaleza - CE")).toBe(
      "https://www.google.com/maps/search/Rua+Brigadeiro+Torres,+1524,+Joao+XXIII,+Fortaleza+-+CE",
    );
    expect(msg).toContain(mapsUrl("Rua A, 10 - Centro, Fortaleza"));
    expect(msg).toMatch(/Receber na entrega: \*R\$\s?177,00\*/);
    expect(msg.endsWith("https://melhoraco.vercel.app/sistema/entrega/jzyaph9qs69n")).toBe(true);
  });

  it("pedido já pago avisa que não precisa cobrar", () => {
    const msg = motoboyMessage({ address: "Rua B", amount: 0, link: "x" });
    expect(msg).toContain("não precisa cobrar");
    expect(msg).not.toContain("*Lucia");
  });

  it("compartilha sem número (escolhe o contato no WhatsApp)", () => {
    expect(whatsappShareUrl("oi tudo")).toBe("https://wa.me/?text=oi%20tudo");
  });
});
