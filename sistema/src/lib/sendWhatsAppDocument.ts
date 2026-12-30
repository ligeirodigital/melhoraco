import type { JSX } from "react";
import { functionUrl, supabase, SUPABASE_PUBLISHABLE_KEY } from "@/integrations/supabase/client";
import { renderPdfBlob } from "@/lib/pdfLoader";

export type WhatsAppDocumentKind = "orcamento" | "os" | "recibo";

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Gera o PDF no navegador e manda direto no WhatsApp do cliente (pelo celular da loja, sem abrir o WhatsApp Web).
 * Lança erro com a mensagem do servidor se não for possível enviar.
 */
export async function sendWhatsAppDocument(params: {
  quoteId: string;
  kind: WhatsAppDocumentKind;
  element: JSX.Element;
  fileName: string;
  caption: string;
}): Promise<void> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Faça login novamente");

  const blob = await renderPdfBlob(params.element);
  const file_base64 = await blobToBase64(blob);

  const res = await fetch(functionUrl("whatsapp-document"), {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      quote_id: params.quoteId,
      kind: params.kind,
      file_base64,
      file_name: params.fileName,
      caption: params.caption,
    }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out?.error || `Erro ${res.status}`);
}
