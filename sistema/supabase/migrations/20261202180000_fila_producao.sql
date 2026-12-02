-- Item 12: fila de produção. Baixa em lote de pedidos pagos antigos que ficaram sem etapa (já entregues),
-- sem mandar aviso de "em produção"/"entregue" ao cliente.
create or replace function melhoraco.production_close_old(p_ids uuid[])
returns integer
language plpgsql
security definer
set search_path to 'melhoraco', 'public'
as $$
declare
  n integer;
begin
  if not melhoraco.is_admin() then raise exception 'sem permissão'; end if;
  -- Marca os avisos como pulados antes: o gatilho de etapa não enfileira de novo (unique quote_id+event).
  insert into melhoraco.whatsapp_status_queue (quote_id, event, status, error)
  select q.id, e.event, 'pulada', 'baixa em lote (pedido antigo)'
  from melhoraco.quotes q cross join (values ('production'), ('delivered')) as e(event)
  where q.id = any(p_ids) and q.payment_status = 'paid' and coalesce(q.stage, 'pendente') <> 'entregue'
  on conflict do nothing;
  update melhoraco.quotes set stage = 'entregue', updated_at = now()
  where id = any(p_ids) and payment_status = 'paid' and coalesce(stage, 'pendente') <> 'entregue';
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function melhoraco.production_close_old(uuid[]) from public, anon;
grant execute on function melhoraco.production_close_old(uuid[]) to authenticated;
