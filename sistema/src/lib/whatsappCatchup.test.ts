import { describe, expect, it } from "vitest";
import { catchupKind, catchupPriority, type CatchupFacts } from "../../supabase/functions/_shared/whatsappAutomation";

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
