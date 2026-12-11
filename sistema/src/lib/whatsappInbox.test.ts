import { describe, expect, it } from "vitest";
import { awaitingReply, conversationFilters, formatWaPhone, groupConversations, matchesSearch, phoneKey, windowHoursLeft, type WaMessage } from "./whatsappInbox";

const msg = (over: Partial<WaMessage>): WaMessage => ({
  id: Math.random().toString(36),
  direction: "in",
  contact_phone: "5585999998888",
  contact_name: null,
  body: "oi",
  message_type: "text",
  status: null,
  sent_at: "2026-11-29T10:00:00Z",
  ...over,
});

describe("caixa de entrada do WhatsApp", () => {
  it("agrupa por contato, conversa mais recente primeiro", () => {
    const convs = groupConversations([
      msg({ contact_phone: "5585111111111", sent_at: "2026-11-29T09:00:00Z", contact_name: "Ana" }),
      msg({ sent_at: "2026-11-29T10:00:00Z", contact_name: "Bia" }),
      msg({ direction: "out", sent_at: "2026-11-29T10:05:00Z" }),
    ]);
    expect(convs.map((c) => c.phone)).toEqual(["5585999998888", "5585111111111"]);
    expect(convs[0].name).toBe("Bia");
    expect(convs[0].messages).toHaveLength(2);
    expect(convs[0].lastInboundAt).toBe("2026-11-29T10:00:00Z");
    expect(awaitingReply(convs[0])).toBe(false);
    expect(awaitingReply(convs[1])).toBe(true);
  });

  it("ignora linhas de status sem mensagem", () => {
    expect(groupConversations([msg({ direction: "out", sent_at: null, body: null, status: "read" })])).toEqual([]);
  });

  it("calcula as horas restantes da janela de 24h", () => {
    const now = new Date("2026-11-29T20:00:00Z");
    expect(windowHoursLeft("2026-11-29T10:00:00Z", now)).toBe(14);
    expect(windowHoursLeft("2026-11-27T10:00:00Z", now)).toBe(0);
    expect(windowHoursLeft(null, now)).toBe(0);
  });

  it("casa telefones pelos 8 últimos dígitos e formata números do Brasil", () => {
    expect(phoneKey("5585999998888")).toBe(phoneKey("(85) 99999-8888"));
    expect(phoneKey("+55 (85) 9999-8888")).toBe(phoneKey("85 99999-8888"));
    expect(formatWaPhone("5585999998888")).toBe("(85) 99999-8888");
    expect(formatWaPhone("558599998888")).toBe("(85) 9999-8888");
    expect(formatWaPhone("16315551181")).toBe("+16315551181");
  });
});

describe("filtros da lista", () => {
  const now = new Date("2026-11-30T15:00:00Z");
  const conv = (direction: "in" | "out", minutesAgo: number, automation: string | null = null) =>
    groupConversations([msg({ contact_phone: "5585999990000", direction, automation, sent_at: new Date(now.getTime() - minutesAgo * 60_000).toISOString() })])[0];
  const lead = { stopped_at: null, from_ad: true };

  it("cliente sem lead esperando: não respondida e aguardando atendente", () => {
    const f = conversationFilters(conv("in", 1), undefined, now);
    expect([...f].sort()).toEqual(["humano", "nao_respondidas", "todas"]);
  });
  it("lead do robô que acabou de escrever fica com o robô; depois de 3 min vai para o atendente", () => {
    expect(conversationFilters(conv("in", 1), lead, now).has("robo")).toBe(true);
    expect(conversationFilters(conv("in", 1), lead, now).has("humano")).toBe(false);
    expect(conversationFilters(conv("in", 5), lead, now).has("humano")).toBe(true);
  });
  it("robô pausado: cliente esperando vai direto para o atendente", () => {
    const f = conversationFilters(conv("in", 1), { stopped_at: now.toISOString(), from_ad: false }, now);
    expect(f.has("humano") && f.has("pausado")).toBe(true);
  });
  it("última mensagem do robô: aguardando cliente e com o robô", () => {
    const f = conversationFilters(conv("out", 30, "auto_price"), lead, now);
    expect(f.has("cliente") && f.has("robo") && f.has("anuncio")).toBe(true);
    expect(conversationFilters(conv("out", 30, null), lead, now).has("robo")).toBe(false);
  });
  it("busca por nome ou dígitos do telefone", () => {
    const c = conv("in", 1);
    expect(matchesSearch(c, "9999", null)).toBe(true);
    expect(matchesSearch(c, "maria", "Maria Silva")).toBe(true);
    expect(matchesSearch(c, "joão", "Maria Silva")).toBe(false);
  });
});

import { formatWaPhone as _fmt } from "./whatsappInbox";
describe("contato do Instagram", () => {
  it("aparece como Instagram", () => {
    expect(_fmt("ig:17841400000000000")).toBe("Instagram");
  });
});
