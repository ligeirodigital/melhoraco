import { describe, expect, it } from "vitest";
import {
  adInfo,
  currentSequence,
  dueStep,
  fillVars,
  quoteValues,
  withoutPhotoLine,
  parseHouseNumber,
  fillQuoteTemplate,
  brlShort,
  renderOutreach,
  renderPostsale,
  withUpsell,
  referralCandidates,
  referralLine,
  renderSiteFollowup,
  desiredNumberFromNotes,
  withinOutreachHours,
  matchFaq,
  fillFaqAnswer,
  detectPayChoice,
  renderHousesQuote,
  digitItems,
  brlToNumber,
  fillTemplate,
  firstName,
  isStopRequest,
  leadReactivation,
  matchesKeywords,
  withinSendingHours,
  parseSizedHouse,
  quotePageUrl,
  withCheckoutLink,
  houseNumberInSentence,
  renderSizeQuote,
  renderDeposit,
  parseAiAnswer,
} from "../../supabase/functions/_shared/whatsappAutomation";

const settings = { followup1_hours: 24, followup2_hours: 48 };
const open = { followup1_at: null, followup2_at: null, stopped_at: null };
const now = new Date("2026-12-02T15:00:00Z"); // quarta, 12h em Fortaleza
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();

describe("firstName / fillTemplate", () => {
  it("usa só o primeiro nome quando parece nome de pessoa", () => {
    expect(firstName("maria das graças")).toBe("Maria");
    expect(firstName("🔥 Loja")).toBe("");
    expect(firstName("J")).toBe("");
    expect(firstName(null)).toBe("");
  });
  it("encaixa o nome ou some com ele", () => {
    expect(fillTemplate("Oi{nome}! Tudo bem?", "Ana")).toBe("Oi Ana! Tudo bem?");
    expect(fillTemplate("Oi{nome}! Tudo bem?", "")).toBe("Oi! Tudo bem?");
    expect(fillTemplate("Oi{nome}, tudo bem?", "")).toBe("Oi, tudo bem?");
  });
});

describe("detecção de lead", () => {
  it("reconhece anúncio de clique para WhatsApp", () => {
    const raw = { message: { extendedTextMessage: { text: "oi", contextInfo: { externalAdReply: { title: "Números de inox", sourceId: "123" } } } } };
    expect(adInfo(raw)).toMatchObject({ title: "Números de inox", sourceId: "123" });
    expect(adInfo({ message: { conversation: "oi" }, contextInfo: { conversionSource: "FB_Ads" } })).toMatchObject({ conversionSource: "FB_Ads" });
    expect(adInfo({ message: { conversation: "oi" } })).toBeNull();
  });
  it("casa palavras de interesse sem acento e sem caixa", () => {
    const kw = "interesse, preço, número";
    expect(matchesKeywords("Olá! Tenho INTERESSE e queria mais informações", kw)).toBe(true);
    expect(matchesKeywords("qual o preco?", kw)).toBe(true);
    expect(matchesKeywords("bom dia, tudo bem?", kw)).toBe(false);
  });
  it("entende pedido para parar", () => {
    expect(isStopRequest("Parar")).toBe(true);
    expect(isStopRequest("não tenho interesse")).toBe(true);
    expect(isStopRequest("quero o de 20cm")).toBe(false);
  });
});

const cfg = { a1_minutes: 30, a3_hours: 48, b1_minutes: 60, b3_hours: 48 };
const fresh = { followup_seq: null, followup_step: 0, followup_last_at: null, stopped_at: null } as const;

