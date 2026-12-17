// Frete pelos Correios (PAC e Sedex) via Melhor Envio, para clientes fora de Fortaleza e região metropolitana.
// As regras puras ficam no topo (testadas em src/lib/frete.test.ts); as chamadas de rede no fim.

/** Municípios da Região Metropolitana de Fortaleza: entrega própria, sem Correios. */
const RMF = [
  "fortaleza", "caucaia", "maracanau", "maranguape", "pacatuba", "itaitinga", "guaiuba", "eusebio", "aquiraz",
  "horizonte", "pacajus", "chorozinho", "cascavel", "pindoretama", "sao goncalo do amarante", "sao luis do curu",
  "paraipaba", "paracuru", "trairi",
];

const strip = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

export function isLocalCity(city: string | null | undefined, uf: string | null | undefined): boolean {
  return strip(uf ?? "") === "ce" && RMF.includes(strip(city ?? ""));
}

/** CEP na mensagem ("60100-000", "CEP 60100000", "60.100-000"); null se não houver exatamente um. */
export function parseCep(text: string | null | undefined): string | null {
  const t = (text ?? "").trim();
  if (!t || t.length > 160) return null;
  const found = [...t.matchAll(/(?:^|[^\d])(\d{2})\.?(\d{3})-?(\d{3})(?!\d)/g)].map((m) => m[1] + m[2] + m[3]);
  const unique = [...new Set(found)];
  return unique.length === 1 ? unique[0] : null;
}

/**
 * Número da casa e CEP na mesma mensagem ("245, 60123-456", "casa 12 cep 60.123-456"): separa o CEP e
 * devolve o resto (sem o CEP e sem a palavra "CEP") para achar o número da casa.
 */
export function splitCep(text: string | null | undefined): { cep: string; rest: string } | null {
  const t = (text ?? "").trim();
  const cep = parseCep(t);
  if (!cep) return null;
  const rest = t
    .replace(/(?:^|[^\d])(\d{2})\.?(\d{3})-?(\d{3})(?!\d)/g, (m) => (/^\d/.test(m) ? " " : `${m[0]} `))
    .replace(/\bcep\b\s*:?/gi, " ")
    .replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, "")
    .replace(/\s{2,}/g, " ");
  return { cep, rest };
}

/** Cliente escolheu o serviço do frete ("sedex", "pode ser pac", "o PAC"). */
export function detectShippingChoice(text: string | null | undefined): "pac" | "sedex" | null {
  const t = strip(text ?? "");
  if (!t || t.length > 40) return null;
  const pac = /(^|[^a-z])pac([^a-z]|$)/.test(t);
  const sedex = /sedex/.test(t);
  if (pac === sedex) return null;
  return pac ? "pac" : "sedex";
}

export interface Box {
  height: number;
  width: number;
  length: number;
  /** Peso da caixa vazia + proteção, em kg. */
  base_kg: number;
  /** Peso de cada algarismo, em kg. */
  per_digit_kg: number;
}

export interface ShippingSettings {
  enabled: boolean;
  origin_cep: string | null;
  boxes: Record<string, Box>;
  extra_fee: number;
  quote_text: string;
  choice_text: string;
}

/** Caixa para o tamanho pedido (cai para a de 15 cm se não houver a do tamanho). */
export function packageFor(s: Pick<ShippingSettings, "boxes">, digits: number, size: number) {
  const box = s.boxes?.[String(size)] ?? s.boxes?.["15"];
  if (!box || !box.height || !box.width || !box.length) return null;
  const weight = Math.round(((box.base_kg || 0) + (box.per_digit_kg || 0) * Math.max(1, digits)) * 1000) / 1000;
  return { height: box.height, width: box.width, length: box.length, weight: Math.max(0.1, weight) };
}

export interface ShippingOption {
  service: "pac" | "sedex";
  label: string;
  price: number;
  days: number | null;
}

