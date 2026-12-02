// Prévia da fachada: número da casa em inox espelhado sobre uma parede (SVG puro, sem rede).
// A parede (com rodapé) vem pronta em img/previa/parede-<cor>.jpg; aqui só desenhamos os números e a régua.
import { DIGITS, TEXT } from "./fachadaGlyphs.ts";

export const WALL_COLORS = ["bege", "branco", "cinza", "grafite"] as const;
export type WallColor = (typeof WALL_COLORS)[number];
export type PreviewSize = 15 | 20 | 30;

const SITE = "https://melhoraco.vercel.app";
const DARK_WALLS: WallColor[] = ["grafite"];

export function wallUrl(cor: WallColor): string {
  return `${SITE}/img/previa/parede-${cor}.jpg`;
}

/** Lê "866-15-bege.jpg" (ou só "866") e valida; null se não for um número de casa. */
export function parsePreviewName(name: string): { numero: string; size: PreviewSize; cor: WallColor } | null {
  const m = /^(\d{1,5})(?:-(15|20|30))?(?:-([a-z]+))?(?:\.jpe?g)?$/i.exec(name.trim());
  if (!m) return null;
  const cor = (m[3]?.toLowerCase() ?? "bege") as WallColor;
  if (!WALL_COLORS.includes(cor)) return null;
  return { numero: m[1], size: Number(m[2] ?? 15) as PreviewSize, cor };
}

/** Endereço público da imagem (termina em .jpg para o WhatsApp tratar como foto). */
export function previewUrl(supabaseUrl: string, numero: string, size: number = 15, cor: WallColor = "bege"): string {
  const s = [15, 20, 30].includes(size) ? size : 15;
  return `${supabaseUrl.replace(/\/+$/, "")}/functions/v1/melhoraco-fachada-preview/${numero}-${s}-${cor}.jpg`;
}

/** Legenda da foto: {numero} e {tamanho}. */
export function renderPreviewCaption(template: string, numero: string, size: number = 15): string {
  return template.split("{numero}").join(numero).split("{tamanho}").join(String(size)).trim();
}

const f1 = (n: number) => n.toFixed(1);

/** Texto pequeno ("15 cm") desenhado com os contornos da fonte. */
function textPath(text: string, x: number, y: number, px: number): string {
  const k = px / 1000;
  let cx = x;
  const parts: string[] = [];
  for (const ch of text) {
    const g = TEXT[ch];
    if (!g) continue;
    if (g.d) parts.push(`<path transform="translate(${f1(cx)} ${f1(y)}) scale(${k.toFixed(4)})" d="${g.d}"/>`);
    cx += g.a * k;
  }
  return parts.join("");
}

export function fachadaSvg(numero: string, size: PreviewSize, cor: WallColor, wallHref: string): string {
  const W = 1080;
  const digits = [...numero].filter((c) => DIGITS[c]);
  if (!digits.length) throw new Error("número inválido");
  const gap = 0.16;
  const ruler = (hh: number) => hh * 0.22 + 110; // espaço da régua à direita
  const widthAt = (hh: number) =>
    digits.reduce((s, c) => s + (DIGITS[c].w * hh) / 1000, 0) + gap * hh * (digits.length - 1);
  // 15 cm ocupa ~30% da altura; 20 e 30 cm crescem, até caber na largura.
  let h = ({ 15: 300, 20: 360, 30: 430 } as const)[size];
  while (h > 80 && widthAt(h) + ruler(h) > W * 0.88) h -= 10;
  const total = widthAt(h);
  const k = h / 1000;
  const x0 = (W - total - h * 0.22 - 90) / 2;
  const y0 = 470 - h / 2;

  let x = x0;
  const glyphs = digits
    .map((c) => {
      const p = `<path transform="translate(${f1(x)} ${f1(y0)}) scale(${k.toFixed(4)})" d="${DIGITS[c].d}"/>`;
      x += DIGITS[c].w * k + gap * h;
      return p;
    })
    .join("");
  const depth = Math.max(5, Math.round(h * 0.028));
  const sides = Array.from({ length: depth }, (_, i) => `<use href="#num" transform="translate(${depth - i} ${depth - i})"/>`).join("");
  const rx = x0 + total + h * 0.22;
  const ink = DARK_WALLS.includes(cor) ? "#e8edf2" : "#1b2a3a";

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${W}" viewBox="0 0 ${W} ${W}">
<defs>
<linearGradient id="mirror" gradientUnits="userSpaceOnUse" x1="0" y1="${f1(y0)}" x2="0" y2="${f1(y0 + h)}">
<stop offset="0" stop-color="#eef3f8"/><stop offset="0.42" stop-color="#cfdae4"/><stop offset="0.5" stop-color="#9aa595"/>
<stop offset="0.55" stop-color="#66745f"/><stop offset="0.6" stop-color="#8e8f86"/><stop offset="0.7" stop-color="#b9b4aa"/>
<stop offset="0.86" stop-color="#9c9b97"/><stop offset="1" stop-color="#6f7377"/>
</linearGradient>
<linearGradient id="shine" gradientUnits="userSpaceOnUse" x1="${f1(x0)}" y1="${f1(y0)}" x2="${f1(x0 + total)}" y2="${f1(y0 + h)}">
<stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="0.32" stop-color="#fff" stop-opacity="0"/>
<stop offset="0.37" stop-color="#fff" stop-opacity="0.28"/><stop offset="0.45" stop-color="#fff" stop-opacity="0"/>
<stop offset="0.7" stop-color="#fff" stop-opacity="0"/><stop offset="0.74" stop-color="#fff" stop-opacity="0.16"/>
<stop offset="0.8" stop-color="#fff" stop-opacity="0"/>
</linearGradient>
<linearGradient id="side" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a7abaf"/><stop offset="1" stop-color="#5e6266"/></linearGradient>
<filter id="blur" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${(h * 0.03).toFixed(1)}"/></filter>
<g id="num">${glyphs}</g>
</defs>
<image href="${wallHref}" xlink:href="${wallHref}" x="0" y="0" width="${W}" height="${W}"/>
<use href="#num" transform="translate(${f1(h * 0.06)} ${f1(h * 0.08)})" fill="#000" opacity="0.38" filter="url(#blur)"/>
<g fill="url(#side)">${sides}</g>
<use href="#num" fill="url(#mirror)"/>
<use href="#num" fill="url(#shine)"/>
<use href="#num" fill="none" stroke="#ffffff" stroke-opacity="0.55" stroke-width="1.6"/>
<path d="M${f1(rx)} ${f1(y0)} v${f1(h)} M${f1(rx - 10)} ${f1(y0)} h20 M${f1(rx - 10)} ${f1(y0 + h)} h20" stroke="${ink}" stroke-opacity="0.6" stroke-width="2" fill="none"/>
<g fill="${ink}" fill-opacity="0.75">${textPath(`${size} cm`, rx + 16, y0 + h / 2 + 10, 28)}</g>
</svg>`;
}
