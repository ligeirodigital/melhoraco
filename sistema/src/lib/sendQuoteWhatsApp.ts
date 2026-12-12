import { functionUrl, supabase, SUPABASE_PUBLISHABLE_KEY } from "@/integrations/supabase/client";

/**
 * Manda o resumo do orçamento + link da página para o WhatsApp do cliente (pelo WhatsApp da loja).
 * force: reenvia mesmo que já tenha sido mandado (botão "Enviar orçamento no WhatsApp").
 * Devolve "sent", "already_sent" ou lança erro com a mensagem do servidor.
 */
export async function sendQuoteWhatsApp(quoteId: string, force = false): Promise<"sent" | "already_sent"> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Faça login novamente");
  const res = await fetch(functionUrl("whatsapp-send"), {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` },
    body: JSON.stringify({ quote_id: quoteId, force }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out?.error || `Erro ${res.status}`);
  return out?.skipped === "already_sent" ? "already_sent" : "sent";
}