const brl = (v: number) => {
  const cents = Math.round(v * 100);
  const whole = cents % 100 === 0;
  return `R$${(cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
};

/** Mensagem com as opções: {cidade}, {uf}, {opcoes} (uma linha por serviço). */
export function renderShippingQuote(template: string, city: string, uf: string, options: ShippingOption[]): string {
  const lines = options
    .map((o) => `▫️ ${o.label}: *${brl(o.price)}*${o.days ? ` (${o.days} ${o.days === 1 ? "dia útil" : "dias úteis"})` : ""}`)
    .join("\n");
  return template
    .replace(/\{cidade\}/g, () => city)
    .replace(/\{uf\}/g, () => uf)
    .replace(/\{opcoes\}/g, () => lines);
}

/** Orçamento com o frete escolhido: {servico}, {frete}, {prazo} e {total}. Mantém "Seu orçamento Melhoraço" e "por *{total}*". */
export function renderShippingChoice(template: string, option: ShippingOption, total: number): string {
  return template
    .replace(/\{servico\}/g, () => option.label)
    .replace(/\{frete\}/g, () => brl(option.price))
    .replace(/\{prazo\}/g, () => (option.days ? `${option.days} ${option.days === 1 ? "dia útil" : "dias úteis"}` : "a confirmar"))
    .replace(/\{total\}/g, () => brl(total));
}

/** Tamanho dos algarismos pelo nome dos itens do orçamento ("Números de inox 20 cm (7)"). */
export function sizeFromItems(names: Array<string | null>): number {
  for (const n of names) {
    const m = strip(n ?? "").match(/(\d{2})\s*cm\b/);
    if (m) return Number(m[1]);
  }
  return 15;
}

/** Lê a resposta do Melhor Envio: só PAC (id 1) e Sedex (id 2) sem erro, com o acréscimo da loja. */
export function parseMelhorEnvio(body: unknown, extraFee: number): ShippingOption[] {
  if (!Array.isArray(body)) return [];
  const out: ShippingOption[] = [];
  for (const r of body as Array<Record<string, unknown>>) {
    if (r.error) continue;
    const id = Number(r.id);
    const service = id === 1 ? "pac" : id === 2 ? "sedex" : null;
    if (!service) continue;
    const price = Number(r.custom_price ?? r.price);
    if (!Number.isFinite(price) || price <= 0) continue;
    const days = Number(r.custom_delivery_time ?? r.delivery_time);
    out.push({
      service,
      label: service === "pac" ? "PAC" : "Sedex",
      price: Math.round((price + (extraFee || 0)) * 100) / 100,
      days: Number.isFinite(days) && days > 0 ? days : null,
    });
  }
  return out.sort((a, b) => a.price - b.price);
}

// ---------- Endereço pelo CEP (depois do fechamento) ----------

export interface CepAddress {
  city: string;
  uf: string;
  street?: string;
  district?: string;
}

/** "Rua X, Bairro Y – Fortaleza/CE – CEP 60330-878" (cidades de CEP único ficam sem rua e bairro). */
export function formatAddress(a: CepAddress, cep: string): string {
  const parts = [a.street, a.district].filter((p) => p && p.trim());
  const cepFmt = cep.length === 8 ? `${cep.slice(0, 5)}-${cep.slice(5)}` : cep;
  return `${parts.length ? `${parts.join(", ")} – ` : ""}${a.city}/${a.uf} – CEP ${cepFmt}`;
}

/**
 * Número da casa e referência na resposta ("nº 120, perto da padaria", "casa 45 B", "120").
 * null quando não há número (ex.: "ok", "obrigado") ou parece outra coisa (CEP, telefone).
 */
export function addressDetails(text: string | null | undefined): { number: string; reference: string } | null {
  const raw = (text ?? "").trim();
  if (!raw || raw.length > 200) return null;
  if (/\d{5}-?\d{3}|\d{8,}/.test(raw.replace(/[\s.()]/g, ""))) return null; // CEP ou telefone
  const m = raw.match(/(?:n[º°o.]?\s*|n[uú]mero\s*|casa\s*)?(\d{1,5})\s?([a-z])?(?![\w])/i);
  if (!m) return null;
  const number = (m[1] + (m[2] && !/^[eaoh]$/i.test(m[2]) ? m[2].toUpperCase() : "")).trim();
  const reference = raw.replace(m[0], " ").replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, "").replace(/\s{2,}/g, " ");
  return { number, reference };
}

// ---------- Rede ----------

export async function lookupCep(cep: string): Promise<CepAddress | null> {
  try {
    const res = await fetch(`https://viacep.com.br/ws/${cep}/json/`);
    const out = await res.json().catch(() => ({}));
    if (!res.ok || out?.erro || !out?.localidade) return null;
    return {
      city: String(out.localidade),
      uf: String(out.uf),
      street: String(out.logradouro ?? "").trim(),
      district: String(out.bairro ?? "").trim(),
    };
  } catch {
    return null;
  }
}

export async function quoteMelhorEnvio(
  token: string,
  from: string,
  to: string,
  pkg: { height: number; width: number; length: number; weight: number },
  extraFee: number,
): Promise<{ ok: true; options: ShippingOption[] } | { ok: false; error: string }> {
  const res = await fetch("https://melhorenvio.com.br/api/v2/me/shipment/calculate", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "Melhoraco (melhoracooficial@gmail.com)",
    },
    body: JSON.stringify({ from: { postal_code: from }, to: { postal_code: to }, package: pkg, services: "1,2" }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) return { ok: false, error: `Melhor Envio ${res.status}: ${JSON.stringify(body)?.slice(0, 200)}` };
  const options = parseMelhorEnvio(body, extraFee);
  return options.length ? { ok: true, options } : { ok: false, error: "sem PAC/Sedex para esse CEP" };
}
