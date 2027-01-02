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
  faq_enabled: boolean;
  faq: FaqEntry[];
  audio_reply_enabled: boolean;
  audio_reply_text: string;
  closing_enabled: boolean;
  multi_house_enabled: boolean;
  closing_upsell_text: string;
  postsale_enabled: boolean;
  postsale_text: string;
  postsale_review_text?: string;
  postsale_referral_text?: string;
  postsale_photo_text?: string;
  review_url: string | null;
  pay_reminder_enabled: boolean;
  pay_reminder_text: string;
  monthly_goal: number;
  site_followup_enabled: boolean;
  site_followup_text: string;
  waiting_alert_enabled: boolean;
  waiting_alert_minutes: number;
  reactivation_text: string;
  referral_reply_text: string;
  photo_thanks_text: string;
  ai_reply_enabled: boolean;
  ai_knowledge: string;
  size_quote_text: string;
  status_notify_enabled: boolean;
  status_paid_text: string;
  status_production_text: string;
  status_delivered_text: string;
  deposit_enabled: boolean;
  deposit_text: string;
  preview_enabled: boolean;
  preview_text: string;
  address_enabled: boolean;
  address_reply_text: string;
  address_done_text: string;
  pix_receipt_enabled: boolean;
  pix_receipt_reply_text: string;
  install_quote_text: string;
  catchup_enabled?: boolean;
  catchup_hold_text?: string;
}

/** Instalação em Fortaleza (mesmo valor da página do orçamento e da resposta pronta). */
export const INSTALL_FEE = 100;

