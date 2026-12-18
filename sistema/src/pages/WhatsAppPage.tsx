import { createPortal } from "react-dom";
// Atendimento pelo WhatsApp: conversas, lista do dia e automação do roteiro.
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { formatDistanceToNowStrict, format, isToday } from "date-fns";
import { ptBR } from "date-fns/locale";
import { ArrowLeft, Bot, Check, CheckCheck, ExternalLink, KeyRound, Loader2, MessageCircle, Pause, Play, Search, Send, Truck, User as UserIcon } from "lucide-react";
import { toast } from "sonner";
import { MainLayout } from "@/components/MainLayout";
import { ActionList } from "@/components/whatsapp/ActionList";
import { AutomationSettings } from "@/components/whatsapp/AutomationSettings";
import { ShippingSettings } from "@/components/whatsapp/ShippingSettings";
import { CustomerPhotos } from "@/components/whatsapp/CustomerPhotos";
import { ConnectionPanel, isHealthy, useWhatsappConnection } from "@/components/whatsapp/ConnectionPanel";
import { QuotePanel } from "@/components/whatsapp/QuotePanel";
import { CourierRouteDialog } from "@/components/whatsapp/CourierRouteDialog";
import { RobotDashboard } from "@/components/whatsapp/RobotDashboard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { supabase, functionUrl, SUPABASE_PUBLISHABLE_KEY } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { reportError, toErrorMessage } from "@/lib/reportError";
import { confirmAction } from "@/lib/confirmAction";
import { createCourier, fetchCouriers, type DbCourier } from "@/lib/cloudStore";
import { courierPhoneDigits, findCourierForPhone } from "@/lib/courierRoute";
import {
  awaitingReply,
  conversationFilters,
  digits,
  INBOX_FILTERS,
  matchesSearch,
  type InboxFilter,
  type InboxLead,
  formatWaPhone,
  groupConversations,
  phoneKey,
  windowHoursLeft,
  type WaConversation,
  type WaMessage,
} from "@/lib/whatsappInbox";

const MESSAGES_KEY = ["whatsapp-messages"] as const;
// "automation" (vem do raw) marca as mensagens do robô; string solta evita a inferência profunda de tipos.
const MESSAGE_COLUMNS: string = "id, direction, contact_phone, contact_name, body, message_type, status, sent_at, automation:raw->>automation";

function timeLabel(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  return isToday(d) ? format(d, "HH:mm") : format(d, "dd/MM HH:mm");
}

function StatusIcon({ status }: { status: string | null }) {
  if (status === "read") return <CheckCheck className="w-3.5 h-3.5 text-sky-500" aria-label="Lida" />;
  if (status === "delivered") return <CheckCheck className="w-3.5 h-3.5 opacity-60" aria-label="Entregue" />;
  if (status === "failed") return <span className="text-[10px] font-bold text-destructive">falhou</span>;
  return <Check className="w-3.5 h-3.5 opacity-60" aria-label="Enviada" />;
}

/** Cartão para o administrador colar o token de acesso do Meta (fica só no banco, em app_secrets). */
function ConnectCard({ onSaved }: { onSaved: () => void }) {
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!token.trim()) return;
    setSaving(true);
    const { error } = await supabase
      .from("app_secrets")
      .upsert({ key: "whatsapp_access_token", value: token.trim() }, { onConflict: "key" });
    setSaving(false);
    if (error) return reportError(error, { scope: "whatsapp/save-token" });
    setToken("");
    toast.success("Token salvo. Já dá para responder pelo sistema.");
    onSaved();
  };
  return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 space-y-3">
      <div className="flex items-center gap-2 font-bold text-amber-900">
        <KeyRound className="w-4 h-4" /> Conectar o envio de mensagens
      </div>
      <p className="text-sm text-amber-900/80">
        Para responder por aqui, cole o token de acesso do app "Melhoraço Atendimento" (Meta for Developers →
        WhatsApp). Ele fica guardado só no banco da Melhoraço. Receber mensagens já funciona sem ele.
      </p>
      <div className="flex gap-2">
        <Input type="password" autoComplete="off" placeholder="Token de acesso" value={token} onChange={(e) => setToken(e.target.value)} />
        <Button onClick={save} disabled={saving || !token.trim()}>{saving ? <Loader2 className="w-4 h-4 animate-spin" /> : "Salvar"}</Button>
      </div>
    </div>
  );
}

