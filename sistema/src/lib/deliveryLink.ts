// Link do motoboy (/entrega/<token>): tipos e regras puras da página e da mensagem de WhatsApp.

export const DELIVERY_TOKEN_RE = /^[a-z0-9]{12,24}$/;

/** Resposta de melhoraco.public_delivery_link. Link vencido/revogado traz só o status. */
export type DeliveryLink =
  | { status: "expired" }
  | { status: "revoked" }
  | {
      status: "ok";
      client_name: string | null;
      address: string | null;
      /** Só dígitos, como está no cadastro. */
      phone: string | null;
      /** Saldo a receber na entrega (total menos o que já entrou). */
      amount: number;
      paid: boolean;
      paid_via_motoboy: boolean;
      delivery_confirmed_at: string | null;
      expires_at: string;
      /** Checkout pendente da InfinitePay do saldo atual (null: ainda não gerado). */
      checkout_url: string | null;
    };

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Endereço como trecho de caminho do Maps, legível na mensagem do WhatsApp:
 * espaços viram "+", vírgulas ficam e acentos saem SÓ da URL (o endereço
 * exibido mantém a grafia original; o Maps acha "Joao XXIII" igual).
 * Evita o formato ?api=1&query=...%2C...%20... que quebrava a leitura.
 * Caracteres que quebrariam o link (/, #, ?, &) seguem codificados.
 */
export const mapsPathSegment = (address: string) =>
  encodeURIComponent(
    address
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim()
      .replace(/\s+/g, " "),
  )
    .replace(/%20/g, "+")
    .replace(/%2C/g, ",");

export const mapsUrl = (address: string) =>
  `https://www.google.com/maps/search/${mapsPathSegment(address)}`;

/**
 * Telefone nacional (DDD + número), sem 55. Cadastros antigos de celular vêm sem o 9 na frente
 * ("(85) 9188-7833"): ganham o 9, como no checkout da InfinitePay. Fixo (2 a 5 depois do DDD) fica como está.
 */
function nationalPhone(raw: string | null | undefined): string {
  let d = String(raw ?? "").replace(/\D/g, "");
  if (d.startsWith("55") && d.length >= 12) d = d.slice(2);
  if (d.length === 10 && /[6-9]/.test(d[2])) d = `${d.slice(0, 2)}9${d.slice(2)}`;
  return d;
}

/** Telefone com DDI 55 para tel:/wa.me. Número curto demais → null. */
export function phoneWithCountry(raw: string | null | undefined): string | null {
  const d = nationalPhone(raw);
  return d.length === 10 || d.length === 11 ? `55${d}` : null;
}

/** (85) 99999-9999 para mostrar na tela. */
export function formatPhone(raw: string | null | undefined): string | null {
  const d = nationalPhone(raw);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return d || null;
}

/** Mensagem pronta para mandar ao motoboy (o Thiago escolhe o contato; nada é enviado sozinho). */
export function motoboyMessage(p: {
  clientName?: string | null;
  address: string;
  amount: number;
  link: string;
}): string {
  return [
    "🛵 *Entrega Melhoraço*",
    "",
    p.clientName ? `*${p.clientName}*` : null,
    `📍 ${p.address.trim()}`,
    `Maps: ${mapsUrl(p.address)}`,
    p.amount > 0 ? `💰 Receber na entrega: *${brl(p.amount)}*` : "💰 Pedido já pago: não precisa cobrar.",
    "",
    "🔗 Abra na porta do cliente (QR para pagar e confirmar entrega):",
    p.link,
  ]
    .filter((l) => l !== null)
    .join("\n");
}

/** wa.me sem número: o WhatsApp abre pedindo para escolher o contato. */
export const whatsappShareUrl = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`;
