import { describe, expect, it } from "vitest";
import { awaitingReply, formatWaPhone, groupConversations, phoneKey, windowHoursLeft, type WaMessage } from "./whatsappInbox";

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
