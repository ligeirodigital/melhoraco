// Link do motoboy (/entrega/<token>): regras puras usadas pelas funções da InfinitePay e testadas no vitest.

/** Token do link do motoboy: 20 caracteres nos links novos (de 22/12/2026), 12 nos antigos; aceita 12 a 24. */
export const DELIVERY_TOKEN_RE = /^[a-z0-9]{12,24}$/;

/**
 * Identificador da cobrança do motoboy: <order_nsu do pedido>-M<centavos já recebidos>.
 * O mesmo saldo gera sempre o mesmo identificador (tocar de novo não cria outra cobrança);
 * se entrar outro pagamento antes, o saldo muda e o identificador também.
 */
export function motoboyOrderNsu(orderNsu: string, receivedReais: number): string {
  return `${orderNsu}-M${Math.round(Math.max(0, receivedReais) * 100)}`;
}

/** Reconhece a cobrança do motoboy no webhook, sem confundir com sinal (-S), restante (-R…) ou parcelas (-P…). */
export function isMotoboyOrderNsu(orderNsu: string): boolean {
  return /^MEL-\d{8}-[A-Z0-9]{6}-M\d+$/.test(orderNsu);
}

/** Saldo a cobrar em reais (nunca negativo), arredondado a centavos. */
export function motoboyBalance(totalReais: number, receivedReais: number): number {
  return Math.max(0, Math.round((Number(totalReais) - Number(receivedReais)) * 100) / 100);
}
