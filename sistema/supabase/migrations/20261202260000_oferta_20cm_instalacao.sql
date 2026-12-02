-- Item 9: orçamento do robô já oferece 20cm e instalação com preço; o cliente escolhe respondendo.
alter table melhoraco.whatsapp_automation
  add column if not exists install_quote_text text not null default
    E'Seu orçamento Melhoraço ✅\n\nNúmeros: {numeros}\nInstalação: {instalacao} 🔧\nTotal: por *{total}*\n💳 ou 3x de {parcela} sem juros no cartão\n\nA gente instala no local, em Fortaleza.\n\nPrefere Pix ou cartão?';

-- As duas opções entram antes da pergunta final dos orçamentos (só se ainda não estiverem lá).
update melhoraco.whatsapp_automation set
  price_quote_text = replace(price_quote_text, E'\n\nPrefere Pix ou cartão?',
    E'\n\n📏 Mais destaque em 20cm: {total_20} (sob medida, 7 dias úteis) → responda *20cm*\n🔧 Com instalação no local: {total_instalacao} → responda *com instalação*\n\nPrefere Pix ou cartão?')
where id = 1 and position('{total_20}' in price_quote_text) = 0;

update melhoraco.whatsapp_automation set
  size_quote_text = replace(size_quote_text, E'\n\nPrefere Pix ou cartão?',
    E'\n🔧 Com instalação no local: {total_instalacao} → responda *com instalação*\n\nPrefere Pix ou cartão?')
where id = 1 and position('{total_instalacao}' in size_quote_text) = 0;