describe("sequências do roteiro", () => {
  it("abertura sem resposta: 1ª mensagem 30 min depois", () => {
    const f = { lastIn: hoursAgo(1), firstOut: hoursAgo(0.9), lastOut: hoursAgo(0.9), quoteSentAt: null };
    expect(currentSequence(f)).toBe("abertura");
    expect(dueStep(fresh, f, cfg, now)).toEqual({ seq: "abertura", step: 1 });
    expect(dueStep(fresh, { ...f, lastOut: hoursAgo(0.2) }, cfg, now)).toBeNull();
  });
  it("2ª no dia seguinte a partir das 9h, 3ª 48h depois", () => {
    const f = { lastIn: hoursAgo(80), firstOut: hoursAgo(79), lastOut: hoursAgo(20), quoteSentAt: null };
    const s1 = { followup_seq: "abertura", followup_step: 1, followup_last_at: hoursAgo(20), stopped_at: null } as const;
    expect(dueStep(s1, f, cfg, now)).toEqual({ seq: "abertura", step: 2 });
    const sameDay = { ...s1, followup_last_at: hoursAgo(2) };
    expect(dueStep(sameDay, { ...f, lastOut: hoursAgo(2) }, cfg, now)).toBeNull();
    const s2 = { ...s1, followup_step: 2, followup_last_at: hoursAgo(49) };
    expect(dueStep(s2, { ...f, lastOut: hoursAgo(49) }, cfg, now)).toEqual({ seq: "abertura", step: 3 });
    expect(dueStep({ ...s2, followup_step: 3 }, f, cfg, now)).toBeNull();
  });
  it("orçamento enviado e cliente sumiu: sequência B, 1h depois", () => {
    const f = { lastIn: hoursAgo(3), firstOut: hoursAgo(5), lastOut: hoursAgo(2), quoteSentAt: hoursAgo(2) };
    expect(currentSequence(f)).toBe("orcamento");
    expect(dueStep(fresh, f, cfg, now)).toEqual({ seq: "orcamento", step: 1 });
  });
  it("cliente respondeu: nada automático e o roteiro recomeça depois", () => {
    expect(currentSequence({ lastIn: hoursAgo(1), firstOut: hoursAgo(5), lastOut: hoursAgo(2), quoteSentAt: null })).toBeNull();
    const s1 = { followup_seq: "abertura", followup_step: 2, followup_last_at: hoursAgo(10), stopped_at: null } as const;
    const f = { lastIn: hoursAgo(5), firstOut: hoursAgo(30), lastOut: hoursAgo(4), quoteSentAt: hoursAgo(4) };
    expect(dueStep(s1, f, cfg, now)).toEqual({ seq: "orcamento", step: 1 });
  });
  it("conversa fora do roteiro fica com o atendente", () => {
    expect(currentSequence({ lastIn: hoursAgo(5), firstOut: hoursAgo(10), lastOut: hoursAgo(4), quoteSentAt: null })).toBeNull();
  });
  it("respeita o horário comercial de Fortaleza", () => {
    expect(withinSendingHours(now)).toBe(true);
    expect(withinSendingHours(new Date("2026-12-02T02:00:00Z"))).toBe(false); // 23h
    expect(withinSendingHours(new Date("2026-12-06T15:00:00Z"))).toBe(false); // domingo
  });
});

describe("valores do orçamento", () => {
  const quote = `Seu orçamento Melhoraço ✅

Casa 245 · 3 dígitos · 15cm inox

De R$270 ➜ por *R$177*
Você economiza R$93 🔥
💳 ou 3x de R$59 sem juros no cartão`;
  it("lê total, economia e parcela da mensagem copiada do /interno", () => {
    expect(quoteValues(quote)).toEqual({ total: "R$177", economia: "R$93", parcela: "R$59" });
  });
  it("não manda mensagem com valor faltando", () => {
    expect(fillVars("por {total} ({economia})", { total: "R$177", economia: "R$93" })).toBe("por R$177 (R$93)");
    expect(fillVars("por {total}", {})).toBeNull();
  });
  it("sem foto, tira a linha que aponta para ela", () => {
    expect(withoutPhotoLine("Bom dia! Olha 👆\n\nPronta entrega.\nQual o número?")).toBe("Pronta entrega.\nQual o número?");
  });
});

