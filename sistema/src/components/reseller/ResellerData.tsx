// Dados da página de revendedores (/revendedores). O WHATSAPP_LINK também é usado na galeria pública.
export const WHATSAPP_NUMBER = "5585992753337";
export const WHATSAPP_MESSAGE = encodeURIComponent("Olá! Tenho interesse nos números residenciais em inox. Pode me passar mais informações?");
export const WHATSAPP_LINK = `https://wa.me/${WHATSAPP_NUMBER}?text=${WHATSAPP_MESSAGE}`;

/** Botões da página de revenda: a mensagem já diz que é revenda. */
export const RESELLER_WHATSAPP_LINK = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(
  "Olá! Quero comprar números de inox para revenda. Pode me ajudar com o pedido?",
)}`;

/** Pedido mínimo, em números (dígitos). */
export const MIN_ORDER = 10;

/** Preço por número (dígito), pela quantidade do pedido. */
export interface PricingRow {
  qty: string;
  face: number;
  caixa: number;
}
export const PRICING_DATA: PricingRow[] = [
  { qty: "10 a 19 números", face: 24, caixa: 39 },
  { qty: "20 a 29 números", face: 23, caixa: 38 },
  { qty: "30 a 39 números", face: 22, caixa: 37 },
  { qty: "40 a 49 números", face: 21, caixa: 36 },
  { qty: "50 números ou mais", face: 20, caixa: 35 },
];

export interface FaqItem {
  question: string;
  answer: string;
}
export const FAQ_DATA: FaqItem[] = [
  { question: "Qual o pedido mínimo?", answer: `${MIN_ORDER} números (dígitos). Ex.: as casas 125 e 3480 somam 7 números.` },
  { question: "Qual o prazo?", answer: "3 a 5 dias úteis de produção, contando da confirmação do pagamento." },
  { question: "Como pago?", answer: "Pix ou cartão de crédito em até 12x." },
  { question: "Vocês enviam para minha cidade?", answer: "Sim, enviamos para todo o Brasil. O frete é calculado pelo destino e informado no WhatsApp antes de você pagar." },
  { question: "Enferruja perto da praia?", answer: "Não. É aço inox AISI 304, feito para aguentar sol, chuva e maresia." },
];
