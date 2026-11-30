// Mensagens de fechamento do roteiro /interno (seção 3), com o total do orçamento.

export const PIX_KEY = "85992753337";

/** R$177 / R$1.080 / R$78,67 — sem centavos quando é valor redondo, como no /interno. */
export function brlShort(value: number): string {
  const cents = Math.round(value * 100);
  const whole = cents % 100 === 0;
  return `R$${(cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
}

export function pixClosingMessage(total: number): string {
  return `Fechado! 🙌\nTotal: *${brlShort(total)}*\nChave Pix (celular): ${PIX_KEY}\n\nMe manda:\n1️⃣ O comprovante\n2️⃣ Endereço completo com ponto de referência\n\nAssim que cair, já separo o seu 🚚`;
}

export function cardClosingMessage(total: number, link: string): string {
  return `Fechado! 🙌\nTotal: *${brlShort(total)}*, em até 3x de ${brlShort(total / 3)} sem juros.\nLink de pagamento: ${link}\n\nEnquanto isso, me passa o endereço completo com ponto de referência?`;
}