describe("orçamento na hora", () => {
  it("entende o número da casa em respostas curtas", () => {
    expect(parseHouseNumber("7630")).toEqual({ numero: "7630", digitos: 4 });
    expect(parseHouseNumber("Casa 245")).toEqual({ numero: "245", digitos: 3 });
    expect(parseHouseNumber("nº 12a")).toEqual({ numero: "12A", digitos: 3 });
    expect(parseHouseNumber("é o 1500")).toEqual({ numero: "1500", digitos: 4 });
    expect(parseHouseNumber("245 15cm")).toEqual({ numero: "245", digitos: 3 });
  });
  it("deixa para o atendente o que não é só o número", () => {
    expect(parseHouseNumber("quanto fica 245 no de 20cm?")).toBeNull();
    expect(parseHouseNumber("245 e 1302")).toBeNull();
    expect(parseHouseNumber("tem preto?")).toBeNull();
    expect(parseHouseNumber("123456")).toBeNull();
    expect(parseHouseNumber("Rua das Flores 245, apto 3")).toBeNull();
  });
  it("monta a mensagem igual ao /interno", () => {
    const msg = fillQuoteTemplate("Casa {numero} · {digitos} dígitos\nDe {de} ➜ por *{total}*\nVocê economiza {economia} 🔥\n3x de {parcela}", "245", 3, 59, 90);
    expect(msg).toBe("Casa 245 · 3 dígitos\nDe R$270 ➜ por *R$177*\nVocê economiza R$93 🔥\n3x de R$59");
    expect(brlShort(236 / 3)).toBe("R$78,67");
    expect(brlShort(1080)).toBe("R$1.080");
    expect(quoteValues(msg.replace("Casa", "Seu orçamento Melhoraço\nCasa").replace("Você economiza", "Você economiza"))).toEqual({ total: "R$177", economia: "R$93", parcela: "R$59" });
  });
});

describe("recuperação de vendas", () => {
  it("monta a mensagem com nome e valor", () => {
    expect(renderOutreach("Oi{nome}! Garanta no preço promocional{total_frase}, em 3x.", "maria souza", 177)).toBe("Oi Maria! Garanta no preço promocional: *R$177*, em 3x.");
    expect(renderOutreach("Oi{nome}! Garanta no preço promocional{total_frase}, em 3x.", "", null)).toBe("Oi! Garanta no preço promocional, em 3x.");
  });
  it("não cobra sem valor", () => {
    expect(renderOutreach("Total: *{total}*", "Ana", null)).toBeNull();
    expect(renderOutreach("Total: *{total}*", "Ana", 59)).toBe("Total: *R$59*");
  });
  it("cobrança com link; sem link não manda", () => {
    expect(renderOutreach("Total: *{total}*\nPague: {link}", "Ana", 59, "https://x/pagar/abc")).toBe("Total: *R$59*\nPague: https://x/pagar/abc");
    expect(renderOutreach("Total: *{total}*\nPague: {link}", "Ana", 59, null)).toBeNull();
  });
  it("recuperação: linha do link só quando há link", () => {
    expect(renderOutreach("Oi{nome}!{link_frase}\n\nFecho?", "Ana", 59, "L")).toBe("Oi Ana!\nSe preferir, já garante por aqui (Pix ou cartão): L\n\nFecho?");
    expect(renderOutreach("Oi{nome}!{link_frase}\n\nFecho?", "Ana", 59, null)).toBe("Oi Ana!\n\nFecho?");
  });
  it("só de segunda a sábado, 9h–19h", () => {
    expect(withinOutreachHours(new Date("2026-12-01T12:30:00Z"))).toBe(true); // ter 9h30
    expect(withinOutreachHours(new Date("2026-12-01T11:30:00Z"))).toBe(false); // ter 8h30
    expect(withinOutreachHours(new Date("2026-12-01T22:00:00Z"))).toBe(false); // ter 19h
  });
});

