// Regras do quadro Kanban do CRM (puras, testáveis).

export const STAGES = {
  contato: "Em contato",
  orcamento: "Orçamento enviado",
  pago: "Pagou, aguardando envio",
  entrega: "Vai pagar na entrega",
  posVenda: "Pós venda",
  perdido: "Perdido",
} as const;

export interface BoardQuote {
  status: string | null;
  payment_status: string | null;
  stage: string | null;
  pipeline_stage_id: string | null;
  quote_items?: unknown[] | null;
}

/**
 * Coluna do cartão: a etapa gravada; sem etapa, uma sugestão pelo estado do orçamento
 * (sem gravar nada — só passa a valer quando alguém arrasta ou o robô move).
 */
export function columnFor(q: BoardQuote, stageIdByName: Record<string, string>): string | undefined {
  if (q.pipeline_stage_id) return q.pipeline_stage_id;
  const name =
    q.status === "recusado" ? STAGES.perdido
      : q.stage === "entregue" || q.stage === "finalizado" ? STAGES.posVenda
        : q.payment_status === "paid" ? STAGES.pago
          : q.status === "aprovado" ? STAGES.entrega
            : (q.quote_items?.length ?? 0) > 0 ? STAGES.orcamento
              : STAGES.contato;
  return stageIdByName[name];
}

/** Cartões que aparecem no quadro: abertos de qualquer idade e fechados/perdidos dos últimos 30 dias. */
export function isOnBoard(q: BoardQuote & { updated_at?: string | null; created_at: string }, now = Date.now()): boolean {
  const last = new Date(q.updated_at ?? q.created_at).getTime();
  const recent = now - last < 30 * 86_400_000;
  const closed = q.status === "recusado" || q.stage === "entregue" || q.stage === "finalizado";
  return closed ? recent : now - new Date(q.created_at).getTime() < 120 * 86_400_000;
}

/** Dias parado na etapa (pela última atualização). */
export function daysIdle(updatedAt: string | null | undefined, createdAt: string, now = Date.now()): number {
  return Math.max(0, Math.floor((now - new Date(updatedAt ?? createdAt).getTime()) / 86_400_000));
}
