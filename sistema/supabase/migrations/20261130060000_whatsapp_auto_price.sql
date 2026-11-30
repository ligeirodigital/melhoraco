-- Orçamento na hora: quando o lead responde a abertura com o número da casa,
-- o robô calcula e manda a mensagem "Seu orçamento Melhoraço" (15cm inox, como no /interno).
alter table melhoraco.whatsapp_automation
  add column if not exists auto_price_enabled boolean not null default true,
  add column if not exists price_quote_text text not null default
'Seu orçamento Melhoraço ✅

Casa {numero} · {digitos} dígitos · 15cm inox

De {de} ➜ por *{total}*
Você economiza {economia} 🔥
💳 ou 3x de {parcela} sem juros no cartão

🚚 Entrega GRÁTIS em Fortaleza pagando no pedido
⏱️ Chega em 24 horas
⏳ Preço promocional por tempo limitado

Prefere Pix ou cartão?';
