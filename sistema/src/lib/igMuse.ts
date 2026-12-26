// Atribuição orgânica do Instagram operado pelo Muse (@melhoraco.br).
// Toda peça publicada carrega um código IG-MUSE-* que sobrevive até a primeira
// mensagem do WhatsApp; no banco, find_attribution reconhece o mesmo padrão e
// grava attr_* no quote aprovado/pago (migration 20261225120000_atribuicao_ig_muse).
// Manter esta regex em sincronia com a da migration.
export const IG_MUSE_CHANNEL = "Instagram orgânico (Muse)";
export const IG_MUSE_CAMPAIGN = "muse_instagram";
export const IG_MUSE_CODE_RE = /IG-MUSE(?:-(?:POST|STORY|DIRECT|BIO|REEL))?(?:-\d{8})?/i;

/** Extrai o código IG-MUSE-* de um texto (ex.: primeira mensagem do WhatsApp), normalizado em maiúsculas. */
export function parseIgMuseCode(text: string | null | undefined): string | null {
  if (!text) return null;
  const match = text.match(IG_MUSE_CODE_RE);
  return match ? match[0].toUpperCase() : null;
}

/**
 * Código a incluir na mensagem pré-preenchida do WhatsApp quando a visita veio
 * de uma peça do Muse (utm_campaign=muse_instagram). Deriva do utm_content:
 * bio -> IG-MUSE-BIO, story_20261226 -> IG-MUSE-STORY-20261226,
 * post_20261226 -> IG-MUSE-POST-20261226. Sem utm_content reconhecível, IG-MUSE.
 * Fora da campanha do Muse, retorna null (nenhum código é inventado).
 */
export function igMuseCodeFromUtm(utmCampaign: string | null | undefined, utmContent: string | null | undefined): string | null {
  if ((utmCampaign || "").toLowerCase() !== IG_MUSE_CAMPAIGN) return null;
  const content = (utmContent || "").toLowerCase();
  const dated = content.match(/^(post|story|direct|reel)[_-](\d{8})$/);
  if (dated) return `IG-MUSE-${dated[1].toUpperCase()}-${dated[2]}`;
  if (content === "bio") return "IG-MUSE-BIO";
  return "IG-MUSE";
}

export type IgMuseAttribution = {
  attr_channel: string;
  attr_campaign: string;
  attr_click_ref: string;
  attr_method: "codigo_mensagem";
};

/** Campos attr_* correspondentes a um código recebido; null se não houver código válido. */
export function igMuseAttribution(code: string | null | undefined): IgMuseAttribution | null {
  const parsed = parseIgMuseCode(code);
  if (!parsed) return null;
  return {
    attr_channel: IG_MUSE_CHANNEL,
    attr_campaign: IG_MUSE_CAMPAIGN,
    attr_click_ref: parsed,
    attr_method: "codigo_mensagem",
  };
}

/**
 * Primeiro toque vence: se já existe atribuição com evidência (attr_method
 * preenchido e diferente de sem_evidencia/origem_registrada), ela não é
 * sobrescrita por um código IG-MUSE posterior.
 */
export function shouldApplyIgMuse(currentAttrMethod: string | null | undefined): boolean {
  return !currentAttrMethod || currentAttrMethod === "sem_evidencia" || currentAttrMethod === "origem_registrada";
}
