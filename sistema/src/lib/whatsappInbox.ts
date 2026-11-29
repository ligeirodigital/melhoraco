// Regras puras da caixa de entrada do WhatsApp (agrupamento, janela de 24h, telefones).

export interface WaMessage {
  id: string;
  direction: "in" | "out";
  contact_phone: string | null;
  contact_name: string | null;
  body: string | null;
  message_type: string | null;
  status: string | null;
  sent_at: string | null;
}

export interface WaConversation {
  phone: string;
  name: string | null;
  lastMessage: WaMessage;
  lastInboundAt: string | null;
  messages: WaMessage[];
}

export const WINDOW_HOURS = 24;

export const digits = (phone: string | null | undefined) => (phone ?? "").replace(/\D/g, "");

/**
 * Chave para casar o número do WhatsApp com o cadastro de clientes.
 * Usa os 8 últimos dígitos: o cadastro mistura "85 9xxxx-xxxx", "+55 (85) xxxx-xxxx" e números sem o 9 extra.
 */
export const phoneKey = (phone: string | null | undefined) => {
  const d = digits(phone);
  return d.length >= 8 ? d.slice(-8) : "";
};

/** Formata 5585999998888 como (85) 99999-8888; outros formatos voltam como vieram. */
export function formatWaPhone(phone: string | null | undefined): string {
  const d = digits(phone);
  const local = d.startsWith("55") && (d.length === 12 || d.length === 13) ? d.slice(2) : null;
  if (!local) return d ? `+${d}` : "";
  const ddd = local.slice(0, 2);
  const rest = local.slice(2);
  return rest.length === 9
    ? `(${ddd}) ${rest.slice(0, 5)}-${rest.slice(5)}`
    : `(${ddd}) ${rest.slice(0, 4)}-${rest.slice(4)}`;
}

/** Agrupa mensagens por contato, conversa mais recente primeiro, mensagens em ordem cronológica. */
export function groupConversations(messages: WaMessage[]): WaConversation[] {
  const byPhone = new Map<string, WaMessage[]>();
  for (const m of messages) {
    if (!m.contact_phone || !m.sent_at) continue; // status sem mensagem enviada por nós
    const list = byPhone.get(m.contact_phone) ?? [];
    list.push(m);
    byPhone.set(m.contact_phone, list);
  }
  const conversations: WaConversation[] = [];
  for (const [phone, list] of byPhone) {
    list.sort((a, b) => Date.parse(a.sent_at!) - Date.parse(b.sent_at!));
    const inbound = list.filter((m) => m.direction === "in");
    const named = [...inbound].reverse().find((m) => m.contact_name);
    conversations.push({
      phone,
      name: named?.contact_name ?? null,
      lastMessage: list[list.length - 1],
      lastInboundAt: inbound.length ? inbound[inbound.length - 1].sent_at : null,
      messages: list,
    });
  }
  return conversations.sort((a, b) => Date.parse(b.lastMessage.sent_at!) - Date.parse(a.lastMessage.sent_at!));
}

/** Horas que ainda restam para responder grátis; 0 quando a janela fechou. */
export function windowHoursLeft(lastInboundAt: string | null, now = new Date()): number {
  if (!lastInboundAt) return 0;
  const elapsed = (now.getTime() - Date.parse(lastInboundAt)) / 3_600_000;
  return Math.max(0, WINDOW_HOURS - elapsed);
}

/** Conversa esperando resposta: a última mensagem é do cliente. */
export const awaitingReply = (c: WaConversation) => c.lastMessage.direction === "in";
