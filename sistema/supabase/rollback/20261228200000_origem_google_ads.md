# Rollback — 20261228200000_origem_google_ads

Snapshot antes (28/12/2026): 1 pedido com attr_channel = 'Google Ads' e lead_origin = 'WhatsApp' (criado em 21/12/2026, R$ 502).

1. Função antiga (sem o bloco do Google):

```sql
create or replace function melhoraco.tg_quote_attribution()
 returns trigger language plpgsql security definer set search_path to 'melhoraco', 'public'
as $function$
begin
  if (new.status = 'aprovado' or new.payment_status = 'paid')
     and (tg_op = 'INSERT' or new.attr_method is null or new.attr_method in ('sem_evidencia', 'origem_registrada')
          or old.client_id is distinct from new.client_id
          or old.status is distinct from new.status or old.payment_status is distinct from new.payment_status) then
    new := melhoraco.apply_attribution(new);
  end if;
  return new;
end $function$;
```

2. Dado (opcional): `update melhoraco.quotes set lead_origin = 'WhatsApp' where attr_channel = 'Google Ads' and lead_origin = 'Google Ads' and created_at::date = '2026-12-21';`
