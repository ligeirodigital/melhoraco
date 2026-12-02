-- Item 8: comprovante de Pix pela foto. A IA lê; o atendente confirma (nunca automático).
insert into storage.buckets (id, name, public) values ('comprovantes-pix', 'comprovantes-pix', false) on conflict (id) do nothing;
drop policy if exists "melhoraco equipe le comprovantes pix" on storage.objects;
create policy "melhoraco equipe le comprovantes pix" on storage.objects for select to authenticated
  using (bucket_id = 'comprovantes-pix' and (melhoraco.is_admin() or melhoraco.is_order_editor()));

create table if not exists melhoraco.pix_receipts (
  id uuid primary key default gen_random_uuid(),
  quote_id uuid not null references melhoraco.quotes(id) on delete cascade,
  contact_phone text not null,
  wa_message_id text unique,
  storage_path text,
  expected_total numeric,
  amount numeric,
  paid_at_text text,
  payer text,
  receiver text,
  receiver_key text,
  txid text,
  bank text,
  matches_total boolean,
  matches_receiver boolean,
  status text not null default 'pendente' check (status in ('pendente', 'confirmado', 'recusado')),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists pix_receipts_pending on melhoraco.pix_receipts (created_at) where status = 'pendente';
alter table melhoraco.pix_receipts enable row level security;
drop policy if exists "equipe le comprovantes" on melhoraco.pix_receipts;
create policy "equipe le comprovantes" on melhoraco.pix_receipts for select to authenticated
  using (melhoraco.is_admin() or melhoraco.is_order_editor());

alter table melhoraco.whatsapp_automation
  add column if not exists pix_receipt_enabled boolean not null default true,
  add column if not exists pix_receipt_reply_text text not null default
    'Recebi o comprovante ✅ Vou conferir e já te confirmo por aqui.';

-- Confirmar (marca o pedido como pago pelo Pix) ou recusar o comprovante.
create or replace function melhoraco.decide_pix_receipt(p_id uuid, p_ok boolean)
returns text
language plpgsql
security definer
set search_path to 'melhoraco', 'public'
as $$
declare
  r melhoraco.pix_receipts;
begin
  if not (melhoraco.is_admin() or melhoraco.is_order_editor()) then raise exception 'sem permissão'; end if;
  select * into r from melhoraco.pix_receipts where id = p_id for update;
  if r.id is null then raise exception 'comprovante não encontrado'; end if;
  if r.status <> 'pendente' then return r.status; end if;
  if p_ok then
    update melhoraco.quotes set
      payment_status = 'paid', payment_date = coalesce(payment_date, now()), status = 'aprovado',
      approved_at = coalesce(approved_at, now()), payment_method = 'pix', confirmed_source = 'manual',
      payment_amount = coalesce(r.amount, melhoraco.quote_total(id)), updated_at = now()
    where id = r.quote_id and coalesce(payment_status, '') <> 'paid';
    insert into melhoraco.payment_events (quote_id, event, source, payload)
    values (r.quote_id, 'payment_confirmed', 'pix_receipt', jsonb_build_object('receipt_id', r.id, 'amount', r.amount, 'by', auth.uid()));
  end if;
  update melhoraco.pix_receipts set status = case when p_ok then 'confirmado' else 'recusado' end,
    decided_by = auth.uid(), decided_at = now() where id = p_id;
  return case when p_ok then 'confirmado' else 'recusado' end;
end;
$$;
revoke all on function melhoraco.decide_pix_receipt(uuid, boolean) from public, anon;
grant execute on function melhoraco.decide_pix_receipt(uuid, boolean) to authenticated;