function ConversationList({
  conversations,
  selected,
  onSelect,
  clientsByKey,
  tagsByPhone,
  courierKeys,
  filtered,
}: {
  conversations: WaConversation[];
  selected: string | null;
  onSelect: (phone: string) => void;
  clientsByKey: Map<string, { id: string; name: string }>;
  tagsByPhone: Map<string, Set<InboxFilter>>;
  /** phoneKey dos motoboys ativos (marcação derivada de couriers.phone). */
  courierKeys: Set<string>;
  filtered: boolean;
}) {
  if (!conversations.length && filtered) {
    return <div className="p-8 text-center text-sm text-muted-foreground">Nenhuma conversa neste filtro.</div>;
  }
  if (!conversations.length) {
    return (
      <div className="p-8 text-center text-sm text-muted-foreground">
        <MessageCircle className="w-10 h-10 mx-auto mb-3 opacity-30" />
        Nenhuma conversa ainda. As mensagens que chegarem no número conectado aparecem aqui.
      </div>
    );
  }
  return (
    <ul className="divide-y">
      {conversations.map((c) => {
        const client = clientsByKey.get(phoneKey(c.phone));
        const isCourier = courierKeys.has(phoneKey(c.phone));
        const waiting = awaitingReply(c);
        const tags = tagsByPhone.get(c.phone);
        return (
          <li key={c.phone}>
            <button
              type="button"
              onClick={() => onSelect(c.phone)}
              className={cn(
                "w-full text-left px-4 py-3 flex gap-3 items-start hover:bg-slate-50 transition-colors",
                selected === c.phone && "bg-primary/5",
              )}
            >
              <div className="w-10 h-10 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center font-black shrink-0">
                {(client?.name || c.name || "?").slice(0, 1).toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold truncate">
                    {client?.name || c.name || formatWaPhone(c.phone)}
                    {isCourier && <span className="ml-2 rounded bg-orange-100 text-orange-800 px-1.5 py-0.5 text-[10px] font-bold align-middle">🛵 Motoboy</span>}
                  </span>
                  <span className="text-[11px] text-muted-foreground shrink-0">{timeLabel(c.lastMessage.sent_at)}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground truncate flex-1">
                    {c.lastMessage.direction === "out" && "Você: "}
                    {c.lastMessage.body}
                  </span>
                  {waiting && <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" aria-label="Aguardando resposta" />}
                </div>
                {tags && (tags.has("humano") || tags.has("robo") || tags.has("pausado") || tags.has("anuncio")) && (
                  <div className="flex flex-wrap gap-1 mt-1 text-[10px] font-bold">
                    {tags.has("humano") && <span className="rounded bg-amber-100 text-amber-800 px-1.5 py-0.5">Aguardando atendente</span>}
                    {tags.has("robo") && <span className="rounded bg-emerald-50 text-emerald-700 px-1.5 py-0.5">Robô</span>}
                    {tags.has("pausado") && <span className="rounded bg-slate-100 text-slate-600 px-1.5 py-0.5">Robô pausado</span>}
                    {tags.has("anuncio") && <span className="rounded bg-blue-50 text-blue-700 px-1.5 py-0.5">Anúncio</span>}
                  </div>
                )}
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Robô deste contato: só aparece para leads da automação; pausa/retoma abertura, orçamento e follow-ups. */
function RobotToggle({ phone }: { phone: string }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const lead = useQuery({
    queryKey: ["whatsapp-lead", phone],
    queryFn: async () => {
      const { data, error } = await supabase.from("whatsapp_leads").select("stopped_at, stop_reason, followup_step").eq("contact_phone", phone).maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  if (!lead.data) return null;
  const paused = !!lead.data.stopped_at;
  const toggle = async () => {
    setBusy(true);
    const { error } = await supabase
      .from("whatsapp_leads")
      .update(paused ? { stopped_at: null, stop_reason: null, followup_step: 0, followup_seq: null } : { stopped_at: new Date().toISOString(), stop_reason: "pausado pelo atendente" })
      .eq("contact_phone", phone);
    setBusy(false);
    if (error) return reportError(error, { scope: "whatsapp/robot-toggle" });
    toast.success(paused ? "Robô retomado para este contato" : "Robô pausado para este contato");
    await queryClient.invalidateQueries({ queryKey: ["whatsapp-lead", phone] });
  };
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={toggle}
      disabled={busy}
      aria-label={paused ? "Retomar robô" : "Pausar robô"}
      title={paused ? `Robô pausado${lead.data.stop_reason ? ` (${lead.data.stop_reason})` : ""}` : "Robô ativo: abertura, orçamento na hora e follow-ups"}
      className={cn(paused ? "text-muted-foreground" : "text-emerald-700 border-emerald-200")}
    >
      <Bot className="w-4 h-4 sm:mr-1" />
      {paused
        ? <><Play className="w-3.5 h-3.5 sm:mr-1" /><span className="hidden sm:inline">Retomar robô</span></>
        : <><Pause className="w-3.5 h-3.5 sm:mr-1" /><span className="hidden sm:inline">Pausar robô</span></>}
    </Button>
  );
}

function Thread({
  conversation,
  client,
  courier,
  canSend,
  provider,
  onBack,
  fullscreen = false,
}: {
  conversation: WaConversation;
  client?: { id: string; name: string };
  /** Motoboy ativo deste telefone (couriers), se a conversa estiver marcada. */
  courier: DbCourier | null;
  canSend: boolean;
  /** 'cloud' = API oficial (janela de 24h); 'evolution' = WhatsApp Web, sem janela. */
  provider: string;
  onBack?: () => void;
  /** Celular: a conversa ocupa a tela toda (como no WhatsApp), com o orçamento e o campo sempre à vista. */
  fullscreen?: boolean;
}) {
  const { session, user } = useAuth();
  const queryClient = useQueryClient();
  const [routeOpen, setRouteOpen] = useState(false);
  const [marking, setMarking] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const hoursLeft = windowHoursLeft(conversation.lastInboundAt);
  // Conversa do Instagram (contato 'ig:<id>'): Direct, com janela de 24h como a API oficial.
  const isInstagram = conversation.phone.startsWith("ig:");
  const viaWeb = provider === "evolution" && !isInstagram;
  const open = viaWeb ? !!conversation.lastInboundAt : hoursLeft > 0;

  useEffect(() => {
    // Rola só a lista de mensagens (scrollIntoView rolava a página inteira e escondia o topo no iPhone).
    const el = scrollRef.current;
    if (!el) return;
    const toEnd = () => { el.scrollTop = el.scrollHeight; };
    toEnd();
    // O painel do orçamento carrega depois e encolhe a área: continua mostrando a última mensagem.
    let atEnd = true;
    const onScroll = () => { atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 40; };
    const ro = new ResizeObserver(() => { if (atEnd) toEnd(); });
    ro.observe(el);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => { ro.disconnect(); el.removeEventListener("scroll", onScroll); };
  }, [conversation.phone, conversation.messages.length]);

  /** Envia um texto na conversa (campo de resposta e botões do orçamento). */
  const sendText = async (body: string) => {
    if (!session) throw new Error("Faça login novamente");
    const res = await fetch(functionUrl("whatsapp-send"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ to: conversation.phone, text: body }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out?.error || `Erro ${res.status}`);
    await queryClient.invalidateQueries({ queryKey: MESSAGES_KEY });
  };

  const send = async () => {
    const body = text.trim();
    if (!body || !session) return;
    setSending(true);
    try {
      await sendText(body);
      setText("");
    } catch (err) {
      toast.error(toErrorMessage(err, "Não foi possível enviar"));
    } finally {
      setSending(false);
    }
  };

  const title = client?.name || conversation.name || formatWaPhone(conversation.phone);

  /** Marca a conversa como motoboy: cria/reativa o registro em couriers (sem coluna nova). */
  const markAsCourier = async () => {
    const ok = await confirmAction({
      title: "Marcar como motoboy?",
      description: `${title} (${formatWaPhone(conversation.phone)}) passa a receber as rotas de entrega por esta conversa. Dá para desmarcar depois, sem apagar o histórico.`,
      confirmLabel: "Marcar como motoboy",
      cancelLabel: "Voltar",
    });
    if (!ok) return;
    setMarking(true);
    try {
      await createCourier({
        name: conversation.name || client?.name || formatWaPhone(conversation.phone),
        phone: courierPhoneDigits(conversation.phone),
        created_by: user?.id ?? null,
      });
      await queryClient.invalidateQueries({ queryKey: ["couriers"] });
      toast.success("Contato marcado como motoboy 🛵");
    } catch (err) {
      reportError(err, { scope: "whatsapp/mark-courier", fallbackMessage: "Não foi possível marcar como motoboy" });
    } finally {
      setMarking(false);
    }
  };

  /** Desmarca desativando o courier (active=false); histórico e despesas ficam. */
  const unmarkCourier = async () => {
    if (!courier) return;
    const ok = await confirmAction({
      title: "Desmarcar motoboy?",
      description: `${courier.name} deixa de aparecer como motoboy e não recebe novas rotas por aqui. O histórico de entregas e custos continua guardado.`,
      confirmLabel: "Desmarcar",
      cancelLabel: "Voltar",
      destructive: true,
    });
    if (!ok) return;
    setMarking(true);
    const { error } = await supabase.from("couriers").update({ active: false }).eq("id", courier.id);
    setMarking(false);
    if (error) return reportError(error, { scope: "whatsapp/unmark-courier", fallbackMessage: "Não foi possível desmarcar o motoboy" });
    await queryClient.invalidateQueries({ queryKey: ["couriers"] });
    toast.success("Motoboy desmarcado");
  };

  return (
    <div className={cn(
      "flex flex-col min-h-0",
      fullscreen ? "fixed inset-0 z-[60] bg-white h-[100dvh] pt-[env(safe-area-inset-top)]" : "h-full",
    )}>
      <header className={cn("flex items-center border-b bg-white", fullscreen ? "gap-2 px-2 py-2" : "gap-3 px-4 py-3")}>
        {onBack && (
          <Button variant="ghost" size="icon" onClick={onBack} aria-label="Voltar para as conversas">
            <ArrowLeft className="w-4 h-4" />
          </Button>
        )}
        <div className="min-w-0 flex-1">
          <div className="font-bold truncate">
            {title}
            {courier && <span className="ml-2 rounded bg-orange-100 text-orange-800 px-1.5 py-0.5 text-[10px] font-bold align-middle">🛵 Motoboy</span>}
          </div>
          <div className="text-xs text-muted-foreground">
            {formatWaPhone(conversation.phone)}
            {conversation.name && client && conversation.name !== client.name ? ` · ${conversation.name} no WhatsApp` : ""}
          </div>
        </div>
        {courier ? (
          <>
            <Button size="sm" onClick={() => setRouteOpen(true)} aria-label="Enviar entregas" className="bg-emerald-600 hover:bg-emerald-700">
              <Truck className="w-4 h-4 sm:mr-1" /><span className="hidden sm:inline">Enviar entregas</span>
            </Button>
            <Button variant="ghost" size="sm" onClick={unmarkCourier} disabled={marking} aria-label="Desmarcar motoboy" className="text-muted-foreground">
              <span className="hidden sm:inline">Desmarcar</span><span className="sm:hidden">✕</span>
            </Button>
          </>
        ) : !isInstagram ? (
          <Button variant="outline" size="sm" onClick={markAsCourier} disabled={marking} aria-label="Marcar como motoboy">
            {marking ? <Loader2 className="w-4 h-4 animate-spin sm:mr-1" /> : <Truck className="w-4 h-4 sm:mr-1" />}
            <span className="hidden sm:inline">Marcar como motoboy</span>
          </Button>
        ) : null}
        <RobotToggle phone={conversation.phone} />
        {client ? (
          <Button asChild variant="outline" size="sm" aria-label="Cliente">
            <Link to="/clients"><UserIcon className="w-4 h-4 sm:mr-1" /><span className="hidden sm:inline">Cliente</span></Link>
          </Button>
        ) : null}
      </header>
      <QuotePanel
        clientId={client?.id ?? null}
        clientName={title}
        phone={conversation.phone}
        canSend={canSend && open}
        onSend={sendText}
      />

      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 space-y-2 bg-[#efeae2]/60">
        {conversation.messages.map((m: WaMessage) => (
          <div key={m.id} className={cn("flex", m.direction === "out" ? "justify-end" : "justify-start")}>
            <div
              className={cn(
                "max-w-[80%] rounded-2xl px-3 py-2 text-sm shadow-sm whitespace-pre-wrap break-words",
                m.direction === "out" ? "bg-emerald-100 rounded-br-sm" : "bg-white rounded-bl-sm",
              )}
            >
              {m.body}
              <div className="flex items-center justify-end gap-1 mt-1 text-[10px] text-muted-foreground">
                {timeLabel(m.sent_at)}
                {m.direction === "out" && <StatusIcon status={m.status} />}
              </div>
            </div>
          </div>
        ))}
      </div>

      <footer className={cn("border-t bg-white p-3 space-y-2", fullscreen && "pb-[max(env(safe-area-inset-bottom),0.75rem)]")}>
        {viaWeb ? (
          <p className="text-[11px] text-muted-foreground">
            Conectado pelo WhatsApp do celular: a resposta sai do número da loja e aparece também no aparelho.
          </p>
        ) : open ? (
          <p className="text-[11px] text-muted-foreground">
            Janela de atendimento aberta por mais {Math.floor(hoursLeft)}h{" "}
            {conversation.lastInboundAt && `(última mensagem do cliente ${formatDistanceToNowStrict(new Date(conversation.lastInboundAt), { locale: ptBR, addSuffix: true })})`}.
          </p>
        ) : isInstagram ? (
          <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
            A janela de 24h do Instagram fechou: só dá para responder por aqui quando o cliente mandar mensagem de novo.{" "}
            <a className="underline font-bold" href="https://www.instagram.com/direct/inbox/" target="_blank" rel="noreferrer">
              Abrir o Direct <ExternalLink className="w-3 h-3 inline" />
            </a>
          </p>
        ) : (
          <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
            A janela de 24h fechou: o WhatsApp só deixa a empresa escrever primeiro com modelo pago.
            Responda pelo celular ou espere o cliente mandar mensagem.{" "}
            <a className="underline font-bold" href={`https://wa.me/${digits(conversation.phone)}`} target="_blank" rel="noreferrer">
              Abrir no WhatsApp <ExternalLink className="w-3 h-3 inline" />
            </a>
          </p>
        )}
        <div className="flex gap-2 items-end">
          <Textarea
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            placeholder={canSend ? (open ? (fullscreen ? "Escreva a resposta…" : "Escreva a resposta… (Enter envia, Shift+Enter quebra linha)") : viaWeb ? "Aguardando o cliente escrever" : "Janela fechada") : "Envio ainda não conectado"}
            disabled={!open || !canSend || sending}
            // 16px no celular: abaixo disso o iPhone dá zoom na tela ao tocar no campo.
            className="resize-none text-base md:text-sm"
          />
          <Button onClick={send} disabled={!open || !canSend || sending || !text.trim()} aria-label="Enviar">
            {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          </Button>
        </div>
      </footer>
      {courier && (
        <CourierRouteDialog
          open={routeOpen}
          onOpenChange={setRouteOpen}
          courier={courier}
          canSendHere={canSend && open}
          onSendHere={sendText}
          userId={user?.id ?? null}
        />
      )}
    </div>
  );
}

export default function WhatsAppPage() {
  const { user, isAdmin } = useAuth();
  const isMobile = useIsMobile();
  const [searchParams] = useSearchParams();
  // Vindo do CRM (?phone=55...): abre direto a conversa do cliente.
  const [selected, setSelected] = useState<string | null>(() => searchParams.get("phone"));
  const [tab, setTab] = useState<"conversas" | "hoje" | "resultados" | "fotos" | "automacao" | "conexao">(
    () => (searchParams.get("tab") === "conexao" ? "conexao" : "conversas"),
  );
  const [filter, setFilter] = useState<InboxFilter>(() => (searchParams.get("phone") ? "todas" : "nao_respondidas"));
  const [search, setSearch] = useState("");

  const messages = useQuery({
    queryKey: MESSAGES_KEY,
    enabled: !!user,
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
    staleTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("whatsapp_messages")
        .select(MESSAGE_COLUMNS)
        .not("sent_at", "is", null)
        .order("sent_at", { ascending: false })
        .limit(2000);
      if (error) throw error;
      return (data ?? []) as unknown as WaMessage[];
    },
  });

  const clients = useQuery({
    queryKey: ["whatsapp-clients", user?.id],
    enabled: !!user,
    refetchInterval: 60_000, // leads novos viram cliente automaticamente
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id, name, phone");
      if (error) throw error;
      return data ?? [];
    },
  });

  // Leads do robô: quem está com a automação, pausado ou veio do anúncio (para os filtros).
  const leads = useQuery({
    queryKey: ["whatsapp-leads-filter"],
    enabled: !!user,
    refetchInterval: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("whatsapp_leads").select("contact_phone, stopped_at, from_ad");
      if (error) throw error;
      return data ?? [];
    },
  });

  // Motoboys: a marcação da conversa é derivada de couriers.phone (sem coluna nova).
  const couriers = useQuery({
    queryKey: ["couriers", user?.id],
    enabled: !!user,
    queryFn: fetchCouriers,
  });
  const courierKeys = useMemo(
    () => new Set((couriers.data ?? []).filter((c) => c.active).map((c) => phoneKey(c.phone)).filter(Boolean)),
    [couriers.data],
  );

  const provider = useQuery({
    queryKey: ["whatsapp-provider"],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("whatsapp_provider");
      if (error) throw error;
      return (data as string | null) ?? "cloud";
    },
  });
  const providerName = provider.data ?? "cloud";

  const config = useQuery({
    queryKey: ["whatsapp-config"],
    enabled: !!user && isAdmin,
    queryFn: async () => {
      const { data, error } = await supabase.from("app_secrets").select("key").eq("key", "whatsapp_access_token");
      if (error) throw error;
      return { hasToken: (data ?? []).length > 0 };
    },
  });

  useEffect(() => {
    if (messages.error) reportError(messages.error, { scope: "whatsapp/load", silent: true });
  }, [messages.error]);

  const conversations = useMemo(() => groupConversations(messages.data ?? []), [messages.data]);
  const clientsByKey = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    for (const c of clients.data ?? []) {
      const key = phoneKey(c.phone);
      if (key && !map.has(key)) map.set(key, { id: c.id, name: c.name });
    }
    return map;
  }, [clients.data]);

  // Recalcula os filtros a cada minuto ("aguardando atendente" depende do tempo parado).
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);
  const tagsByPhone = useMemo(() => {
    const leadByPhone = new Map<string, InboxLead>((leads.data ?? []).map((l) => [l.contact_phone, l]));
    return new Map(conversations.map((c) => [c.phone, conversationFilters(c, leadByPhone.get(c.phone), now)]));
  }, [conversations, leads.data, now]);
  const filterCounts = useMemo(() => {
    const counts = new Map<InboxFilter, number>();
    for (const tags of tagsByPhone.values()) for (const t of tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    return counts;
  }, [tagsByPhone]);
  const visible = useMemo(
    () => conversations.filter((c) =>
      tagsByPhone.get(c.phone)?.has(filter) &&
      matchesSearch(c, search, clientsByKey.get(phoneKey(c.phone))?.name)),
    [conversations, tagsByPhone, filter, search, clientsByKey],
  );

  useEffect(() => {
    if (!isMobile && !selected && visible.length) setSelected(visible[0].phone);
  }, [isMobile, selected, visible]);

  const current = conversations.find((c) => c.phone === selected) ?? null;
  const waiting = conversations.filter(awaitingReply).length;
  // Não-admin não enxerga app_secrets; o servidor confirma a configuração na hora de enviar.
  const canSend = providerName === "evolution" ? true : isAdmin ? !!config.data?.hasToken : true;

  const connection = useWhatsappConnection(isAdmin && providerName === "evolution");
  const disconnected = !!connection.data && connection.data.state !== "unknown" && !isHealthy(connection.data);

  const showList = !isMobile || !current;
  const showThread = !!current && (!isMobile || !!selected);

  return (
    <MainLayout>
      <div className="max-w-7xl mx-auto pb-24 md:pb-0 space-y-4 h-full flex flex-col">
        <header className="flex items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl md:text-5xl font-black tracking-tighter text-foreground flex items-center gap-3">
              <MessageCircle className="w-8 h-8 text-emerald-600" />
              WhatsApp
            </h1>
            <p className="text-muted-foreground font-bold text-sm uppercase tracking-widest mt-1 opacity-80">
              {waiting ? `${waiting} ${waiting === 1 ? "conversa aguardando" : "conversas aguardando"} resposta` : "Atendimento"}
            </p>
          </div>
        </header>

        {isAdmin && providerName === "cloud" && config.data && !config.data.hasToken && <ConnectCard onSaved={() => config.refetch()} />}

        <nav className="flex gap-1 rounded-2xl bg-slate-100 p-1 w-fit max-w-full overflow-x-auto" aria-label="Seções do WhatsApp">
          {([
            ["conversas", "Conversas"],
            ["hoje", "Hoje"],
            ["resultados", "Resultados"],
            ["fotos", "Fotos"],
            ["automacao", "Automação"],
            ...(isAdmin && providerName === "evolution" ? [["conexao", "Conexão"] as const] : []),
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={cn("px-4 py-1.5 rounded-xl text-sm font-bold", tab === id ? "bg-white shadow-sm" : "text-muted-foreground")}
            >
              {label}
              {id === "hoje" && waiting ? <span className="ml-1.5 text-emerald-600">{waiting}</span> : null}
              {id === "conexao" && disconnected ? <span className="ml-1.5 inline-block w-2 h-2 rounded-full bg-red-500 align-middle" /> : null}
            </button>
          ))}
        </nav>

        {tab === "hoje" && (
          <div className="flex-1 min-h-[60vh] rounded-3xl border bg-slate-50/60 overflow-y-auto overscroll-contain">
            <ActionList onOpenConversation={(phone) => { setSelected(phone); setTab("conversas"); }} />
          </div>
        )}
        {tab === "resultados" && (
          <div className="flex-1 min-h-[60vh] rounded-3xl border bg-slate-50/60 overflow-y-auto overscroll-contain">
            <RobotDashboard />
          </div>
        )}
        {tab === "fotos" && (
          <div className="flex-1 min-h-[60vh] rounded-3xl border bg-slate-50/60 overflow-auto">
            <CustomerPhotos />
          </div>
        )}
        {disconnected && tab !== "conexao" && (
          <button type="button" onClick={() => setTab("conexao")}
            className="w-full text-left rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-700">
            ⚠️ O WhatsApp da loja está desconectado: o robô e as mensagens estão parados. Toque aqui para reconectar.
          </button>
        )}
        {tab === "conexao" && (
          <div className="flex-1 min-h-[60vh] rounded-3xl border bg-slate-50/60 overflow-auto">
            <ConnectionPanel />
          </div>
        )}
        {tab === "automacao" && (
          <div className="flex-1 min-h-[60vh] rounded-3xl border bg-slate-50/60 overflow-y-auto overscroll-contain">
            <AutomationSettings />
            <div className="px-3 pb-6 sm:px-6"><ShippingSettings /></div>
          </div>
        )}
        {tab === "conversas" && (
        <div className="flex-1 min-h-[60vh] rounded-3xl border bg-white overflow-hidden grid md:grid-cols-[340px_1fr]">
          {showList && (
            <div className={cn("overflow-y-auto border-r", isMobile && "h-full")}>
              <div className="sticky top-0 z-10 bg-white border-b p-2 space-y-2">
                <div className="relative">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <Input className="pl-9 h-9" placeholder="Buscar nome ou telefone" value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
                <div className="flex gap-1.5 overflow-x-auto pb-0.5 -mx-0.5 px-0.5" role="tablist" aria-label="Filtrar conversas">
                  {INBOX_FILTERS.map((f) => {
                    const n = filterCounts.get(f.id) ?? 0;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        role="tab"
                        aria-selected={filter === f.id}
                        title={f.hint}
                        onClick={() => setFilter(f.id)}
                        className={cn(
                          "shrink-0 rounded-full border px-3 py-1 text-xs font-bold whitespace-nowrap",
                          filter === f.id ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-600 hover:bg-slate-50",
                        )}
                      >
                        {f.label}
                        <span className={cn("ml-1.5 tabular-nums", filter === f.id ? "text-white/70" : f.id === "humano" && n ? "text-amber-600" : "text-slate-400")}>{n}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              {messages.isLoading ? (
                <div className="p-4 space-y-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14 w-full" />)}</div>
              ) : messages.error ? (
                <div className="p-6 text-sm text-destructive">Não foi possível carregar as conversas.</div>
              ) : (
                <ConversationList
                  conversations={visible}
                  selected={selected}
                  onSelect={setSelected}
                  clientsByKey={clientsByKey}
                  tagsByPhone={tagsByPhone}
                  courierKeys={courierKeys}
                  filtered={filter !== "todas" || !!search.trim()}
                />
              )}
            </div>
          )}
          {showThread && current && isMobile ? (
            // Portal no <body>: a animação de entrada do layout usa transform e prenderia o "fixed".
            createPortal(
              <Thread
                key={current.phone}
                conversation={current}
                client={clientsByKey.get(phoneKey(current.phone))}
                courier={findCourierForPhone(couriers.data ?? [], current.phone)}
                canSend={canSend}
                provider={providerName}
                onBack={() => setSelected(null)}
                fullscreen
              />,
              document.body,
            )
          ) : showThread && current ? (
            <Thread
              key={current.phone}
              conversation={current}
              client={clientsByKey.get(phoneKey(current.phone))}
              courier={findCourierForPhone(couriers.data ?? [], current.phone)}
              canSend={canSend}
              provider={providerName}
              onBack={isMobile ? () => setSelected(null) : undefined}
            />
          ) : (
            !isMobile && (
              <div className="hidden md:flex items-center justify-center text-sm text-muted-foreground">
                Escolha uma conversa
              </div>
            )
          )}
        </div>
        )}
      </div>
    </MainLayout>
  );
}
