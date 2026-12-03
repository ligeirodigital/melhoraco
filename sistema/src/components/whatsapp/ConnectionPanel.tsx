import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNowStrict } from "date-fns";
import { ptBR } from "date-fns/locale";
import { CheckCircle2, KeyRound, Loader2, QrCode, RefreshCw, RotateCcw, WifiOff } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase, functionUrl, SUPABASE_PUBLISHABLE_KEY } from "@/integrations/supabase/client";
import { toErrorMessage } from "@/lib/reportError";

export interface ConnectionStatus {
  state: "open" | "connecting" | "close" | "missing" | "unknown" | string;
  number?: string | null;
  profileName?: string | null;
  disconnectedAt?: string | null;
  disconnectionCode?: number | null;
  lastMessageAt?: string | null;
  /** false quando o vigia percebeu que, mesmo "conectado", nada está chegando. */
  receiving?: boolean;
  watchdog?: { status: string; reason: string | null; since: string | null } | null;
  error?: string;
}

/** Conectado e recebendo de verdade (o estado "open" sozinho não garante). */
export const isHealthy = (s?: ConnectionStatus | null) => s?.state === "open" && s.receiving !== false;

/** Chama a função de conexão do WhatsApp (só admin). */
export async function whatsappConnection<T = Record<string, unknown>>(action: string, extra: Record<string, unknown> = {}): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error("Faça login novamente");
  const res = await fetch(functionUrl("whatsapp-connection"), {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify({ action, ...extra }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out?.error ?? `Erro ${res.status}`);
  return out as T;
}

export function useWhatsappConnection(enabled: boolean) {
  return useQuery({
    queryKey: ["whatsapp-connection"],
    queryFn: () => whatsappConnection<ConnectionStatus>("status"),
    enabled,
    refetchInterval: (q) => (isHealthy(q.state.data) ? 60_000 : 10_000),
    retry: 1,
  });
}

const ago = (iso?: string | null) => (iso ? formatDistanceToNowStrict(new Date(iso), { addSuffix: true, locale: ptBR }) : null);

/** Aba "Conexão": status do WhatsApp da loja e reconexão por QR code ou código de telefone. */
export function ConnectionPanel() {
  const qc = useQueryClient();
  const status = useWhatsappConnection(true);
  const connected = isHealthy(status.data);
  const zombie = status.data?.state === "open" && status.data.receiving === false;
  const [qr, setQr] = useState<string | null>(null);
  const [qrWaiting, setQrWaiting] = useState(false);
  const [pairing, setPairing] = useState<string | null>(null);
  const [number, setNumber] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (status.data?.number && !number) setNumber(status.data.number);
  }, [status.data?.number, number]);

  const loadQr = useCallback(async () => {
    try {
      const out = await whatsappConnection<{ qr?: string | null; waiting?: boolean; connected?: boolean }>("qr");
      if (out.connected) {
        setQr(null);
        qc.invalidateQueries({ queryKey: ["whatsapp-connection"] });
        return;
      }
      setQr(out.qr ?? null);
      setQrWaiting(!!out.waiting);
    } catch (e) {
      setQrWaiting(true);
      console.error("qr", e);
    }
  }, [qc]);

  // Desconectado: busca o QR e renova a cada 20s (o WhatsApp troca o código a cada ~20–40s).
  useEffect(() => {
    if (!status.data || connected || zombie) {
      setQr(null);
      if (connected) setPairing(null);
      return;
    }
    if (pairing) return; // código de telefone na tela: pedir QR de novo poderia invalidar o código
    loadQr();
    const id = setInterval(loadQr, 20_000);
    return () => clearInterval(id);
  }, [status.data, connected, zombie, pairing, loadQr]);

  const run = async (action: string, label: string, extra?: Record<string, unknown>) => {
    setBusy(action);
    try {
      const out = await whatsappConnection<{ code?: string | null; qr?: string | null }>(action, extra);
      if (action === "code") {
        if (out.code) setPairing(out.code);
        else toast.error("O servidor não gerou o código. Tente o QR code ou \"Recriar conexão\".");
      } else {
        toast.success(label);
        if (out.qr) setQr(out.qr);
        if (out.code) setPairing(out.code);
        setTimeout(loadQr, 4000);
      }
      qc.invalidateQueries({ queryKey: ["whatsapp-connection"] });
    } catch (e) {
      toast.error(toErrorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const reset = () => {
    if (!window.confirm("Recriar a conexão apaga a sessão atual do WhatsApp no servidor e gera um código novo. O histórico de conversas do sistema não se perde. Continuar?")) return;
    run("reset", "Conexão recriada. Digite o código no WhatsApp ou leia o QR.", { number });
  };

  if (status.isLoading) {
    return <div className="p-8 flex items-center gap-2 text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Verificando a conexão…</div>;
  }
  if (status.error) {
    return <div className="p-8 text-sm text-red-600">Não consegui consultar a conexão: {toErrorMessage(status.error)}</div>;
  }
  const s = status.data!;

  return (
    <div className="p-4 md:p-8 space-y-6 max-w-3xl">
      <section className={`rounded-2xl border p-5 flex items-start gap-4 ${connected ? "bg-emerald-50 border-emerald-200" : "bg-amber-50 border-amber-200"}`}>
        {connected ? <CheckCircle2 className="w-8 h-8 text-emerald-600 shrink-0" /> : <WifiOff className="w-8 h-8 text-amber-600 shrink-0" />}
        <div className="space-y-1 text-sm">
          <p className="text-lg font-black">{connected ? "WhatsApp conectado" : zombie ? "Conectado, mas sem receber mensagens" : s.state === "connecting" ? "WhatsApp desconectado (tentando reconectar)" : "WhatsApp desconectado"}</p>
          {zombie && <p className="text-amber-800">{s.watchdog?.reason ? `${s.watchdog.reason}. ` : ""}O robô está parado. Toque em <strong>Recriar conexão</strong> e digite o código no celular.</p>}
          {s.number && <p>Número: <strong>{s.number}</strong>{s.profileName ? ` · ${s.profileName}` : ""}</p>}
          {s.lastMessageAt && <p className="text-muted-foreground">Última mensagem recebida {ago(s.lastMessageAt)}</p>}
          {!connected && s.disconnectedAt && <p className="text-muted-foreground">Caiu {ago(s.disconnectedAt)}{s.disconnectionCode === 401 ? " (o WhatsApp encerrou a sessão)" : ""}</p>}
          {s.error && <p className="text-red-600">{s.error}</p>}
        </div>
      </section>

      {!connected && (
        <section className="rounded-2xl border bg-white p-5 space-y-4">
          <h2 className="font-black flex items-center gap-2"><QrCode className="w-5 h-5" /> Reconectar</h2>
          <ol className="text-sm text-muted-foreground list-decimal pl-5 space-y-1">
            <li>No celular da loja, abra o WhatsApp → <strong>Dispositivos conectados</strong> → <strong>Conectar um aparelho</strong>.</li>
            <li>Leia o QR code abaixo (ele se renova sozinho), ou use o código por telefone.</li>
          </ol>
          <div className="flex flex-col sm:flex-row gap-6 items-start">
            <div className="w-64 h-64 rounded-xl border bg-slate-50 grid place-items-center shrink-0">
              {qr ? <img src={qr} alt="QR code para conectar o WhatsApp" className="w-full h-full p-2" />
                : <div className="text-center text-xs text-muted-foreground p-4 space-y-2">
                    <Loader2 className="w-5 h-5 animate-spin mx-auto" />
                    <p>{qrWaiting ? "Esperando o servidor gerar o QR… Se demorar mais de 1 minuto, toque em \"Recriar conexão\"." : "Gerando QR code…"}</p>
                  </div>}
            </div>
            <div className="space-y-3 text-sm flex-1">
              <p className="font-bold flex items-center gap-2"><KeyRound className="w-4 h-4" /> Sem como escanear?</p>
              <p className="text-muted-foreground">Gere um código e digite no celular em Conectar um aparelho → <strong>Conectar com número de telefone</strong>.</p>
              <div className="flex gap-2">
                <Input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="5585999998888" inputMode="numeric" />
                <Button variant="outline" disabled={!!busy} onClick={() => run("code", "", { number })}>
                  {busy === "code" ? <Loader2 className="w-4 h-4 animate-spin" /> : "Gerar código"}
                </Button>
              </div>
              {pairing && <p className="text-2xl font-black tracking-[0.3em] tabular-nums">{pairing}</p>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2 pt-2 border-t">
            <Button variant="outline" size="sm" disabled={!!busy} onClick={loadQr}><RefreshCw className="w-4 h-4 mr-1" /> Novo QR</Button>
            <Button variant="outline" size="sm" disabled={!!busy} onClick={() => run("restart", "Reiniciando a conexão…")}>
              {busy === "restart" ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : <RotateCcw className="w-4 h-4 mr-1" />} Reiniciar
            </Button>
            <Button variant="outline" size="sm" className="text-red-600" disabled={!!busy} onClick={reset}>
              {busy === "reset" ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : null} Recriar conexão
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">Use "Recriar conexão" quando ficar em "tentando reconectar" e o QR não aparecer.</p>
        </section>
      )}

      {connected && (
        <details className="rounded-2xl border bg-white p-5 text-sm">
          <summary className="font-bold cursor-pointer">Aparece conectado, mas as mensagens não estão chegando?</summary>
          <div className="pt-3 space-y-3">
            <p className="text-muted-foreground">Primeiro toque em <strong>Reiniciar</strong> e espere 1 minuto. Se continuar sem chegar mensagem, remova o aparelho antigo em WhatsApp → Dispositivos conectados e toque em <strong>Recriar conexão</strong>: o código para digitar no celular aparece nesta tela.</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" disabled={!!busy} onClick={() => run("restart", "Reiniciando a conexão…")}>
                {busy === "restart" ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : <RotateCcw className="w-4 h-4 mr-1" />} Reiniciar
              </Button>
              <Button variant="outline" size="sm" className="text-red-600" disabled={!!busy} onClick={reset}>
                {busy === "reset" ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : null} Recriar conexão
              </Button>
            </div>
          </div>
        </details>
      )}
    </div>
  );
}
