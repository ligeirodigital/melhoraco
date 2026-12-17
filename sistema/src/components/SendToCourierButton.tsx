// "Enviar para o motoboy": gera (ou reaproveita) o link /entrega/<token> do pedido e abre o WhatsApp com a
// mensagem pronta (endereço, Maps, valor e link) para escolher o contato. Nada é enviado sozinho.
import { useState } from "react";
import { Ban, Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { appUrl } from "@/lib/appUrl";
import { confirmAction } from "@/lib/confirmAction";
import { motoboyMessage, whatsappShareUrl, type DeliveryLink } from "@/lib/deliveryLink";

export function SendToCourierButton({ quoteId }: { quoteId: string }) {
  const [busy, setBusy] = useState(false);

  const send = async () => {
    // Abre a aba já no toque (o Safari bloqueia janela aberta depois de esperar a rede).
    const win = window.open("", "_blank");
    setBusy(true);
    try {
      const { data: link, error } = await supabase.rpc("ensure_delivery_link", { p_quote: quoteId });
      const token = (link as { token?: string } | null)?.token;
      if (error || !token) throw new Error(error?.message ?? "sem token");
      const { data: info, error: infoErr } = await supabase.rpc("public_delivery_link", { p_token: token });
      const d = info as unknown as DeliveryLink | null;
      if (infoErr || !d || d.status !== "ok") throw new Error(infoErr?.message ?? "link indisponível");
      if (!d.address) {
        win?.close();
        toast.error("Sem endereço de entrega no pedido");
        return;
      }
      const url = whatsappShareUrl(motoboyMessage({
        clientName: d.client_name,
        address: d.address,
        amount: d.paid ? 0 : Number(d.amount),
        link: `${appUrl()}/entrega/${token}`,
      }));
      if (win) win.location.href = url;
      else window.location.href = url;
    } catch (e) {
      win?.close();
      toast.error("Não foi possível gerar o link do motoboy");
      console.warn("send-to-courier", e);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    const ok = await confirmAction({
      title: "Cancelar o link do motoboy?",
      description: "O link enviado deixa de abrir. Se precisar, envie de novo para gerar outro.",
      confirmLabel: "Cancelar link",
      cancelLabel: "Voltar",
      destructive: true,
    });
    if (!ok) return;
    const { error } = await supabase.rpc("revoke_delivery_links", { p_quote: quoteId });
    if (error) toast.error("Não foi possível cancelar o link");
    else toast.success("Link do motoboy cancelado");
  };

  return (
    <div className="mt-3 space-y-1">
      <button
        type="button"
        onClick={send}
        disabled={busy}
        className="w-full h-12 rounded-2xl bg-emerald-600 text-white font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 hover:bg-emerald-700 transition-all active:scale-[0.98] disabled:opacity-60 min-h-[44px]"
      >
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
        Enviar para o motoboy
      </button>
      <button type="button" onClick={revoke} className="w-full text-[11px] text-slate-400 hover:text-slate-600 flex items-center justify-center gap-1 py-1">
        <Ban className="w-3 h-3" /> Cancelar link do motoboy
      </button>
    </div>
  );
}