/** Tira as linhas com {variável} que ficou sem valor (ex.: 20cm fora do catálogo) e troca as outras. */
function fillLines(text: string, vars: Record<string, string | undefined>, names: string[]): string {
  const re = new RegExp(`\\{(${names.join("|")})\\}`, "g");
  return text
    .split("\n")
    .filter((line) => ![...line.matchAll(re)].some((m) => vars[m[1]] === undefined))
    .join("\n")
    .replace(re, (_m, k: string) => vars[k] ?? "");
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

/** Motivos de parada que NÃO são opt-out: o robô só parou de acompanhar. */
export const REACTIVATABLE_STOP_REASONS = ["mais de 14 dias", "pedido aprovado", "orçamento recusado"] as const;

/** Janela anti-spam: não repetir a mensagem pronta se ela saiu há menos disto. */
export const REACTIVATION_OPENING_COOLDOWN_HOURS = 24;

/**
 * Contato antigo/parado que volta a mandar mensagem deve ser reativado e receber a
 * mensagem pronta na hora, igual lead novo — exceto quem pediu para parar, disse que
 * não quer ou foi pausado pelo atendente (esses seguem as regras próprias).
 * `lastOpeningAt`: última mensagem pronta/abertura enviada; dentro da janela
 * anti-spam reativa sem repetir a abertura (a conversa segue pelo fluxo normal).
 */
export function leadReactivation(
  lead: { stopped_at: string | null; stop_reason?: string | null },
  lastOpeningAt: string | null,
  now = new Date(),
): { reactivate: boolean; sendOpening: boolean } {
  if (!lead.stopped_at) return { reactivate: false, sendOpening: false };
  if (!(REACTIVATABLE_STOP_REASONS as readonly string[]).includes(lead.stop_reason ?? "")) {
    return { reactivate: false, sendOpening: false };
  }
  const recent = !!lastOpeningAt &&
    now.getTime() - Date.parse(lastOpeningAt) < REACTIVATION_OPENING_COOLDOWN_HOURS * 3_600_000;
  return { reactivate: true, sendOpening: !recent };
}

/** "Quero" de quem tinha dito que não ia querer: recomeça o atendimento do início. */
export function isRestartRequest(text: string | null | undefined): boolean {
  const t = strip(text ?? "").trim().replace(/[!.\s]+$/g, "");
  return t.length <= 40 && /^(oi,? |ola,? )?(sim,? )?(eu )?quero\b/.test(t);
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
  // Último "por R$…" da mensagem: com código de indicação, a linha do desconto vem depois.
  const totals = [...text.matchAll(/por \*?R\$\s?([\d.,]+)\*?/gi)];
  const total = totals.length ? totals[totals.length - 1][1] : undefined;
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

/** Cliente quer fechar ("quero", "quero sim", "pode fechar", "vou querer", "fechado"), sem dizer Pix ou cartão. */
export function detectWantsToClose(text: string | null | undefined): boolean {
  const t = strip(text ?? "").trim().replace(/[!.\s]+$/g, "");
  if (!t || t.length > 30) return false;
  return /^(sim,? )?(eu )?(quero|vou querer|pode fechar|fechado|fechar|bora fechar|quero fechar|quero sim|sim quero|quero comprar|vou levar)( sim| esse| esses| sim obrigad[oa])?$/.test(t);
}

/** Troca {link} pelo link; sem link, tira a(s) linha(s) que o usam. */
export function withLink(text: string, link: string | null): string {
  if (link) return text.replace(/\{link\}/g, () => link);
  return text.split("\n").filter((l) => !l.includes("{link}")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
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

/**
 * Número da casa no meio de uma frase ("É 866, quanto é que fica?", "quero pra casa 1302 quanto sai").
 * Só quando há um único número na mensagem e nada indica que ele é outra coisa (quantidade, preço,
 * telefone, CEP, data, tamanho). Tamanho 20/30 cm vem junto, para o orçamento sob medida.
 */
export function houseNumberInSentence(text: string | null | undefined): { numero: string; size: 15 | 20 | 30 } | null {
  const raw = (text ?? "").trim();
  if (!raw || raw.length > 140) return null;
  let t = strip(raw);
  const sizes = [...t.matchAll(/\b(15|20|30)\s*(cm|centimetros?)\b/g)].map((m) => Number(m[1]) as 15 | 20 | 30);
  if (new Set(sizes).size > 1) return null;
  t = t.replace(/\b(15|20|30)\s*(cm|centimetros?)\b/g, " ");
  // Dinheiro, telefone, CEP, data/hora, medidas e porcentagens: não é número de casa.
  if (/r\$|\breais\b|\bcep\b|\d[\d.\s-]{6,}\d|\d+\s*[:/h]\s*\d|\d+\s*(%|mm|m\b|metros?|kg)|\d+\s*x\b/.test(t)) return null;
  const nums = [...t.matchAll(/(?:^|[^a-z0-9])(\d{1,5})\s?([a-z])?(?![a-z0-9])/g)];
  if (nums.length !== 1) return null;
  const [, digits, letter] = nums[0];
  // Quantidade ("2 números", "3 dígitos", "1 unidade") ou prazo ("2 dias"): não é a casa.
  const after = t.slice((nums[0].index ?? 0) + nums[0][0].length).trim();
  if (/^(numeros?|digitos?|unidades?|pecas?|letras?|casas?|dias?|semanas?|anos?|horas?|minutos?|vezes|parcelas?)\b/.test(after)) return null;
  const numero = (digits + (letter && !/^[eaoh]$/.test(letter) ? letter : "")).toUpperCase();
  return { numero, size: sizes[0] ?? 15 };
}

/**
 * Número da casa com o tamanho dito pelo cliente ("7630 20cm", "casa 245 de 30 cm", "866 15cm"):
 * orçamento completo já com o link para fechar.
 */
export function parseSizedHouse(text: string | null | undefined): { numero: string; size: 15 | 20 | 30 } | null {
  const raw = (text ?? "").trim();
  if (!raw || raw.length > 40) return null;
  const lower = strip(raw);
  const sizes = [...lower.matchAll(/\b(15|20|30)\s*(cm|centimetros?)\b/g)].map((m) => Number(m[1]));
  if (sizes.length !== 1) return null;
  const rest = lower.replace(/\b(15|20|30)\s*(cm|centimetros?)\b/, " ").replace(/\b(de|no|na|tamanho|com)\b/g, " ");
  const house = parseHouseNumber(rest);
  return house ? { numero: house.numero, size: sizes[0] as 15 | 20 | 30 } : null;
}

/** Endereço da página do orçamento, onde o cliente escolhe entrega ou retirada e paga (Pix ou cartão). */
export function quotePageUrl(quoteId: string, token: string): string {
  return `https://melhoraco.vercel.app/sistema/p/q_${quoteId}_${token}`;
}

/** Troca o "Prefere Pix ou cartão?" do fim do orçamento pelo link da página do orçamento. */
export function withCheckoutLink(body: string, link: string): string {
  const line = `👉 Feche agora pelo link (Pix ou cartão, entrega ou retirada):\n${link}`;
  const ask = /\n*Prefere Pix ou cart[aã]o\?\s*$/i;
  return ask.test(body) ? body.replace(ask, `\n\n${line}`) : `${body}\n\n${line}`;
}

/** Orçamento de 20/30 cm: {numero}, {digitos}, {tamanho}, {total}, {parcela} e {total_instalacao}. */
export function renderSizeQuote(template: string, numero: string, size: number, unit: number): string {
  const digitos = numero.length;
  const total = digitos * unit;
  const vars: Record<string, string> = {
    numero, digitos: String(digitos), tamanho: `${size}cm`, total: brlShort(total), parcela: brlShort(total / 3),
    total_instalacao: brlShort(total + INSTALL_FEE),
  };
  return fillLines(template, vars, ["numero", "digitos", "tamanho", "total", "parcela", "total_instalacao"]);
}

/** Orçamento com instalação: {numeros} (só os números), {instalacao}, {total} e {parcela}. */
export function renderInstallQuote(template: string, total: number): string {
  const vars: Record<string, string> = {
    numeros: brlShort(total - INSTALL_FEE), instalacao: brlShort(INSTALL_FEE), total: brlShort(total), parcela: brlShort(total / 3),
  };
  return fillLines(template, vars, ["numeros", "instalacao", "total", "parcela"]);
}

/**
 * Cliente que já recebeu o orçamento pedindo outro tamanho ("20cm", "quero de 20", "e de 30 cm?").
 * Só mensagem curta, sem outro número.
 */
export function detectSizeUpgrade(text: string | null | undefined): 20 | 30 | null {
  const t = strip(text ?? "").trim();
  if (!t || t.length > 50) return null;
  if ((t.match(/\d+/g) ?? []).length !== 1) return null;
  const m = t.match(/\b(20|30)\s*(cm|centimetros?)\b/) ?? t.match(/\b(?:de|do|o|em|pra|para|no|com)\s+(20|30)\b/);
  return m ? (Number(m[1]) as 20 | 30) : null;
}

/**
 * Cliente escolhendo a instalação ("com instalação", "quero instalado"). Pergunta ("vocês instalam?")
 * fica com a resposta pronta. Depois da oferta de instalação, um "sim"/"quero" também vale.
 */
export function detectInstallChoice(text: string | null | undefined, offered = false): boolean {
  const t = strip(text ?? "").trim();
  if (!t || t.length > 60) return false;
  if (/\b(nao|sem|depois)\b/.test(t)) return false;
  if (/instal/.test(t)) {
    if (t.includes("?") || /^(quanto|qual|voces|vcs|vc|voce|faz|fazem|tem|como|instalam|e a|e o)\b/.test(t)) return false;
    return true;
  }
  return offered && /^(sim|quero|pode|pode ser|bora|claro|isso|fechado|ok|beleza|quero sim|sim quero|pode sim)\b[!. ]*$/.test(t);
}

/** Oferta de sinal de 50%: {sinal}, {restante} e {link}. */
export function renderDeposit(template: string, total: number, link: string): string {
  const sinal = Math.round(total * 50) / 100;
  return template
    .replace(/\{sinal\}/g, () => brlShort(sinal))
    .replace(/\{restante\}/g, () => brlShort(Math.round((total - sinal) * 100) / 100))
    .replace(/\{link\}/g, () => link);
}

/**
 * Resposta da IA (JSON pedido no prompt): só vale com {"confiante": true, "resposta": "..."} e texto curto.
 * Qualquer coisa fora disso → null (fica com o atendente).
 */
export function parseAiAnswer(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]);
    const text = typeof o.resposta === "string" ? o.resposta.trim() : "";
    if (o.confiante !== true || !text || text.length > 700) return null;
    return text;
  } catch {
    return null;
  }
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

/**
 * Promoção de janeiro do número de 15cm, por unidade conforme a quantidade de dígitos do pedido:
 * 1 → R$ 79, 2 → R$ 69, 3 a 10 → R$ 59, acima de 10 → R$ 49. A e B ou C contam como dígito (mesmo preço).
 * Desligar (PROMO_15CM_TIERS = false) volta ao preço fixo do produto.
 */
export const PROMO_15CM_TIERS = true;
export function promoUnit15cm(digitos: number): number {
  if (digitos <= 1) return 79;
  if (digitos === 2) return 69;
  if (digitos <= 10) return 59;
  return 49;
}

/** Resposta para letras em Arial negrito de 15cm: preço por unidade e pedido das letras e do desenho. */
export const LETTER_QUOTE_TEXT =
  "Para letras em Arial negrito de 15cm, o valor é *R$ 90 por unidade*. " +
  "Me envie as letras que você precisa, que eu faço o desenho de como vai ficar e monto o orçamento. 😊";

/** Pergunta sobre letras de 15cm (Arial negrito): não é pedido de número de casa. Letra-caixa (letreiro) fica de fora. */
export function isLetterRequest(text: string | null | undefined): boolean {
  const s = strip(text ?? "");
  if (/letra[s]?[- ]?caixa|letreiro/.test(s)) return false;
  return /\bletras?\b/.test(s) && /\b15\s*cm\b|\barial\b|\bnegrito\b/.test(s);
}

export function fillQuoteTemplate(template: string, numero: string, digitos: number, unit: number, fullUnit: number): string {
  const q = priceQuote(digitos, unit, fullUnit);
  const vars: Record<string, string> = {
    numero, digitos: String(digitos), de: brlShort(q.de), total: brlShort(q.total), economia: brlShort(q.economia), parcela: brlShort(q.parcela),
  };
  // Substituição por função: "R$" no valor não pode virar padrão de replace ($1, $&...).
  return template.replace(/\{(numero|digitos|de|total|economia|parcela)\}/g, (_m, k: string) => vars[k]);
}

/**
 * Recuperação/cobrança: troca {nome}, {total}, {total_frase} (": *R$177*" ou nada), {link} (link de
 * pagamento; sem link a mensagem não sai) e {link_frase} (linha com o link, ou nada).
 */
export function renderOutreach(template: string, name: string, total: number | null, link: string | null = null): string | null {
  if (/\{total\}/.test(template) && !total) return null; // cobrança sem valor: não manda
  if (/\{link\}/.test(template) && !link) return null; // cobrança sem link: não manda
  return fillTemplate(template, firstName(name))
    .replace(/\{total_frase\}/g, () => (total ? `: *${brlShort(total)}*` : ""))
    .replace(/\{total\}/g, () => (total ? brlShort(total) : ""))
    .replace(/\{link_frase\}/g, () => (link ? `\nSe preferir, já garante por aqui (Pix ou cartão): ${link}` : ""))
    .replace(/\{link\}/g, () => link ?? "");
}

/** Pós-venda: {nome}, {cupom} (código de indicação) e {avaliacao_frase} (pedido de avaliação no Google, se houver link). */
export function renderPostsale(template: string, name: string, coupon: string | null, reviewUrl: string | null): string | null {
  if (/\{cupom\}/.test(template) && !coupon) return null;
  const review = (reviewUrl ?? "").trim();
  return fillTemplate(template, firstName(name))
    .replace(/\{avaliacao_frase\}/g, () => (review ? `\n\nE se puder deixar uma avaliação no Google, ajuda demais a gente ⭐ ${review}` : ""))
    .replace(/\{cupom\}/g, () => coupon ?? "");
}

/** Pós-venda em 3 mensagens: 1 dia (avaliação), 3 dias (indicação) e 15 dias (foto) depois de entrar em "Pós venda". */
export const POSTSALE_DELAYS_DAYS = [1, 3, 15] as const;

/** Próxima mensagem do pós-venda (1, 2 ou 3) que já venceu, ou null. Uma por vez, na ordem. */
export function postsaleDueStep(sentStep: number, posVendaAt: string | Date, now: Date = new Date()): 1 | 2 | 3 | null {
  const next = sentStep + 1;
  if (next < 1 || next > 3) return null;
  const since = now.getTime() - new Date(posVendaAt).getTime();
  return since >= POSTSALE_DELAYS_DAYS[next - 1] * 86_400_000 ? (next as 1 | 2 | 3) : null;
}

/** Texto da mensagem do pós-venda. Sem o que ela precisa (link de avaliação, código), não manda. */
export function renderPostsaleStep(
  step: 1 | 2 | 3,
  s: Pick<AutomationSettings, "postsale_review_text" | "postsale_referral_text" | "postsale_photo_text">,
  name: string, reviewUrl: string | null, referralLink: string | null,
): string | null {
  const template = step === 1 ? s.postsale_review_text : step === 2 ? s.postsale_referral_text : s.postsale_photo_text;
  if (!template?.trim()) return null;
  if (/\{avaliacao\}/.test(template) && !reviewUrl?.trim()) return null;
  if (/\{link_indicacao\}/.test(template) && !referralLink) return null;
  return fillTemplate(template, firstName(name))
    .replace(/\{avaliacao\}/g, () => (reviewUrl ?? "").trim())
    .replace(/\{link_indicacao\}/g, () => referralLink ?? "");
}

/** Possíveis códigos de indicação na mensagem ("MARIA42", "código joao37"): letras seguidas de 2 dígitos. */
export function referralCandidates(text: string | null | undefined): string[] {
  const t = strip(text ?? "");
  if (!t || t.length > 120) return [];
  return [...new Set([...t.matchAll(/(?:^|[^a-z0-9])([a-z]{2,10}\d{2})(?![a-z0-9])/g)].map((m) => m[1].toUpperCase()))];
}

/** Linha do desconto de indicação no fim do orçamento (o total com desconto vira o "por" usado no fechamento). */
export function referralLine(code: string, discountedTotal: number): string {
  return `🎁 Com o código *${code}* (10% off) fica por *${brlShort(discountedTotal)}*`;
}

/** Pedido feito no site: {nome}, {numero}, {total} e {link}. Sem link ou sem total, não manda. */
export function renderSiteFollowup(template: string, name: string, numero: string | null, total: number | null, link: string | null): string | null {
  if (!total || (/\{link\}/.test(template) && !link)) return null;
  return fillTemplate(template, firstName(name))
    .replace(/\{numero\}/g, () => numero || "o que você escolheu")
    .replace(/\{total\}/g, () => brlShort(total))
    .replace(/\{link\}/g, () => link ?? "");
}

/** Número pedido no site, das observações do orçamento ("Número(s) desejado(s): 60"). */
export function desiredNumberFromNotes(notes: string | null | undefined): string | null {
  const m = (notes ?? "").match(/N[uú]mero\(s\) desejado\(s\):\s*([^\n]+)/i);
  return m ? m[1].trim().slice(0, 30) : null;
}

/** Fechamento com a oferta de instalação no fim (texto vazio = sem oferta). */
export function withUpsell(closing: string, upsell: string | null | undefined): string {
  const extra = (upsell ?? "").trim();
  return extra ? `${closing}\n\n${extra}` : closing;
}

/** Fortaleza: segunda a sábado, 9h às 19h (janela mais curta para recuperação). */
export function withinOutreachHours(now = new Date()): boolean {
  const local = new Date(now.getTime() - 3 * 3_600_000);
  return local.getUTCDay() !== 0 && local.getUTCHours() >= 9 && local.getUTCHours() < 19;
}

// ---------- Robô v2: dúvidas do roteiro, fechamento e mais de uma casa ----------

export interface FaqEntry {
  key: string;
  label: string;
  keywords: string;
  answer: string;
  answer_without_quote?: string;
  enabled?: boolean;
}

/** Palavra-chave como início de palavra; curtas (≤4 letras) só como palavra inteira ("caro" ≠ "carolina"). */
function hasKeyword(text: string, keyword: string): boolean {
  const k = strip(keyword.trim());
  if (!k) return false;
  const esc = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const end = k.length <= 4 ? "(?![a-z0-9])" : "";
  return new RegExp(`(^|[^a-z0-9])${esc}${end}`).test(text);
}

/** Dúvida do roteiro na mensagem. Nenhuma ou mais de uma (várias perguntas juntas) → atendente. */
export function matchFaq(text: string | null | undefined, faq: FaqEntry[]): FaqEntry | null {
  const t = strip(text ?? "");
  if (!t || t.length > 200) return null;
  const hits = faq.filter((f) => f.enabled !== false && f.keywords.split(",").some((k) => hasKeyword(t, k)));
  return hits.length === 1 ? hits[0] : null;
}

/** Cliente escolheu a forma de pagamento depois do orçamento ("pix", "no cartão", "pode ser crédito"). */
export function detectPayChoice(text: string | null | undefined): "pix" | "cartao" | null {
  const t = strip(text ?? "").trim();
  if (!t || t.length > 40) return null;
  const pix = /(^|[^a-z])pix([^a-z]|$)/.test(t);
  const card = /(cartao|credito|debito|parcelad|parcela)/.test(t);
  if (pix === card) return null; // os dois ou nenhum: atendente
  return pix ? "pix" : "cartao";
}

/** Resposta da dúvida com os valores do orçamento (instalação); sem orçamento usa a versão curta. */
export function fillFaqAnswer(entry: FaqEntry, total: number | null): string | null {
  const needsTotal = /\{(total|total_instalacao|parcela_instalacao)\}/.test(entry.answer);
  if (needsTotal && !total) return entry.answer_without_quote || null;
  const vars: Record<string, string> = total
    ? { total: brlShort(total), total_instalacao: brlShort(total + 100), parcela_instalacao: brlShort((total + 100) / 3) }
    : {};
  return entry.answer.replace(/\{(total|total_instalacao|parcela_instalacao)\}/g, (_m, k: string) => vars[k] ?? "");
}

/**
 * Mensagem de orçamento com uma ou mais casas: repete a linha do {numero} para cada casa.
 * {total_20} (com o preço do 20cm) e {total_instalacao} mostram as duas opções que aumentam o pedido;
 * sem o preço do 20cm, a linha dele some.
 */
export function renderHousesQuote(template: string, houses: string[], unit: number, fullUnit: number, unit20?: number | null): string {
  const digitos = houses.reduce((n, h) => n + h.length, 0);
  const q = priceQuote(digitos, unit, fullUnit);
  const lines = template.split("\n").flatMap((line) =>
    line.includes("{numero}")
      ? houses.map((h) => line.replace(/\{numero\}/g, () => h).replace(/\{digitos\}/g, () => String(h.length)))
      : [line],
  );
  const vars: Record<string, string | undefined> = {
    digitos: String(digitos), de: brlShort(q.de), total: brlShort(q.total), economia: brlShort(q.economia), parcela: brlShort(q.parcela),
    total_20: unit20 ? brlShort(digitos * unit20) : undefined, total_instalacao: brlShort(q.total + INSTALL_FEE),
  };
  return fillLines(lines.join("\n"), vars, ["digitos", "de", "total", "economia", "parcela", "total_20", "total_instalacao"]);
}

/**
 * Itens do orçamento: cada casa é UM item com o número inteiro, "Números de inox 15 cm (1100)" × 4 dígitos
 * (preço por dígito). Assim o orçamento, o PDF e a página do cliente mostram um produto por número.
 */
export function digitItems(houses: string[], productName: string): Array<{ name: string; quantity: number }> {
  return houses.map((h) => ({ name: `${productName} (${h})`, quantity: h.length }));
}

/** "R$1.080" → 1080; "R$78,67" → 78.67. */
export function brlToNumber(value: string | null | undefined): number | null {
  const m = (value ?? "").match(/([\d.]+(?:,\d{1,2})?)/);
  if (!m) return null;
  const n = Number(m[1].replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export const PIX_KEY = "85992753337";

/** Fechamento por Pix (seção 3 do roteiro /interno). */
export function pixClosingMessage(total: number): string {
  return `Fechado! 🙌\nTotal: *${brlShort(total)}*\nChave Pix (celular): ${PIX_KEY}\n\nMe manda:\n1️⃣ O comprovante\n2️⃣ Endereço completo com ponto de referência\n\nAssim que cair, já separo o seu 🚚`;
}

/** Fechamento por Pix pelo link de pagamento: Pix sem taxa na InfinitePay e confirmação automática. */
export function pixLinkClosingMessage(total: number, link: string): string {
  return `Fechado! 🙌\nTotal: *${brlShort(total)}* no Pix.\nPague por aqui, o Pix sai na hora e a confirmação chega automática: ${link}\n\nEnquanto isso, me passa o endereço completo com ponto de referência?`;
}

/** Restante depois de um pagamento parcial: agradece o que entrou e manda o link só do que falta. */
export function balanceLinkMessage(received: number, remaining: number, link: string): string {
  const parcela = remaining / 3;
  return `Recebemos ${brlShort(received)}, obrigado! 🙌\nFalta *${brlShort(remaining)}*: no cartão em até 3x de ${brlShort(parcela)} sem juros, ou no Pix.\nLink de pagamento: ${link}`;
}

/** Fechamento por cartão com o link de pagamento (seção 3 do roteiro /interno). */
export function cardClosingMessage(total: number, link: string): string {
  return `Fechado! 🙌\nTotal: *${brlShort(total)}*, em até 3x de ${brlShort(total / 3)} sem juros.\nLink de pagamento: ${link}\n\nEnquanto isso, me passa o endereço completo com ponto de referência?`;
}

// ---------------------------------------------------------------------------------------------
// Retomada: cliente que escreveu e ficou sem resposta (WhatsApp desconectado, mensagem chegou
// atrasada, conversa que o atendente começou e não respondeu). O cron decide quem retomar.

/** Espera mínima antes de o robô retomar (dá tempo de o atendente responder). */
export const CATCHUP_MIN_WAIT_MIN = 15;
/** Contato novo só é retomado até 3 dias depois; quem tem lead ou orçamento aberto, até 7 dias. */
export const CATCHUP_MAX_AGE_NEW_H = 72;
export const CATCHUP_MAX_AGE_H = 7 * 24;

/**
 * lead: já é lead do robô (continua o roteiro) · novo: primeira conversa (abertura e orçamento) ·
 * orcamento: conversa do atendente com orçamento pendente (o robô assume) · pedido: pedido aprovado
 * em andamento (o robô só avisa que viu e chama a equipe).
 */
export type CatchupKind = "lead" | "novo" | "orcamento" | "pedido";

export interface CatchupFacts {
  lastIn: string;               // última mensagem do cliente
  lastOut: string | null;       // última mensagem da loja (robô ou atendente)
  handledIn: string | null;     // última mensagem do cliente já retomada
  isLead: boolean;
  leadStopReason: string | null; // null = lead ativo
  hadBefore: boolean;           // já conversava com a loja antes destas mensagens
  knownClient: boolean;
  openQuote: "pendente" | "aprovado" | null;
  lastText?: string | null;     // texto da última mensagem do cliente
  lastType?: string | null;     // tipo (text, audio, sticker...)
}

const CLOSER_RE = new RegExp(
  "\\b(ok|okay|blz|beleza|certo|valeu|vlw|obrigad[oa]?|obg|obgd[oa]?|grat[oa]|agradec\\w*|nao|vou ver|vou pensar|vou pesquisar|" +
  "vou analisar|vou olhar|depois|retorno|em breve|mais tarde|outro momento|proximo ano|ja comprei|salvei|boa noite|tchau|" +
  "ate mais|show|perfeito|entendi|combinado)\\b",
);

/**
 * Mensagem que encerra a conversa ("ok", "obrigada", "vou pensar", "não", figurinha, só emoji): não pede
 * resposta. O robô não retoma (o aviso de cliente esperando continua avisando a equipe).
 */
export function isConversationCloser(text: string | null | undefined, type?: string | null): boolean {
  if (type === "sticker" || type === "reaction") return true;
  const t = strip(text ?? "").replace(/\[(figurinha|imagem|video|audio)\]/g, " ").replace(/[^\p{L}\p{N}?\s]/gu, " ").replace(/\s+/g, " ").trim();
  if (!t) return type === "text" || type === "sticker";
  if (t.length > 80 || /\d/.test(t)) return false;
  // Pergunta pede resposta, a não ser que venha com despedida ("vou ver? obrigado, boa noite").
  if (t.includes("?") && !/\b(obrigad[oa]?|obg|obgd[oa]?|boa noite|tchau|ate mais)\b/.test(t)) return false;
  return CLOSER_RE.test(t);
}

/** "Vi sua mensagem, já te respondo" só faz sentido até 24h depois; mais velho, só avisa a equipe. */
export const CATCHUP_HOLD_MAX_AGE_H = 24;
export function shouldSendHold(lastIn: string, now = new Date()): boolean {
  return now.getTime() - t(lastIn) <= CATCHUP_HOLD_MAX_AGE_H * 3_600_000;
}

/** Quem o robô deve retomar e como; null = não mexe (respondido, cedo demais, velho demais ou pessoal). */
export function catchupKind(f: CatchupFacts, now = new Date()): CatchupKind | null {
  const lastIn = t(f.lastIn);
  if (f.lastOut && t(f.lastOut) >= lastIn) return null; // a loja já respondeu
  if (f.handledIn && t(f.handledIn) >= lastIn) return null; // já retomado
  const ageMin = (now.getTime() - lastIn) / 60_000;
  if (ageMin < CATCHUP_MIN_WAIT_MIN || ageMin > CATCHUP_MAX_AGE_H * 60) return null;
  if (f.leadStopReason === "cliente pediu para parar") return null;
  if (f.lastType !== undefined && isConversationCloser(f.lastText, f.lastType)) return null;
  if (f.isLead && !f.leadStopReason) return "lead";
  if (f.openQuote === "aprovado") return "pedido";
  if (f.openQuote === "pendente") return "orcamento";
  if (!f.isLead && !f.hadBefore && !f.knownClient && ageMin <= CATCHUP_MAX_AGE_NEW_H * 60) return "novo";
  return null;
}

/** Ordem de atendimento: quem já está em negociação primeiro; dentro do grupo, quem espera há mais tempo. */
export function catchupPriority(kind: CatchupKind): number {
  return kind === "lead" || kind === "orcamento" ? 0 : kind === "pedido" ? 1 : 2;
}

export const DEFAULT_CATCHUP_HOLD_TEXT = "Oi{nome}! Desculpa a demora 🙏 Vi sua mensagem e já te respondo por aqui.";
