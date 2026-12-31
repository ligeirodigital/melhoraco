# Rollback 20261231200000_data_pagamento_retroativo

Só a função muda; nenhum dado é alterado pela migração. Para voltar:

```sql
create or replace function melhoraco.tg_quote_payments_settle()
returns trigger language plpgsql security definer set search_path = melhoraco, public as $$
declare v_total numeric; v_received numeric;
begin
  v_total := melhoraco.quote_total(new.quote_id);
  v_received := melhoraco.quote_received(new.quote_id);
  if v_total > 0 and v_received >= v_total - 0.009 then
    update melhoraco.quotes set payment_status = 'paid', payment_amount = v_total,
      payment_date = now(), status = 'aprovado',
      approved_at = coalesce(approved_at, now()), updated_at = now()
    where id = new.quote_id and coalesce(payment_status, '') <> 'paid';
  end if;
  return null;
end $$;
```

Correção manual de dados feita junto (com ok do Thiago, 31/12): pedido
f3303d9e (Vanuzia Rodrigues) payment_date 2026-12-30 14:10:42.167106+00 →
2026-11-30 15:00:00+00.
