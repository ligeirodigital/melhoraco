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
  /** Mensagem mandada pelo robô (abertura, orçamento, follow-up...): o nome da automação. */
  automation?: string | null;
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
  if (phone?.startsWith("ig:")) return "Instagram";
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

// ---------- Filtros da lista de conversas ----------

export type InboxFilter = "todas" | "nao_respondidas" | "humano" | "robo" | "cliente" | "anuncio" | "pausado";

export const INBOX_FILTERS: { id: InboxFilter; label: string; hint: string }[] = [
  { id: "todas", label: "Todas", hint: "Todas as conversas" },
  { id: "nao_respondidas", label: "Não respondidas", hint: "A última mensagem é do cliente" },
  { id: "humano", label: "Aguardando atendente", hint: "Cliente esperando e o robô não vai responder" },
  { id: "robo", label: "Com o robô", hint: "Lead que o robô está atendendo" },
  { id: "cliente", label: "Aguardando cliente", hint: "A última mensagem é nossa" },
  { id: "anuncio", label: "Do anúncio", hint: "Chegou pelo anúncio do Meta" },
  { id: "pausado", label: "Robô pausado", hint: "Robô parado neste contato" },
];

export interface InboxLead {
  stopped_at: string | null;
  from_ad: boolean;
}

/** O robô responde em segundos; parada há mais que isso sem resposta, a conversa é do atendente. */
export const ROBOT_GRACE_MINUTES = 3;

/** Em quais filtros a conversa entra (sempre em "todas"). */
export function conversationFilters(c: WaConversation, lead: InboxLead | undefined, now = new Date()): Set<InboxFilter> {
  const out = new Set<InboxFilter>(["todas"]);
  const robotActive = !!lead && !lead.stopped_at;
  if (lead?.from_ad) out.add("anuncio");
  if (lead?.stopped_at) out.add("pausado");
  if (awaitingReply(c)) {
    out.add("nao_respondidas");
    const minutes = (now.getTime() - Date.parse(c.lastMessage.sent_at ?? "")) / 60_000;
    if (!robotActive || minutes >= ROBOT_GRACE_MINUTES) out.add("humano");
    else out.add("robo");
  } else {
    out.add("cliente");
    if (robotActive && c.lastMessage.automation) out.add("robo");
  }
  return out;
}

/** Busca por nome (do contato ou do cadastro) ou pelos dígitos do telefone. */
export function matchesSearch(c: WaConversation, term: string, clientName?: string | null): boolean {
  const t = term.trim().toLowerCase();
  if (!t) return true;
  const d = digits(t);
  if (d.length >= 3 && digits(c.phone).includes(d)) return true;
  return [c.name, clientName].some((n) => (n ?? "").toLowerCase().includes(t));
}
