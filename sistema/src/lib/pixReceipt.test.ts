import { describe, expect, it } from "vitest";
import { checkReceipt, parseMoney, parseReceipt } from "../../supabase/functions/_shared/pixReceipt";

describe("parseMoney", () => {
  it("lê os formatos comuns", () => {
    expect(parseMoney("R$ 1.234,56")).toBe(1234.56);
    expect(parseMoney("360,00")).toBe(360);
    expect(parseMoney("360.5")).toBe(360.5);
    expect(parseMoney(177)).toBe(177);
    expect(parseMoney(null)).toBeNull();
    expect(parseMoney("0")).toBeNull();
  });
});

describe("parseReceipt", () => {
  it("lê o JSON da IA mesmo com texto em volta", () => {
    const r = parseReceipt('<think>ok</think> Aqui: {"comprovante": true, "valor": "R$ 177,00", "data": "02/12/2026 10:15", "pagador": "Maria", "recebedor": "Melhoraço", "chave": "(85) 99275-3337", "id_transacao": null, "banco": "Nubank"}');
    expect(r).toMatchObject({ isReceipt: true, amount: 177, payer: "Maria", receiverKey: "(85) 99275-3337", txid: null, bank: "Nubank" });
  });
  it("resposta inválida", () => {
    expect(parseReceipt("não sei")).toBeNull();
    expect(parseReceipt('{"comprovante": false}')).toMatchObject({ isReceipt: false, amount: null });
  });
});

describe("checkReceipt", () => {
  const base = { isReceipt: true, date: null, payer: null, txid: null, bank: null };
  it("valor igual ao total, recebedor da loja", () => {
    expect(checkReceipt({ ...base, amount: 177, receiver: null, receiverKey: "85992753337" }, 177)).toEqual({ matchesTotal: true, matchesReceiver: true });
    expect(checkReceipt({ ...base, amount: 177, receiver: "MELHORACO", receiverKey: null }, 177)).toEqual({ matchesTotal: true, matchesReceiver: true });
  });
  it("valor ou recebedor diferentes", () => {
    expect(checkReceipt({ ...base, amount: 100, receiver: "Fulano de Tal", receiverKey: "11999990000" }, 177)).toEqual({ matchesTotal: false, matchesReceiver: false });
    expect(checkReceipt({ ...base, amount: 88.5, receiver: "MELHORACO", receiverKey: null }, 177)).toEqual({ matchesTotal: false, matchesReceiver: true });
    expect(checkReceipt({ ...base, amount: 177, receiver: null, receiverKey: null }, 177)).toEqual({ matchesTotal: true, matchesReceiver: null });
  });
});
