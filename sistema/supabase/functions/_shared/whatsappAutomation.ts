// Regras puras da automação do WhatsApp (sem banco nem rede), testáveis com Deno/Vitest.

export interface AutomationSettings {
  auto_reply_enabled: boolean;
  auto_quote_enabled: boolean;
  followup_enabled: boolean;
  auto_reply_text: string;
  opening_media_url: string | null;
  lead_keywords: string;
  a1_minutes: number;
  a1_text: string;
  a2_media_url: string | null;
  a2_text: string;
  a3_hours: number;
  a3_text: string;
  b1_minutes: number;
  b1_text: string;
  b2_text: string;
  b3_hours: number;
  b3_text: string;
  auto_price_enabled: boolean;
  price_quote_text: string;
  outreach_enabled: boolean;
  outreach_daily_limit: number;
  recovery_text: string;
  charge_text: string;
}

/** Marca da mensagem de orçamento copiada da página /interno. */
export const QUOTE_MARKER = "seu orcamento melhoraco";

const strip = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Primeiro nome "apresentável" do nome do perfil; vazio quando parece empresa, emoji ou apelido estranho. */
export function firstName(pushName: string | null | undefined): string {
  const word = (pushName ?? "").trim().split(/\s+/)[0] ?? "";
  if (!/^[A-Za-zÀ-ÖØ-öø-ÿ]{2,20}$/.test(word)) return "";
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

/** Troca {nome} por ", Fulano" / " Fulano" conforme a pontuação; sem nome, some. */
export function fillTemplate(template: string, name: string): string {
  return template
    .replace(/\{nome\}([!,.?])/g, (_m, p) => (name ? ` ${name}${p}` : p))
    .replace(/\{nome\}/g, name ? ` ${name}` : "")
    .replace(/^\s+/, "");
}

/** Mensagem que veio de anúncio de clique para o WhatsApp (o WhatsApp Web marca no contextInfo). */
export function adInfo(raw: unknown): Record<string, unknown> | null {
  const seen = new Set<unknown>();
  const walk = (node: unknown, depth: number): Record<string, unknown> | null => {
    if (!node || typeof node !== "object" || depth > 6 || seen.has(node)) return null;
    seen.add(node);
    const obj = node as Record<string, unknown>;
    if (obj.externalAdReply && typeof obj.externalAdReply === "object") {
      const ad = obj.externalAdReply as Record<string, unknown>;
      return { title: ad.title ?? null, sourceId: ad.sourceId ?? null, sourceUrl: ad.sourceUrl ?? null, sourceType: ad.sourceType ?? null };
    }
    const src = String(obj.conversionSource ?? obj.entryPointConversionSource ?? "");
    if (/ad|ctwa/i.test(src)) return { conversionSource: src, entryPointConversionApp: obj.entryPointConversionApp ?? null };
    for (const v of Object.values(obj)) {
      const found = walk(v, depth + 1);
      if (found) return found;
    }
    return null;
  };
  return walk(raw, 0);
}

export function matchesKeywords(text: string | null | undefined, keywordsCsv: string): boolean {
  const t = strip(text ?? "");
  if (!t) return false;
  return keywordsCsv
    .split(",")
    .map((k) => strip(k.trim()))
    .filter(Boolean)
    .some((k) => t.includes(k));
}

/** Cliente pedindo para parar de receber mensagens. */
export function isStopRequest(text: string | null | undefined): boolean {
  const t = strip(text ?? "").trim();
  return /^(parar|pare|sair|stop|cancelar)$/.test(t) ||
    /(nao (tenho|tenho mais) interesse|nao quero mais|para de (me )?mandar|nao me mande)/.test(t);
}

/** Hora local de Fortaleza (UTC-3, sem horário de verão). */
export function fortalezaHour(now = new Date()): number {
  return (now.getUTCHours() + 21) % 24;
}

/** Fortaleza: segunda a sábado, 8h às 20h. */
export function withinSendingHours(now = new Date()): boolean {
  const local = new Date(now.getTime() - 3 * 3_600_000);
  const day = local.getUTCDay();
  const hour = local.getUTCHours();
  return day !== 0 && hour >= 8 && hour < 20;
}

export type Sequence = "abertura" | "orcamento";

export interface LeadState {
  followup_seq: Sequence | null;
  followup_step: number;
  followup_last_at: string | null;
  stopped_at: string | null;
}

export interface ConversationFacts {
  lastIn: string | null;
  lastOut: string | null;
  /** Primeira mensagem da loja para o contato (a abertura). */
  firstOut: string | null;
  /** Última mensagem de orçamento ("Seu orçamento Melhoraço") enviada. */
  quoteSentAt: string | null;
}

const t = (iso: string | null) => (iso ? Date.parse(iso) : 0);
const fortalezaDate = (ms: number) => new Date(ms - 3 * 3_600_000).toISOString().slice(0, 10);

/** Em qual sequência o contato está agora, ou null quando cabe ao atendente. */
export function currentSequence(f: ConversationFacts): Sequence | null {
  if (!f.lastOut || (f.lastIn && t(f.lastIn) >= t(f.lastOut))) return null; // a vez é da loja
  if (f.quoteSentAt && (!f.lastIn || t(f.quoteSentAt) > t(f.lastIn))) return "orcamento";
  if (f.firstOut && (!f.lastIn || t(f.lastIn) < t(f.firstOut))) return "abertura";
  return null; // conversa andou e esfriou fora do roteiro: vai para a lista do atendente
}

/**
 * Próxima mensagem do roteiro que está vencida (1, 2 ou 3), seguindo a página /interno:
 * 1ª após X minutos, 2ª no dia seguinte a partir das 9h, 3ª (última) Y horas depois da 2ª.
 * Se o cliente respondeu ou a sequência mudou, recomeça do zero.
 */
export function dueStep(
  lead: LeadState,
  f: ConversationFacts,
  s: Pick<AutomationSettings, "a1_minutes" | "a3_hours" | "b1_minutes" | "b3_hours">,
  now = new Date(),
): { seq: Sequence; step: 1 | 2 | 3 } | null {
  if (lead.stopped_at) return null;
  const seq = currentSequence(f);
  if (!seq) return null;
  const restarted = lead.followup_seq !== seq || (f.lastIn && lead.followup_last_at && t(f.lastIn) > t(lead.followup_last_at));
  const step = restarted ? 0 : lead.followup_step;
  const nowMs = now.getTime();
  if (step === 0) {
    const base = seq === "orcamento" ? t(f.quoteSentAt) : t(f.lastOut);
    const minutes = seq === "orcamento" ? s.b1_minutes : s.a1_minutes;
    return nowMs - base >= minutes * 60_000 ? { seq, step: 1 } : null;
  }
  const last = t(lead.followup_last_at);
  if (!last) return null;
  if (step === 1) {
    const localHour = new Date(nowMs - 3 * 3_600_000).getUTCHours();
    return fortalezaDate(nowMs) > fortalezaDate(last) && localHour >= 9 ? { seq, step: 2 } : null;
  }
  if (step === 2) {
    const hours = seq === "orcamento" ? s.b3_hours : s.a3_hours;
    return nowMs - last >= hours * 3_600_000 ? { seq, step: 3 } : null;
  }
  return null;
}

/** Valores do último orçamento enviado, para preencher {total}, {economia} e {parcela}. */
export function quoteValues(body: string | null | undefined): Record<string, string> {
  const text = body ?? "";
  const pick = (re: RegExp) => text.match(re)?.[1];
  const out: Record<string, string> = {};
  const total = pick(/por \*?R\$\s?([\d.,]+)\*?/i);
  const economia = pick(/economiza R\$\s?([\d.,]+)/i);
  const parcela = pick(/\dx de R\$\s?([\d.,]+)/i);
  if (total) out.total = `R$${total}`;
  if (economia) out.economia = `R$${economia}`;
  if (parcela) out.parcela = `R$${parcela}`;
  return out;
}

/** Troca {variáveis}; devolve null se faltar alguma (melhor não mandar do que mandar errado). */
export function fillVars(template: string, vars: Record<string, string>): string | null {
  let missing = false;
  const out = template.replace(/\{(total|economia|parcela)\}/g, (_m, k: string) => {
    if (!vars[k]) missing = true;
    return vars[k] ?? "";
  });
  return missing ? null : out;
}

/** Sem foto configurada, tira a linha que aponta para ela ("👆"). */
export function withoutPhotoLine(text: string): string {
  return text.split("\n").filter((l) => !l.includes("👆")).join("\n").replace(/^\s+/, "");
}

export const isQuoteMessage = (body: string | null | undefined) => strip(body ?? "").includes(QUOTE_MARKER);

/**
 * Número da casa numa resposta curta ("7630", "casa 245", "nº 12A", "é o 1500").
 * Só aceita mensagens curtas com um único número, sem tamanho diferente de 15cm.
 */
export function parseHouseNumber(text: string | null | undefined): { numero: string; digitos: number } | null {
  const raw = (text ?? "").trim();
  if (!raw || raw.length > 25) return null;
  const lower = strip(raw);
  if (/\b(20|30)\s*cm\b/.test(lower)) return null; // pediu outro tamanho: atendente
  const s = lower.replace(/\b15\s*cm\b/, " ");
  const groups = s.match(/\d+/g) ?? [];
  if (groups.length !== 1) return null;
  const rest = s.replace(/(casa|numero|n[o°º]?|e|o|eh|é|meu|minha|da|do|:|\.|,|-|\s)+/g, " ");
  const m = rest.match(/^\s*(\d{1,5})\s*([a-z])?\s*$/);
  if (!m) return null;
  const numero = (m[1] + (m[2] ?? "")).toUpperCase();
  return { numero, digitos: numero.length };
}

/** R$177 / R$1.080 / R$78,67 — sem centavos quando é valor redondo, como no /interno. */
export function brlShort(value: number): string {
  const cents = Math.round(value * 100);
  const whole = cents % 100 === 0;
  return `R$${(cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
}

/** Valores do orçamento de 15cm: preço promocional e "de" (preço cheio) por dígito. */
export function priceQuote(digitos: number, unit: number, fullUnit: number) {
  const total = digitos * unit;
  const de = digitos * fullUnit;
  return { total, de, economia: Math.max(0, de - total), parcela: total / 3 };
}

export function fillQuoteTemplate(template: string, numero: string, digitos: number, unit: number, fullUnit: number): string {
  const q = priceQuote(digitos, unit, fullUnit);
  const vars: Record<string, string> = {
    numero, digitos: String(digitos), de: brlShort(q.de), total: brlShort(q.total), economia: brlShort(q.economia), parcela: brlShort(q.parcela),
  };
  // Substituição por função: "R$" no valor não pode virar padrão de replace ($1, $&...).
  return template.replace(/\{(numero|digitos|de|total|economia|parcela)\}/g, (_m, k: string) => vars[k]);
}

/** Recuperação/cobrança: troca {nome}, {total} e {total_frase} (": *R$177*" ou nada quando não há valor). */
export function renderOutreach(template: string, name: string, total: number | null): string | null {
  if (/\{total\}/.test(template) && !total) return null; // cobrança sem valor: não manda
  return fillTemplate(template, firstName(name))
    .replace(/\{total_frase\}/g, () => (total ? `: *${brlShort(total)}*` : ""))
    .replace(/\{total\}/g, () => (total ? brlShort(total) : ""));
}

/** Fortaleza: segunda a sábado, 9h às 19h (janela mais curta para recuperação). */
export function withinOutreachHours(now = new Date()): boolean {
  const local = new Date(now.getTime() - 3 * 3_600_000);
  return local.getUTCDay() !== 0 && local.getUTCHours() >= 9 && local.getUTCHours() < 19;
}
