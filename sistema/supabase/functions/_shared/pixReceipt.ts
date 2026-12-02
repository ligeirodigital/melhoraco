// Comprovante de Pix pela foto: a IA lê a imagem e o sistema compara com o pedido.
// Nunca confirma o pagamento sozinho: só prepara para o atendente conferir com um toque.

export const PIX_KEY_DIGITS = "85992753337";

export const RECEIPT_PROMPT = [
  "Você recebe a foto que um cliente mandou no WhatsApp de uma loja.",
  "Diga se é um COMPROVANTE de pagamento Pix (ou transferência) e extraia os dados que estiverem escritos.",
  "Não invente: campo que não aparece na imagem fica null.",
  'Responda APENAS com JSON: {"comprovante": true|false, "valor": número em reais ou null, "data": "DD/MM/AAAA HH:MM" ou null,',
  '"pagador": nome de quem pagou ou null, "recebedor": nome de quem recebeu ou null, "chave": chave Pix do recebedor ou null,',
  '"id_transacao": identificador/E2E ou null, "banco": banco/app do comprovante ou null}',
].join("\n");

export interface PixReceipt {
  isReceipt: boolean;
  amount: number | null;
  date: string | null;
  payer: string | null;
  receiver: string | null;
  receiverKey: string | null;
  txid: string | null;
  bank: string | null;
}

const str = (v: unknown) => {
  const s = typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
  return s && !/^(null|n\/a|-)$/i.test(s) ? s.slice(0, 120) : null;
};

/** "R$ 1.234,56", "1234.56" ou 1234.56 → 1234.56 */
export function parseMoney(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null;
  const s = String(v ?? "").replace(/[^\d.,]/g, "");
  if (!s) return null;
  const normalized = /,\d{1,2}$/.test(s) ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  const n = Number(normalized);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

/** Lê a resposta da IA (JSON, às vezes com texto em volta). null se não der para ler. */
export function parseReceipt(raw: string | null | undefined): PixReceipt | null {
  const m = (raw ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]);
    return {
      isReceipt: o.comprovante === true,
      amount: parseMoney(o.valor),
      date: str(o.data),
      payer: str(o.pagador),
      receiver: str(o.recebedor),
      receiverKey: str(o.chave),
      txid: str(o.id_transacao),
      bank: str(o.banco),
    };
  } catch {
    return null;
  }
}

/** Confere com o pedido: valor igual ao total (a loja não trabalha com sinal) e recebedor da loja. */
export function checkReceipt(r: PixReceipt, total: number) {
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.01;
  const matchesTotal = r.amount != null && total > 0 && near(r.amount, total);
  const key = (r.receiverKey ?? "").replace(/\D/g, "");
  const name = (r.receiver ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const receiverKnown = !!(r.receiverKey || r.receiver);
  const matchesReceiver = key.includes(PIX_KEY_DIGITS) || /melhora|infinite ?pay|cloudwalk/.test(name);
  return { matchesTotal, matchesReceiver: receiverKnown ? matchesReceiver : null };
}
