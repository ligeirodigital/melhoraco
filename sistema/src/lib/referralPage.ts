/** "A Anna" vira "Anna"; nome que não é nome (emoji, número) vira "Um amigo". */
export function referrerLabel(firstName: string | null): string {
  const w = (firstName ?? "").trim();
  return /^[A-Za-zÀ-ÖØ-öø-ÿ]{2,20}$/.test(w) ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : "Um amigo";
}

/** Mensagem que o indicado manda no WhatsApp (o robô acha o código e aplica o desconto). */
export function referralMessage(firstName: string | null, code: string, house: string): string {
  const who = referrerLabel(firstName);
  const from = who === "Um amigo" ? "de um amigo" : `de ${who}`;
  const h = house.trim();
  return `Oi! Vim pela indicação ${from} (código ${code})${h ? ` e quero os números ${h}` : ""}`;
}
