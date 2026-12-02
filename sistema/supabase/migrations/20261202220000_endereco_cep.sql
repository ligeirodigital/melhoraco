-- Item 7: endereço pelo CEP depois do fechamento.
alter table melhoraco.whatsapp_automation
  add column if not exists address_enabled boolean not null default true,
  add column if not exists address_reply_text text not null default
    E'Anotei o endereço 📍\n{endereco}\n\nSó me confirma o *número da casa* e um *ponto de referência*, por favor 🙏',
  add column if not exists address_done_text text not null default
    'Perfeito, anotado ✅ Qualquer novidade do seu pedido eu te aviso por aqui.';
alter table melhoraco.whatsapp_leads
  add column if not exists address_asked_at timestamptz,
  add column if not exists address_done_at timestamptz;
