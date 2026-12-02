// Link e legenda da prévia da fachada (sem os desenhos dos números, para o robô carregar leve).
export type WallColor = "bege" | "branco" | "cinza" | "grafite";

/** Endereço público da imagem (termina em .jpg para o WhatsApp tratar como foto). */
export function previewUrl(supabaseUrl: string, numero: string, size: number = 15, cor: WallColor = "bege"): string {
  const s = [15, 20, 30].includes(size) ? size : 15;
  return `${supabaseUrl.replace(/\/+$/, "")}/functions/v1/melhoraco-fachada-preview/${numero}-${s}-${cor}.jpg`;
}

/** Legenda da foto: {numero} e {tamanho}. */
export function renderPreviewCaption(template: string, numero: string, size: number = 15): string {
  return template.split("{numero}").join(numero).split("{tamanho}").join(String(size)).trim();
}
