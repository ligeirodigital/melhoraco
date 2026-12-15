-- Pós-venda em 3 mensagens, contadas de quando o pedido entra em "Pós venda":
-- 1 dia: avaliação no Google · 3 dias: indicação com link próprio (/i/<código>) · 15 dias: foto.

alter table melhoraco.quotes add column if not exists postsale_step int not null default 0;
comment on column melhoraco.quotes.postsale_step is 'Pós-venda: 0 nada, 1 avaliação, 2 indicação, 3 foto (última enviada).';
-- Quem já recebeu a mensagem única antiga (foto + cupom) não recebe a sequência.
update melhoraco.quotes set postsale_step = 3 where postsale_sent_at is not null and postsale_step = 0;

alter table melhoraco.whatsapp_automation
  add column if not exists postsale_review_text text not null default
    E'Oi{nome}! Aqui é a Melhoraço 👋\nSeu número chegou certinho? 🙌\n\nSe gostou, deixa uma avaliação rapidinha no Google? Ajuda demais a gente ⭐\n{avaliacao}',
  add column if not exists postsale_referral_text text not null default
    E'Oi{nome}! 😊 Conhece alguém que também precisa de número de casa?\nManda esse link pra ele: quem vier por ele ganha 10% de desconto na primeira compra 🎁\n{link_indicacao}',
  add column if not exists postsale_photo_text text not null default
    E'Oi{nome}! Já faz uns dias que seu número tá na fachada 😄\nManda uma foto de como ficou? 📸 (se deixar, a gente posta 😉)';
update melhoraco.whatsapp_automation set review_url = 'https://g.page/r/Cb_TXLt5xwXaEBE/review'
where id = 1 and coalesce(review_url, '') = '';

-- Página de indicação (/i/<código>): só o primeiro nome de quem indicou e se o código vale.
create or replace function melhoraco.public_referral(p_code text) returns json
language sql stable security definer set search_path = melhoraco, public as $$
  select json_build_object(
    'code', r.referral_code,
    'first_name', initcap(split_part(trim(coalesce(c.name, '')), ' ', 1)),
    'discount_pct', coalesce(r.discount_pct, 10))
  from melhoraco.referrals r left join melhoraco.clients c on c.id = r.referrer_client_id
  where upper(r.referral_code) = upper(trim(p_code)) and r.status = 'ativo'
    and (r.expires_at is null or r.expires_at > now())
  limit 1;
$$;
revoke all on function melhoraco.public_referral(text) from public;
grant execute on function melhoraco.public_referral(text) to anon, authenticated;
