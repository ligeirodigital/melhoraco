import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildQuoteChatPrompt } from "../../supabase/functions/_shared/quoteChatPrompt";

const invoke = vi.fn();
const from = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  FN_PREFIX: "melhoraco-",
  supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) }, from: (...a: unknown[]) => from(...a) },
}));

describe("Pix manual aposentado", () => {
  it("o chat público não fala em Nubank nem passa chave Pix", () => {
    const p = buildQuoteChatPrompt({ status: "pendente", total_amount: 177, clients: { name: "Lucia" }, quote_items: [{ quantity: 3, unit_price: 59, products: { name: "Número inox 15cm" } }] });
    expect(p).not.toMatch(/nubank/i);
    expect(p).not.toMatch(/PIX \(/);
    expect(p).toContain("link de pagamento da InfinitePay");
    expect(p).toContain("Nunca informe chave Pix");
    expect(p).toContain("3x Número inox 15cm @ R$ 59.00");
  });

  describe("createPaymentLink", () => {
    beforeEach(() => { invoke.mockReset(); from.mockReset(); });

    it("sempre gera o checkout da InfinitePay e nunca grava Pix estático", async () => {
      invoke.mockResolvedValue({ data: { url: "https://x/pagar/abc", checkout_url: "https://checkout.infinitepay.io/x", amount: 177, order_nsu: "MEL-1" }, error: null });
      const { createPaymentLink } = await import("./payments");
      const tx = await createPaymentLink({ quoteId: "q1", userId: "u1", amount: 177, provider: "infinitypay", clientName: "Lucia" });
      expect(invoke).toHaveBeenCalledWith("melhoraco-infinitypay-create-link", expect.anything());
      expect(tx).toMatchObject({ provider: "infinitypay", checkout_url: "https://checkout.infinitepay.io/x" });
      expect(from).not.toHaveBeenCalled();
    });

    it("recusa qualquer outro provedor", async () => {
      const { createPaymentLink } = await import("./payments");
      await expect(createPaymentLink({ quoteId: "q1", userId: "u1", amount: 1, provider: "nubank" as never, clientName: "x" }))
        .rejects.toThrow("Pagamento só pela InfinitePay");
      expect(invoke).not.toHaveBeenCalled();
    });
  });
});