describe("robô v2", () => {
  const faq = [
    { key: "entrega", label: "", keywords: "na entrega, quando chegar", answer: "Pode sim!" },
    { key: "caro", label: "", keywords: "caro, desconto", answer: "Entendo!" },
    { key: "instalacao", label: "", keywords: "instala", answer: "Números: {total}\nTotal: *{total_instalacao}* (3x de {parcela_instalacao})", answer_without_quote: "Instalamos sim!" },
    { key: "preto", label: "", keywords: "preto", answer: "Temos!", enabled: false },
  ];
  it("acha a dúvida do roteiro", () => {
    expect(matchFaq("Pagar na entrega", faq)?.key).toBe("entrega");
    expect(matchFaq("achei caro", faq)?.key).toBe("caro");
    expect(matchFaq("Vocês instalam?", faq)?.key).toBe("instalacao");
  });
  it("não confunde e não responde duas dúvidas juntas", () => {
    expect(matchFaq("Oi, sou a Carolina", faq)).toBeNull();
    expect(matchFaq("achei caro, e pago na entrega?", faq)).toBeNull();
    expect(matchFaq("tem preto?", faq)).toBeNull(); // desligada
  });
  it("preenche a instalação com o total do orçamento", () => {
    expect(fillFaqAnswer(faq[2], 177)).toBe("Números: R$177\nTotal: *R$277* (3x de R$92,33)");
    expect(fillFaqAnswer(faq[2], null)).toBe("Instalamos sim!");
  });
  it("entende a forma de pagamento", () => {
    expect(detectPayChoice("pix")).toBe("pix");
    expect(detectPayChoice("Pode ser no Pix")).toBe("pix");
    expect(detectPayChoice("cartão de crédito")).toBe("cartao");
    expect(detectPayChoice("parcelado")).toBe("cartao");
    expect(detectPayChoice("pix ou cartão?")).toBeNull();
    expect(detectPayChoice("bom dia")).toBeNull();
  });
  it("orçamento com mais de uma casa", () => {
    const tpl = "Casa {numero} · {digitos} dígitos · 15cm inox\n\nDe {de} ➜ por *{total}*\n{digitos} dígitos no total";
    expect(renderHousesQuote(tpl, ["245", "1302"], 59, 90)).toBe(
      "Casa 245 · 3 dígitos · 15cm inox\nCasa 1302 · 4 dígitos · 15cm inox\n\nDe R$630 ➜ por *R$413*\n7 dígitos no total",
    );
  });
  it("um item por casa, com o número inteiro", () => {
    expect(digitItems(["1100", "7"], "Números de inox 15 cm")).toEqual([
      { name: "Números de inox 15 cm (1100)", quantity: 4 },
      { name: "Números de inox 15 cm (7)", quantity: 1 },
    ]);
  });
});

describe("valores em reais", () => {
  it("lê o total da mensagem", () => {
    expect(brlToNumber("R$1.080")).toBe(1080);
    expect(brlToNumber("R$78,67")).toBe(78.67);
    expect(brlToNumber("R$236")).toBe(236);
    expect(brlToNumber(undefined)).toBeNull();
  });
});

describe("pós-venda e oferta de instalação", () => {
  const tpl = "Oi{nome}! Foto? 📸{avaliacao_frase}\n\nCódigo *{cupom}*";
  it("com avaliação e cupom", () => {
    const m = renderPostsale(tpl, "joão lima", "JOAO42", "https://g.page/r/x");
    expect(m).toContain("Oi João!");
    expect(m).toContain("avaliação no Google");
    expect(m).toContain("*JOAO42*");
  });
  it("sem link de avaliação, tira a frase; sem cupom, não manda", () => {
    expect(renderPostsale(tpl, "Ana", "ANA10", null)).toBe("Oi Ana! Foto? 📸\n\nCódigo *ANA10*");
    expect(renderPostsale(tpl, "Ana", null, null)).toBeNull();
  });
  it("instalação no fim do fechamento, ou nada", () => {
    expect(withUpsell("Fechado!", "🔧 Instalação +R$100")).toBe("Fechado!\n\n🔧 Instalação +R$100");
    expect(withUpsell("Fechado!", "  ")).toBe("Fechado!");
  });
});

describe("tamanhos, sinal e IA", () => {
  it("número com 20/30 cm", () => {
    expect(parseSizedHouse("7630 20cm")).toEqual({ numero: "7630", size: 20 });
    expect(parseSizedHouse("casa 245 de 30 cm")).toEqual({ numero: "245", size: 30 });
    expect(parseSizedHouse("7630")).toBeNull();
    expect(parseSizedHouse("866 15cm")).toEqual({ numero: "866", size: 15 });
    expect(parseSizedHouse("20cm e 30cm 12")).toBeNull();
  });
  it("orçamento sob medida", () => {
    expect(renderSizeQuote("Casa {numero} · {digitos} · {tamanho} · por *{total}* · 3x {parcela}", "245", 20, 120)).toBe("Casa 245 · 3 · 20cm · por *R$360* · 3x R$120");
  });
  it("sinal de 50%", () => {
    expect(renderDeposit("{sinal} + {restante}: {link}", 177, "L")).toBe("R$88,50 + R$88,50: L");
  });
  it("só usa resposta confiante da IA", () => {
    expect(parseAiAnswer('{"confiante": true, "resposta": "Sim, entregamos no Eusébio."}')).toBe("Sim, entregamos no Eusébio.");
    expect(parseAiAnswer('{"confiante": false, "resposta": "talvez"}')).toBeNull();
    expect(parseAiAnswer("sem json")).toBeNull();
  });
});

