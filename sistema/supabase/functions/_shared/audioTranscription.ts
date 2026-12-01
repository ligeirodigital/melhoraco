// Transcrição de áudio do WhatsApp: baixa o áudio pela Evolution API e transcreve no Groq (Whisper,
// plano gratuito). Sem a chave app_secrets.groq_api_key, não faz nada (o robô pede o número por escrito).
// deno-lint-ignore-file no-explicit-any
/* eslint-disable @typescript-eslint/no-explicit-any -- cliente postgres.js sem tipos aqui */
import { appSecret } from "./evolutionSend.ts";

const GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions";

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/^data:[^,]+,/, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Texto do áudio, ou null se não houver chave, o áudio for longo demais ou algo falhar.
 * `waMessage` é a mensagem como veio no webhook ({ key, message }). A Evolution não guarda as mensagens
 * (DATABASE_SAVE_DATA_NEW_MESSAGE desligado), então só o id não basta: ela responde "Message not found".
 */
export async function transcribeWhatsAppAudio(sql: any, waMessage: { key: unknown; message: unknown }, seconds?: number | null): Promise<string | null> {
  const groqKey = await appSecret(sql, "groq_api_key");
  if (!groqKey) return null;
  if (seconds && seconds > 180) return null; // áudio de mais de 3 min: atendente escuta
  const [base, apiKey, instance] = await Promise.all([
    appSecret(sql, "evolution_url"),
    appSecret(sql, "evolution_api_key"),
    appSecret(sql, "evolution_instance"),
  ]);
  if (!base || !apiKey || !instance) return null;
  try {
    const media = await fetch(`${base.replace(/\/+$/, "")}/chat/getBase64FromMediaMessage/${encodeURIComponent(instance)}`, {
      method: "POST",
      headers: { apikey: apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ message: { key: waMessage.key, message: waMessage.message }, convertToMp4: false }),
    });
    const m = await media.json().catch(() => ({}));
    if (!media.ok || !m?.base64) {
      console.error("audio-download", media.status, m?.message);
      return null;
    }
    const mime = String(m.mimetype || "audio/ogg").split(";")[0];
    const ext = mime.includes("mpeg") ? "mp3" : mime.includes("mp4") ? "m4a" : "ogg";
    const form = new FormData();
    form.append("file", new Blob([base64ToBytes(m.base64)], { type: mime }), `audio.${ext}`);
    form.append("model", "whisper-large-v3-turbo");
    form.append("language", "pt");
    form.append("temperature", "0");
    form.append("response_format", "json");
    const res = await fetch(GROQ_URL, { method: "POST", headers: { Authorization: `Bearer ${groqKey}` }, body: form });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error("audio-groq", res.status, out?.error?.message);
      return null;
    }
    const text = String(out?.text ?? "").trim();
    return text || null;
  } catch (e) {
    console.error("audio-transcribe", e);
    return null;
  }
}
