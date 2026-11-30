-- Fila inicial: orçamentos pendentes dos últimos 60 dias (mais recentes primeiro) e pedidos aprovados sem pagamento.
with q as (
  select q.id, c.name, regexp_replace(coalesce(c.phone,''),'[^0-9]','','g') d, q.status, q.created_at,
    (select sum(coalesce(qi.quantity,1)*coalesce(qi.unit_price,0) - coalesce(qi.quantity,1)*coalesce(qi.unit_discount,0)) from melhoraco.quote_items qi where qi.quote_id=q.id)
      + case when coalesce(q.installation_required,false) then coalesce(q.installation_value,0) else 0 end
      + case when coalesce(q.delivery_required,false) then coalesce(q.delivery_value,0) else 0 end
      - case when coalesce(q.discount_type,'fixed')='fixed' then coalesce(q.discount_amount,0) else 0 end as total
  from melhoraco.quotes q join melhoraco.clients c on c.id=q.client_id
  where q.created_at > now()-interval '60 days' and q.source <> 'whatsapp'
    and (q.status='pendente' or (q.status='aprovado' and q.payment_status<>'paid' and not exists(select 1 from melhoraco.quote_payments p where p.quote_id=q.id)))
)
insert into melhoraco.whatsapp_outreach (kind, quote_id, contact_phone, contact_name, total, priority)
select case when status='aprovado' then 'cobranca' else 'recuperacao' end, id,
  case when d like '55%' and length(d) >= 12 then d else '55' || d end, name, nullif(total, 0),
  case when status='aprovado' then 100 else 0 end
from q where length(d) >= 10
on conflict (quote_id, kind) do nothing;