describe("indicação, pedido do site", () => {
  it("acha códigos de indicação na mensagem", () => {
    expect(referralCandidates("meu código é maria42")).toEqual(["MARIA42"]);
    expect(referralCandidates("JOAO37 e ANA10")).toEqual(["JOAO37", "ANA10"]);
    expect(referralCandidates("casa 7630")).toEqual([]);
    expect(referralCandidates("rua 12")).toEqual([]);
  });
  it("o total com desconto vira o total do fechamento", () => {
    const body = `*Seu orçamento Melhoraço*\nDe R$236 por *R$177*\n\n${referralLine("MARIA42", 159.3)}`;
    expect(quoteValues(body).total).toBe("R$159,30");
  });
  it("mensagem do pedido do site", () => {
    const m = renderSiteFollowup("Oi{nome}! Número *{numero}* por *{total}*: {link}", "ana paula", "60", 118, "L");
    expect(m).toBe("Oi Ana! Número *60* por *R$118*: L");
    expect(renderSiteFollowup("{link}", "Ana", "60", 118, null)).toBeNull();
    expect(desiredNumberFromNotes("Número(s) desejado(s): 60\nTamanho: 15 cm")).toBe("60");
  });
});

describe("houseNumberInSentence", () => {
  it("acha o número da casa no meio da frase", () => {
    expect(houseNumberInSentence("É 866, quanto é que fica? Com o custo do envio?")).toEqual({ numero: "866", size: 15 });
    expect(houseNumberInSentence("quero pra casa 1302 quanto sai")).toEqual({ numero: "1302", size: 15 });
    expect(houseNumberInSentence("Boa tarde, o número da minha casa é 45B")).toEqual({ numero: "45B", size: 15 });
    expect(houseNumberInSentence("qual o valor do 245 em 20cm?")).toEqual({ numero: "245", size: 20 });
    expect(houseNumberInSentence("230 de 30 centimetros quanto fica")).toEqual({ numero: "230", size: 30 });
  });
  it("ignora quantidade, preço, telefone, CEP, data e mais de um número", () => {
    expect(houseNumberInSentence("quero 2 números")).toBeNull();
    expect(houseNumberInSentence("faz por 100 reais?")).toBeNull();
    expect(houseNumberInSentence("faz por R$100?")).toBeNull();
    expect(houseNumberInSentence("meu cep é 60000-000")).toBeNull();
    expect(houseNumberInSentence("me liga 85 99999-8888")).toBeNull();
    expect(houseNumberInSentence("chega em 2 dias?")).toBeNull();
    expect(houseNumberInSentence("pode ser às 14:30?")).toBeNull();
    expect(houseNumberInSentence("casa 245 e 1302")).toBeNull();
    expect(houseNumberInSentence("parcela em 3x?")).toBeNull();
    expect(houseNumberInSentence("tem preto?")).toBeNull();
    expect(houseNumberInSentence("245 em 20cm ou 30cm?")).toBeNull();
  });
});

describe("link do orçamento no WhatsApp", () => {
  it("troca a pergunta do fim pelo link da página", () => {
    const link = quotePageUrl("q1", "tok");
    expect(link).toBe("https://melhoraco.vercel.app/sistema/p/q_q1_tok");
    const out = withCheckoutLink("Total: por *R$ 240*\n\nPrefere Pix ou cartão?", link);
    expect(out).not.toMatch(/Prefere Pix/);
    expect(out).toContain("Pix ou cartão, entrega ou retirada");
    expect(out.endsWith(link)).toBe(true);
  });
  it("sem a pergunta, acrescenta o link no fim", () => {
    expect(withCheckoutLink("Total: *R$ 340*", "L")).toBe("Total: *R$ 340*\n\n👉 Feche agora pelo link (Pix ou cartão, entrega ou retirada):\nL");
  });
});

