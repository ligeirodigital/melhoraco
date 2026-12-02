-- Item 5: prévia da fachada. Depois do orçamento automático, o robô manda uma foto com o número em inox.
alter table melhoraco.whatsapp_automation
  add column if not exists preview_enabled boolean not null default true,
  add column if not exists preview_text text not null default
    'Fiz uma prévia de como fica o *{numero}* em inox espelhado de {tamanho} cm 😉 (imagem ilustrativa)';
