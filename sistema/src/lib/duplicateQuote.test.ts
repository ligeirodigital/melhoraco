import { describe, expect, it } from "vitest";
import { duplicateQuoteBase } from "./duplicateQuote";

describe("duplicar orçamento", () => {
  const original = {
    id: "e7f5106a", status: "aprovado", payment_status: "paid", down_payment: 1500, signed_at: "2026-10-14",
    order_token: "tok", client: { name: "Condominio" }, installation_required: true, installation_fee: 200,
    items: [{ id: "i1", quote_id: "e7f5106a", product_name: "Logo", unit_price: 553, quantity: 1 }],
  };
  const dup = duplicateQuoteBase(original);

  it("não leva o id (não grava por cima do original)", () => {
    expect("id" in dup).toBe(false);
    expect(dup.items[0]).toEqual({ product_name: "Logo", unit_price: 553, quantity: 1 });
  });

  it("não leva pagamento, status, assinatura nem token", () => {
    for (const k of ["status", "payment_status", "signed_at", "order_token"]) expect(k in dup).toBe(false);
    expect(dup.down_payment).toBe(0);
  });

  it("mantém cliente e instalação", () => {
    expect(dup.client).toEqual({ name: "Condominio" });
    expect(dup.installation_fee).toBe(200);
  });
});