import { detectWantsToClose as _wants, withLink as _withLink } from "../../supabase/functions/_shared/whatsappAutomation";
describe("quero fechar", () => {
  it("entende quero / pode fechar", () => {
    for (const t of ["QUERO", "quero sim!", "Pode fechar", "vou querer", "Fechado."]) expect(_wants(t)).toBe(true);
    for (const t of ["quero saber o preço do 20cm", "não quero", "quanto fica?"]) expect(_wants(t)).toBe(false);
  });
  it("{link} some sem link", () => {
    expect(_withLink("Oi\nFeche: {link}\nAbraço", null)).toBe("Oi\nAbraço");
    expect(_withLink("Feche: {link}", "L")).toBe("Feche: L");
  });
});

import { isRestartRequest as _restart } from "../../supabase/functions/_shared/whatsappAutomation";
describe("QUERO depois de dizer que não ia querer", () => {
  it("recomeça com quero, Quero!, sim quero, eu quero", () => {
    for (const t of ["QUERO", "Quero!", "quero", "sim quero", "Eu quero", "oi, quero", "quero sim"]) expect(_restart(t)).toBe(true);
  });
  it("não recomeça com outras mensagens", () => {
    for (const t of ["não quero", "obrigado", "quanto custa o número que eu quero colocar na minha casa nova amanhã?", ""]) expect(_restart(t)).toBe(false);
  });
});

import { postsaleDueStep as _due, renderPostsaleStep as _render } from "../../supabase/functions/_shared/whatsappAutomation";
describe("pós-venda em 3 mensagens", () => {
  const base = new Date("2026-12-01T12:00:00Z");
  const at = (days: number) => new Date(base.getTime() + days * 86_400_000);
  it("1 dia: avaliação · 3 dias: indicação · 15 dias: foto, uma de cada vez", () => {
    expect(_due(0, base, at(0.5))).toBeNull();
    expect(_due(0, base, at(1))).toBe(1);
    expect(_due(1, base, at(2))).toBeNull();
    expect(_due(1, base, at(3))).toBe(2);
    expect(_due(2, base, at(14))).toBeNull();
    expect(_due(2, base, at(15))).toBe(3);
    expect(_due(3, base, at(30))).toBeNull();
    expect(_due(0, base, at(20))).toBe(1); // atrasado: manda a próxima, não pula
  });
  const s = {
    postsale_review_text: "Oi{nome}! Avalia? {avaliacao}",
    postsale_referral_text: "Oi{nome}! Indica: {link_indicacao}",
    postsale_photo_text: "Oi{nome}! Foto?",
  };
  it("preenche nome, avaliação e link; sem o link não manda", () => {
    expect(_render(1, s, "anna rachel", "https://g.page/x/review", null)).toBe("Oi Anna! Avalia? https://g.page/x/review");
    expect(_render(2, s, "Anna", null, "https://m/i/ANNA59")).toBe("Oi Anna! Indica: https://m/i/ANNA59");
    expect(_render(2, s, "Anna", null, null)).toBeNull();
    expect(_render(1, s, "Anna", "", null)).toBeNull();
    expect(_render(3, s, "❤️", null, null)).toBe("Oi! Foto?");
  });
});

describe("leadReactivation (contato antigo que volta)", () => {
  const stopped = (stop_reason: string) => ({ stopped_at: hoursAgo(24 * 20), stop_reason });
  it("reativa quem parou por idade/pedido/orçamento e manda a abertura", () => {
    for (const reason of ["mais de 14 dias", "pedido aprovado", "orçamento recusado"]) {
      expect(leadReactivation(stopped(reason), null, now)).toEqual({ reactivate: true, sendOpening: true });
    }
  });
  it("não reativa opt-out nem pausa do atendente", () => {
    for (const reason of ["cliente pediu para parar", "cliente não quer", "pausado pelo atendente"]) {
      expect(leadReactivation(stopped(reason), null, now).reactivate).toBe(false);
    }
  });
  it("anti-spam: abertura há menos de 24h reativa sem repetir a mensagem pronta", () => {
    expect(leadReactivation(stopped("mais de 14 dias"), hoursAgo(2), now))
      .toEqual({ reactivate: true, sendOpening: false });
    expect(leadReactivation(stopped("mais de 14 dias"), hoursAgo(25), now))
      .toEqual({ reactivate: true, sendOpening: true });
  });
  it("lead ativo não entra na regra", () => {
    expect(leadReactivation({ stopped_at: null, stop_reason: null }, null, now).reactivate).toBe(false);
  });
});
