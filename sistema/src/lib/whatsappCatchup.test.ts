import { describe, expect, it } from "vitest";
import { catchupKind, catchupPriority, isConversationCloser, shouldSendHold, type CatchupFacts } from "../../supabase/functions/_shared/whatsappAutomation";

const now = new Date("2026-12-08T15:00:00Z");
const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
const base: CatchupFacts = {
  lastIn: ago(30), lastOut: ago(40), handledIn: null, isLead: true, leadStopReason: null,
  hadBefore: true, knownClient: false, openQuote: null,
};
const kind = (f: Partial<CatchupFacts>) => catchupKind({ ...base, ...f }, now);

describe("catchupKind (retomada de quem ficou sem resposta)", () => {
  it("lead ativo esperando há 30 min: continua o atendimento", () => {
    expect(kind({})).toBe("lead");
  });
  it("a loja já respondeu: não mexe", () => {
    expect(kind({ lastOut: ago(10) })).toBeNull();
  });
  it("espera o atendente por 15 min antes de entrar", () => {
    expect(kind({ lastIn: ago(10) })).toBeNull();
  });
  it("não retoma a mesma mensagem duas vezes", () => {
    expect(kind({ handledIn: ago(30) })).toBeNull();
    expect(kind({ handledIn: ago(60) })).toBe("lead");
  });
  it("mensagem da queda de 2 dias atrás ainda é retomada; mais de 7 dias não", () => {
    expect(kind({ lastIn: ago(2 * 24 * 60), lastOut: ago(3 * 24 * 60) })).toBe("lead");
    expect(kind({ lastIn: ago(8 * 24 * 60), lastOut: ago(9 * 24 * 60) })).toBeNull();
  });
  it("quem pediu para parar nunca é retomado", () => {
    expect(kind({ leadStopReason: "cliente pediu para parar", openQuote: "pendente" })).toBeNull();
  });
  it("conversa do atendente com orçamento pendente: o robô assume", () => {
    expect(kind({ isLead: false, knownClient: true, openQuote: "pendente" })).toBe("orcamento");
    expect(kind({ leadStopReason: "mais de 14 dias", openQuote: "pendente" })).toBe("orcamento");
  });
  it("pedido aprovado em andamento: só avisa que viu", () => {
    expect(kind({ isLead: false, knownClient: true, openQuote: "aprovado" })).toBe("pedido");
  });
  it("contato novo que chegou durante a queda (até 3 dias)", () => {
    expect(kind({ isLead: false, hadBefore: false, lastOut: null })).toBe("novo");
    expect(kind({ isLead: false, hadBefore: false, lastOut: null, lastIn: ago(4 * 24 * 60) })).toBeNull();
  });
  it("contato pessoal (já conversava, sem lead nem orçamento): não mexe", () => {
    expect(kind({ isLead: false, hadBefore: true })).toBeNull();
    expect(kind({ isLead: false, hadBefore: false, knownClient: true })).toBeNull();
  });
  it("prioridade: negociação antes de pedido e de contato novo", () => {
    expect(catchupPriority("lead")).toBeLessThan(catchupPriority("pedido"));
    expect(catchupPriority("pedido")).toBeLessThan(catchupPriority("novo"));
  });
});

describe("isConversationCloser (mensagem que não pede resposta)", () => {
  it.each([
    ["Ok muito obrigada.", "text"], ["Vou  ver? Obrigado  uma boa noite.", "text"], ["Nao, vou deixar pra o próximo ano.", "text"],
    ["já comprei muito obrigada", "text"], ["Obg. Vou pesquisar e se for o caso...retorno", "text"], ["[figurinha]", "sticker"],
    ["Olá!\n\nTudo bem! \n\nEm breve, retorno o contato 💎", "text"], ["Ok", "text"], ["Ok ..obgdo", "text"], ["nao", "text"],
    ["👍🙏", "text"],
  ])("encerra: %s", (text, type) => {
    expect(isConversationCloser(text, type)).toBe(true);
  });
  it.each([
    ["Gostaria de fazer um pedido de numeros residenciais.", "text"], ["Moro no Crato Ceará", "text"], ["Bom dia", "text"],
    ["Ok, quanto fica o 125?", "text"], ["obrigado, e o de 20cm?", "text"], ["[áudio]", "audio"], ["[imagem]", "image"],
  ])("pede resposta: %s", (text, type) => {
    expect(isConversationCloser(text, type)).toBe(false);
  });
  it("catchupKind ignora quem encerrou a conversa", () => {
    expect(kind({ lastText: "Ok muito obrigada.", lastType: "text" })).toBeNull();
    expect(kind({ lastText: "Gostaria de fazer um pedido", lastType: "text" })).toBe("lead");
  });
  it("aviso \"já te respondo\" só até 24h", () => {
    expect(shouldSendHold(ago(60), now)).toBe(true);
    expect(shouldSendHold(ago(30 * 60), now)).toBe(false);
  });
});

import { splitCep } from "../../supabase/functions/_shared/frete";
import { parseHouseNumber, parseSizedHouse } from "../../supabase/functions/_shared/whatsappAutomation";

describe("splitCep (número da casa e CEP na mesma mensagem)", () => {
  it.each([
    ["245, 60123-456", "60123456", "245"],
    ["Casa 12 CEP 60.123-456", "60123456", "12"],
    ["cep: 60123456 número 1520", "60123456", "1520"],
    ["60123-456\n245", "60123456", "245"],
  ])("%s", (text, cep, numero) => {
    const r = splitCep(text)!;
    expect(r.cep).toBe(cep);
    expect(parseHouseNumber(r.rest)?.numero).toBe(numero);
  });
  it("com tamanho", () => {
    const r = splitCep("125 20cm 95700-000")!;
    expect(r.cep).toBe("95700000");
    expect(parseSizedHouse(r.rest)).toEqual({ numero: "125", size: 20 });
  });
  it("só o CEP", () => {
    expect(splitCep("meu cep é 60123-456")?.rest).toBe("meu é");
    expect(splitCep("245")).toBeNull();
  });
});
