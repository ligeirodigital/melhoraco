// Tela de automação do WhatsApp: liga/desliga cada parte e edita os textos do roteiro.
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Save, Zap } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { useAuth } from "@/hooks/useAuth";
import { reportError } from "@/lib/reportError";

type Settings = Tables<"whatsapp_automation">;
interface FaqItem { key: string; label: string; keywords: string; answer: string; answer_without_quote?: string; enabled?: boolean }
const KEY = ["whatsapp-automation"] as const;
const fachadaExampleUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/melhoraco-fachada-preview/742-15-bege.jpg`;

function Toggle({ label, hint, checked, onChange, disabled }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="flex items-start justify-between gap-4 rounded-2xl border bg-white p-4">
      <span>
        <span className="font-bold block">{label}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </span>
      <Switch checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </label>
  );
}

function Message({ label, hint, value, onChange, disabled }: { label: string; hint?: string; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <div className="space-y-1.5">
      <Label className="font-bold">{label}</Label>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      <Textarea rows={Math.min(10, Math.max(3, value.split("\n").length + 1))} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} />
    </div>
  );
}

function Wait({ label, unit, value, onChange, disabled }: { label: string; unit: string; value: number; onChange: (v: number) => void; disabled?: boolean }) {
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <Input type="number" min={1} className="w-20 h-8" value={value} onChange={(e) => onChange(Number(e.target.value) || 0)} disabled={disabled} />
      <span className="text-muted-foreground">{unit}</span>
    </div>
  );
}

export function AutomationSettings() {
  const { isAdmin } = useAuth();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);

  const settings = useQuery({
    queryKey: KEY,
    queryFn: async () => {
      const { data, error } = await supabase.from("whatsapp_automation").select("*").eq("id", 1).single();
      if (error) throw error;
      return data;
    },
  });

  const stats = useQuery({
    queryKey: ["whatsapp-leads-stats"],
    queryFn: async () => {
      const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
      const { data, error } = await supabase.from("whatsapp_leads").select("from_ad, auto_reply_at, followup_step, stop_reason").gte("created_at", since);
      if (error) throw error;
      const rows = data ?? [];
      return {
        leads: rows.length,
        fromAd: rows.filter((r) => r.from_ad).length,
        replied: rows.filter((r) => r.auto_reply_at).length,
        inFollowup: rows.filter((r) => r.followup_step > 0).length,
        won: rows.filter((r) => r.stop_reason === "pedido aprovado").length,
      };
    },
  });

  useEffect(() => {
    if (settings.data && !form) setForm(settings.data);
  }, [settings.data, form]);

  if (settings.isLoading || !form) {
    return settings.error
      ? <div className="p-6 text-sm text-destructive">Não foi possível carregar a automação.</div>
      : <div className="p-4 space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>;
  }

  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => setForm((f) => (f ? { ...f, [key]: value } : f));
  const ro = !isAdmin;
  const dirty = JSON.stringify(form) !== JSON.stringify(settings.data);

  const save = async () => {
    setSaving(true);
    const { id: _id, updated_at: _u, updated_by: _b, ...patch } = form;
    const { data: auth } = await supabase.auth.getUser();
    const { error } = await supabase
      .from("whatsapp_automation")
      .update({ ...patch, opening_media_url: patch.opening_media_url?.trim() || null, a2_media_url: patch.a2_media_url?.trim() || null, review_url: patch.review_url?.trim() || null, updated_at: new Date().toISOString(), updated_by: auth.user?.id ?? null })
      .eq("id", 1);
    setSaving(false);
    if (error) return reportError(error, { scope: "whatsapp/automation-save" });
    toast.success("Automação salva");
    setForm(null);
    await queryClient.invalidateQueries({ queryKey: KEY });
  };

  return (
    <div className="p-4 md:p-6 space-y-8 overflow-y-auto">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-black text-xl flex items-center gap-2"><Zap className="w-5 h-5 text-amber-500" /> Automação do roteiro</h2>
          <p className="text-sm text-muted-foreground max-w-2xl">
            Vale só para <b>leads novos</b>: primeira mensagem de quem não é cliente cadastrado e veio de anúncio ou falou de preço/número/interesse.
            Clientes e contatos pessoais nunca recebem nada automático. Follow-ups só de segunda a sábado, das 8h às 20h, e param se o cliente pedir, se o pedido for aprovado ou após 14 dias.
          </p>
        </div>
        {isAdmin && (
          <Button onClick={save} disabled={!dirty || saving}>
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4 mr-1" />} Salvar
          </Button>
        )}
      </div>

      {stats.data && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {[
            ["Leads (7 dias)", stats.data.leads],
            ["Vieram de anúncio", stats.data.fromAd],
            ["Receberam abertura", stats.data.replied],
            ["Em follow-up", stats.data.inFollowup],
            ["Viraram pedido", stats.data.won],
          ].map(([label, value]) => (
            <div key={label as string} className="rounded-2xl border bg-white p-3">
              <div className="text-2xl font-black">{value}</div>
              <div className="text-xs text-muted-foreground">{label}</div>
            </div>
          ))}
        </div>
      )}

      <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-3">
        <Toggle label="Abertura automática" hint="Responde na hora o lead novo com a abertura do roteiro." checked={form.auto_reply_enabled} onChange={(v) => set("auto_reply_enabled", v)} disabled={ro} />
        <Toggle label="Orçamento automático" hint="Cada lead novo vira cliente + orçamento pendente no sistema." checked={form.auto_quote_enabled} onChange={(v) => set("auto_quote_enabled", v)} disabled={ro} />
        <Toggle label="Orçamento na hora" hint="Lead respondeu com o número da casa: manda o orçamento de 15cm calculado." checked={form.auto_price_enabled} onChange={(v) => set("auto_price_enabled", v)} disabled={ro} />
        <Toggle label="Prévia da fachada" hint="Logo depois do orçamento automático, manda uma foto com o número do cliente em inox." checked={form.preview_enabled} onChange={(v) => set("preview_enabled", v)} disabled={ro} />
        <Toggle label="Endereço pelo CEP" hint="Depois do fechamento, o cliente manda o CEP: o robô preenche rua, bairro e cidade no pedido e pede número e referência." checked={form.address_enabled} onChange={(v) => set("address_enabled", v)} disabled={ro} />
        <Toggle label="Comprovante de Pix pela foto" hint="Foto de comprovante de quem tem pedido em aberto: a IA lê o valor e o recebedor e o comprovante aparece no Painel para você confirmar." checked={form.pix_receipt_enabled} onChange={(v) => set("pix_receipt_enabled", v)} disabled={ro} />
        <Toggle label="Respostas de dúvidas" hint="Pagar na entrega, endereço, confiável, preto, instalação… com os textos do roteiro." checked={form.faq_enabled} onChange={(v) => set("faq_enabled", v)} disabled={ro} />
        <Toggle label="Fechamento Pix/cartão" hint="Cliente responde pix ou cartão depois do orçamento: manda a chave ou o link da InfinityPay." checked={form.closing_enabled} onChange={(v) => set("closing_enabled", v)} disabled={ro} />
        <Toggle label="Mais de uma casa" hint="Outro número da casa depois do orçamento soma no mesmo orçamento (mesmo número: nada)." checked={form.multi_house_enabled} onChange={(v) => set("multi_house_enabled", v)} disabled={ro} />
        <Toggle label="Resposta a áudio" hint="Áudio antes do orçamento: pede o número da casa por escrito (uma vez)." checked={form.audio_reply_enabled} onChange={(v) => set("audio_reply_enabled", v)} disabled={ro} />
        <Toggle label="Recuperação de vendas" hint={`Fila de orçamentos antigos: até ${form.outreach_daily_limit} por dia, seg–sáb 9h–19h.`} checked={form.outreach_enabled} onChange={(v) => set("outreach_enabled", v)} disabled={ro} />
        <Toggle label="Pós-venda" hint="24h depois de entrar em Pós venda no CRM: pede foto, avaliação e passa o cupom de indicação (10%)." checked={form.postsale_enabled} onChange={(v) => set("postsale_enabled", v)} disabled={ro} />
        <Toggle label="Lembrete do link" hint="Abriu o link de pagamento e não pagou em 2h: manda um lembrete (uma vez)." checked={form.pay_reminder_enabled} onChange={(v) => set("pay_reminder_enabled", v)} disabled={ro} />
        <Toggle label="Pedido do site no WhatsApp" hint="5 min depois de um pedido pelo site, o robô chama no WhatsApp com o link de pagamento e segue o roteiro." checked={form.site_followup_enabled} onChange={(v) => set("site_followup_enabled", v)} disabled={ro} />
        <Toggle label="Aviso de cliente esperando" hint={`Notificação no celular quando alguém espera resposta há ${form.waiting_alert_minutes} min (seg–sáb 8h–19h).`} checked={form.waiting_alert_enabled} onChange={(v) => set("waiting_alert_enabled", v)} disabled={ro} />
        <Toggle label="IA para dúvidas" hint="Pergunta fora do roteiro: a IA responde só com o que está em “O que a IA sabe” e só quando tem certeza (até 3 por contato/dia)." checked={form.ai_reply_enabled} onChange={(v) => set("ai_reply_enabled", v)} disabled={ro} />
        <Toggle label="Sinal de 50%" hint="Quem quer pagar na entrega recebe a opção de garantir com 50% pelo link; o pedido vai para “Vai pagar na entrega” quando cair." checked={form.deposit_enabled} onChange={(v) => set("deposit_enabled", v)} disabled={ro} />
        <Toggle label="Avisos do pedido" hint="Manda mensagem quando o pedido é pago, entra em produção e é entregue." checked={form.status_notify_enabled} onChange={(v) => set("status_notify_enabled", v)} disabled={ro} />
        <Toggle label="Follow-up automático" hint="Manda as mensagens 2 e 4 do roteiro quando o cliente some." checked={form.followup_enabled} onChange={(v) => set("followup_enabled", v)} disabled={ro} />
      </div>

      <section className="space-y-4">
        <h3 className="font-black">1 · Abertura</h3>
        <div className="space-y-1.5">
          <Label className="font-bold">Vídeo ou foto antes da abertura (link, opcional)</Label>
          <Input placeholder="https://… .mp4 ou .jpg" value={form.opening_media_url ?? ""} onChange={(e) => set("opening_media_url", e.target.value)} disabled={ro} />
        </div>
        <Message label="Texto da abertura" hint="Use {nome} para o primeiro nome do cliente (some quando não dá para saber)." value={form.auto_reply_text} onChange={(v) => set("auto_reply_text", v)} disabled={ro} />
      </section>

      <section className="space-y-4">
        <h3 className="font-black">Orçamento na hora (15cm inox)</h3>
        <p className="text-xs text-muted-foreground">
          Quando o lead responde só com o número da casa ("7630", "casa 245"), o robô calcula pelo preço do catálogo e manda esta mensagem.
          Pediu 20cm/30cm, mandou endereço ou fez pergunta: fica com você. Variáveis: {"{numero}"}, {"{digitos}"}, {"{de}"}, {"{total}"}, {"{economia}"}, {"{parcela}"}.
        </p>
        <Message label="Mensagem do orçamento" hint="{numero}, {digitos}, {de}, {total}, {economia}, {parcela}, {total_20} (preço em 20cm) e {total_instalacao}. Se o cliente responder “20cm” ou “com instalação”, o robô refaz o orçamento e o pedido." value={form.price_quote_text} onChange={(v) => set("price_quote_text", v)} disabled={ro} />
        <Message label="Orçamento com instalação" hint="Quando o cliente escolhe a instalação: {numeros}, {instalacao}, {total} e {parcela}. Mantenha “Seu orçamento Melhoraço” e “por *{total}*”." value={form.install_quote_text} onChange={(v) => set("install_quote_text", v)} disabled={ro} />
      </section>

      <section className="space-y-4">
        <h3 className="font-black">2 · Não respondeu à abertura</h3>
        <Wait label="1ª mensagem" unit="minutos depois da abertura" value={form.a1_minutes} onChange={(v) => set("a1_minutes", v)} disabled={ro} />
        <Message label="1ª" value={form.a1_text} onChange={(v) => set("a1_text", v)} disabled={ro} />
        <div className="space-y-1.5">
          <Label className="font-bold">Foto da fachada para a 2ª (link, opcional)</Label>
          <p className="text-xs text-muted-foreground">Sem foto, a linha com 👆 sai da mensagem automaticamente.</p>
          <Input placeholder="https://… .jpg" value={form.a2_media_url ?? ""} onChange={(e) => set("a2_media_url", e.target.value)} disabled={ro} />
        </div>
        <Message label="2ª · dia seguinte, a partir das 9h" value={form.a2_text} onChange={(v) => set("a2_text", v)} disabled={ro} />
        <Wait label="3ª mensagem" unit="horas depois da 2ª" value={form.a3_hours} onChange={(v) => set("a3_hours", v)} disabled={ro} />
        <Message label="3ª · última" value={form.a3_text} onChange={(v) => set("a3_text", v)} disabled={ro} />
      </section>

      <section className="space-y-4">
        <h3 className="font-black">4 · Recebeu o orçamento e sumiu</h3>
        <p className="text-xs text-muted-foreground">
          Começa quando você manda a mensagem "Seu orçamento Melhoraço" (copiada do /interno). {"{total}"}, {"{economia}"} e {"{parcela}"} vêm desse orçamento; se não der para ler os valores, a mensagem não é enviada.
        </p>
        <Wait label="1ª mensagem" unit="minutos depois do orçamento" value={form.b1_minutes} onChange={(v) => set("b1_minutes", v)} disabled={ro} />
        <Message label="1ª" value={form.b1_text} onChange={(v) => set("b1_text", v)} disabled={ro} />
        <Message label="2ª · dia seguinte, a partir das 9h" value={form.b2_text} onChange={(v) => set("b2_text", v)} disabled={ro} />
        <Wait label="3ª mensagem" unit="horas depois da 2ª" value={form.b3_hours} onChange={(v) => set("b3_hours", v)} disabled={ro} />
        <Message label="3ª · última" value={form.b3_text} onChange={(v) => set("b3_text", v)} disabled={ro} />
      </section>

      <section className="space-y-4">
        <h3 className="font-black">Dúvidas e objeções (textos do roteiro)</h3>
        <p className="text-xs text-muted-foreground">
          O robô responde quando a mensagem do lead tem uma destas palavras e só uma dúvida. Duas dúvidas juntas, ou a mesma pergunta de novo no mesmo dia, ficam com você.
          Na instalação, {"{total}"}, {"{total_instalacao}"} e {"{parcela_instalacao}"} vêm do último orçamento enviado.
        </p>
        {(Array.isArray(form.faq) ? (form.faq as unknown as FaqItem[]) : []).map((item, i) => {
          const update = (patch: Partial<FaqItem>) => {
            const list = [...(form.faq as unknown as FaqItem[])];
            list[i] = { ...list[i], ...patch };
            set("faq", list as unknown as Settings["faq"]);
          };
          return (
            <div key={item.key} className="rounded-2xl border bg-white p-4 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <span className="font-bold">{item.label}</span>
                <Switch checked={item.enabled !== false} onCheckedChange={(v) => update({ enabled: v })} disabled={ro} />
              </div>
              <Input value={item.keywords} onChange={(e) => update({ keywords: e.target.value })} disabled={ro} aria-label={`Palavras de ${item.label}`} />
              <Textarea rows={Math.min(8, item.answer.split("\n").length + 1)} value={item.answer} onChange={(e) => update({ answer: e.target.value })} disabled={ro} aria-label={`Resposta de ${item.label}`} />
            </div>
          );
        })}
        <Message label="Resposta a áudio" value={form.audio_reply_text} onChange={(v) => set("audio_reply_text", v)} disabled={ro} />
      </section>

      <section className="space-y-4">
        <h3 className="font-black">Recuperação de vendas</h3>
        <Wait label="Limite" unit="mensagens por dia" value={form.outreach_daily_limit} onChange={(v) => set("outreach_daily_limit", v)} disabled={ro} />
        <Message label="Orçamento pendente" hint="{total_frase} vira ': *R$177*' quando há valor; {link_frase} vira uma linha com o link de pagamento." value={form.recovery_text} onChange={(v) => set("recovery_text", v)} disabled={ro} />
        <Message label="Cobrança (aprovado sem pagamento)" hint="{link} é o link curto de pagamento (Pix ou cartão); sem link, a cobrança não sai." value={form.charge_text} onChange={(v) => set("charge_text", v)} disabled={ro} />
        <Message label="Lembrete de link aberto e não pago" hint="{link} é o mesmo link que o cliente abriu." value={form.pay_reminder_text} onChange={(v) => set("pay_reminder_text", v)} disabled={ro} />
      </section>

      <section className="space-y-4">
        <h3 className="font-black">Fechamento e pós-venda</h3>
        <Message label="Oferta de instalação (vai no fim do fechamento)" hint="Deixe vazio para não oferecer." value={form.closing_upsell_text} onChange={(v) => set("closing_upsell_text", v)} disabled={ro} />
        <Message label="Pós-venda" hint="{cupom} é o código de indicação do cliente (10% para quem ele indicar). {avaliacao_frase} pede a avaliação no Google quando há link abaixo." value={form.postsale_text} onChange={(v) => set("postsale_text", v)} disabled={ro} />
        <div className="space-y-1.5">
          <Label className="font-bold">Link de avaliação no Google (opcional)</Label>
          <Input placeholder="https://g.page/r/…" value={form.review_url ?? ""} onChange={(e) => set("review_url", e.target.value)} disabled={ro} />
        </div>
        <Wait label="Meta do mês" unit="reais em vendas" value={Number(form.monthly_goal)} onChange={(v) => set("monthly_goal", v)} disabled={ro} />
      </section>

      <section className="space-y-4">
        <h3 className="font-black">Site, indicação e clientes antigos</h3>
        <Message label="Pedido feito pelo site" hint="{nome}, {numero} (número pedido), {total} e {link} (link de pagamento). Precisa ter “Seu orçamento Melhoraço” e “por *{total}*” para o robô continuar o roteiro." value={form.site_followup_text} onChange={(v) => set("site_followup_text", v)} disabled={ro} />
        <Wait label="Avisar quando esperar" unit="minutos sem resposta" value={form.waiting_alert_minutes} onChange={(v) => set("waiting_alert_minutes", v)} disabled={ro} />
        <Message label="Resposta ao código de indicação" hint="{cupom} e {total} (já com 10% de desconto)." value={form.referral_reply_text} onChange={(v) => set("referral_reply_text", v)} disabled={ro} />
        <Message label="Reativação de clientes antigos (vai pela fila da recuperação)" hint="{nome}, {cupom} (código de indicação do cliente) e {avaliacao_frase}." value={form.reactivation_text} onChange={(v) => set("reactivation_text", v)} disabled={ro} />
        <Message label="Agradecimento pela foto" value={form.photo_thanks_text} onChange={(v) => set("photo_thanks_text", v)} disabled={ro} />
      </section>

      <section className="space-y-4">
        <h3 className="font-black">IA, tamanhos maiores e sinal</h3>
        <Message label="O que a IA sabe" hint="Só fatos verdadeiros da loja (prazo, entrega, material, garantia…). A IA não responde nada que não esteja aqui." value={form.ai_knowledge} onChange={(v) => set("ai_knowledge", v)} disabled={ro} />
        <Message label="Orçamento de 20/30 cm" hint="Quando o cliente manda o número com o tamanho (ex.: “245 20cm”). {numero}, {digitos}, {tamanho}, {total}, {parcela} e {total_instalacao}. Mantenha “Seu orçamento Melhoraço” e “por *{total}*”." value={form.size_quote_text} onChange={(v) => set("size_quote_text", v)} disabled={ro} />
        <div className="grid sm:grid-cols-[1fr_160px] gap-3 items-start">
          <Message label="Legenda da prévia da fachada" hint="{numero} e {tamanho}. A foto é gerada na hora com o número do cliente." value={form.preview_text} onChange={(v) => set("preview_text", v)} disabled={ro} />
          <a href={fachadaExampleUrl} target="_blank" rel="noreferrer" className="block rounded-2xl overflow-hidden border" title="Exemplo da prévia">
            <img src={fachadaExampleUrl} alt="Exemplo da prévia da fachada com o número 742" className="w-full h-auto" loading="lazy" />
          </a>
        </div>
        <Message label="Endereço pelo CEP" hint="{endereco} (rua, bairro, cidade e CEP). Peça o número e a referência." value={form.address_reply_text} onChange={(v) => set("address_reply_text", v)} disabled={ro} />
        <Message label="Depois do número e referência" hint="Deixe vazio para não responder." value={form.address_done_text} onChange={(v) => set("address_done_text", v)} disabled={ro} />
        <Message label="Resposta ao receber o comprovante" hint="Deixe vazio para não responder." value={form.pix_receipt_reply_text} onChange={(v) => set("pix_receipt_reply_text", v)} disabled={ro} />
        <Message label="Oferta de sinal (vai junto da resposta de pagar na entrega)" hint="{sinal}, {restante} e {link} (link de 50%)." value={form.deposit_text} onChange={(v) => set("deposit_text", v)} disabled={ro} />
      </section>

      <section className="space-y-4">
        <h3 className="font-black">Avisos do pedido</h3>
        <Message label="Pagamento confirmado" hint="Use {nome}." value={form.status_paid_text} onChange={(v) => set("status_paid_text", v)} disabled={ro} />
        <Message label="Em produção" value={form.status_production_text} onChange={(v) => set("status_production_text", v)} disabled={ro} />
        <Message label="Entregue" value={form.status_delivered_text} onChange={(v) => set("status_delivered_text", v)} disabled={ro} />
      </section>

      <section className="space-y-2">
        <h3 className="font-black">Quem conta como lead</h3>
        <p className="text-xs text-muted-foreground">Além de quem chega por anúncio, a primeira mensagem precisa ter uma destas palavras (separe por vírgula).</p>
        <Textarea rows={3} value={form.lead_keywords} onChange={(e) => set("lead_keywords", e.target.value)} disabled={ro} />
      </section>
    </div>
  );
}
