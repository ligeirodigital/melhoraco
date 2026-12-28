-- Pedido que a atribuição liga a um clique do Google (attr_channel = 'Google Ads', com gclid)
-- passa a ter lead_origin = 'Google Ads' em vez de 'WhatsApp'. Antes, o relatório semanal e o
-- custo por venda (que leem lead_origin) contavam a venda de R$ 502 de 21/12 como "sem anúncio".
-- Só troca origem vazia ou 'WhatsApp'; origem escolhida à mão (Indicação, Meta Ads...) fica.
-- Rollback: sistema/supabase/rollback/20261228200000_origem_google_ads.md

create or replace function melhoraco.tg_quote_attribution()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'melhoraco', 'public'
as $function$
begin
  if (new.status = 'aprovado' or new.payment_status = 'paid')
     and (tg_op = 'INSERT' or new.attr_method is null or new.attr_method in ('sem_evidencia', 'origem_registrada')
          or old.client_id is distinct from new.client_id
          or old.status is distinct from new.status or old.payment_status is distinct from new.payment_status) then
    new := melhoraco.apply_attribution(new);
  end if;
  if new.attr_channel = 'Google Ads' and coalesce(new.lead_origin, '') in ('', 'WhatsApp') then
    new.lead_origin := 'Google Ads';
  end if;
  return new;
end $function$;

-- Pedidos já atribuídos ao Google (hoje: 1, de 21/12/2026).
update melhoraco.quotes
   set lead_origin = 'Google Ads'
 where attr_channel = 'Google Ads' and coalesce(lead_origin, '') in ('', 'WhatsApp');
