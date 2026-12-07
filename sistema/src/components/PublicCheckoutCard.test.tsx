import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { PublicCheckoutCard } from "./PublicCheckoutCard";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@/lib/reportError", () => ({ reportError: vi.fn() }));

const base = { id: "q1", client_view_token: "tok", delivery_address: null, installation_fee: 0, quote_items: [{ product_name: "Números de inox 15 cm" }] };
beforeEach(() => { vi.clearAllMocks(); rpc.mockResolvedValue({ data: { ok: true }, error: null }); });

it("sem endereço, pergunta entrega ou retirada, pede o endereço e só paga depois de salvar", async () => {
  const onPayNow = vi.fn(); const onUpdated = vi.fn();
  render(<PublicCheckoutCard quote={base} total={177} onUpdated={onUpdated} onPayNow={onPayNow} onPayOnDelivery={vi.fn()} />);
  expect(screen.queryByLabelText("Rua")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Pagar agora/ }));
  await waitFor(() => expect(rpc).not.toHaveBeenCalledWith("update_public_quote_checkout", expect.anything()));
  expect(onPayNow).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio", { name: /Entrega/ }));
  expect(rpc).not.toHaveBeenCalledWith("update_public_quote_checkout", expect.anything());
  fireEvent.click(screen.getByRole("button", { name: /Pagar agora/ }));
  await waitFor(() => expect(onPayNow).not.toHaveBeenCalled());
  fireEvent.change(screen.getByLabelText("Rua"), { target: { value: "Rua A" } });
  fireEvent.change(screen.getByLabelText("Número"), { target: { value: "10" } });
  fireEvent.click(screen.getByRole("button", { name: /Pagar agora/ }));
  await waitFor(() => expect(onPayNow).toHaveBeenCalled());
  expect(rpc).toHaveBeenCalledWith("update_public_quote_checkout", expect.objectContaining({ p_quote_id: "q1", p_token: "tok", p_street: "Rua A", p_number: "10" }));
});

it("com endereço, paga direto e liga a instalação de R$ 100", async () => {
  const onPayNow = vi.fn(); const onUpdated = vi.fn();
  render(<PublicCheckoutCard quote={{ ...base, delivery_address: "Rua B 2, Fortaleza" }} total={177} onUpdated={onUpdated} onPayNow={onPayNow} onPayOnDelivery={vi.fn()} />);
  fireEvent.click(screen.getByRole("switch", { name: /instalação/i }));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith("update_public_quote_checkout", expect.objectContaining({ p_installation: true })));
  expect(onUpdated).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Pagar agora/ }));
  await waitFor(() => expect(onPayNow).toHaveBeenCalled());
  expect(screen.queryByText(/Pix na chave|Nubank/i)).toBeNull();
});

it("20/30 cm não oferece pagar na entrega", () => {
  render(<PublicCheckoutCard quote={{ ...base, delivery_address: "Rua B 2", quote_items: [{ product_name: "Números de inox 20 cm" }] }} total={240} onUpdated={vi.fn()} onPayNow={vi.fn()} onPayOnDelivery={vi.fn()} />);
  expect(screen.queryByRole("button", { name: /pagar na entrega/i })).toBeNull();
  expect(screen.getByText(/sob encomenda/)).toBeInTheDocument();
});

it("retirada: grava a escolha e paga sem endereço", async () => {
  const onPayNow = vi.fn(); const onUpdated = vi.fn();
  render(<PublicCheckoutCard quote={base} total={177} onUpdated={onUpdated} onPayNow={onPayNow} onPayOnDelivery={vi.fn()} />);
  fireEvent.click(screen.getByRole("radio", { name: /Retirada/ }));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith("update_public_quote_checkout", expect.objectContaining({ p_delivery_type: "retirada" })));
  expect(screen.queryByLabelText("Rua")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Pagar agora/ }));
  await waitFor(() => expect(onPayNow).toHaveBeenCalled());
});

it("pedido já marcado como retirada pela equipe vem escolhido", () => {
  render(<PublicCheckoutCard quote={{ ...base, delivery_type: "retirada" }} total={177} onUpdated={vi.fn()} onPayNow={vi.fn()} onPayOnDelivery={vi.fn()} />);
  expect(screen.getByRole("radio", { name: /Retirada/ })).toHaveAttribute("aria-checked", "true");
});

it("sem instalação, oferece os acessórios e adiciona com um toque", async () => {
  rpc.mockImplementation(async (fn: string) => fn === "get_public_accessories"
    ? { data: [{ id: "a1", name: "Bisnaguinha de silicone", price: 15, in_quote: false }], error: null }
    : { data: { ok: true }, error: null });
  const onUpdated = vi.fn();
  render(<PublicCheckoutCard quote={{ ...base, delivery_address: "Rua B 2" }} total={177} onUpdated={onUpdated} onPayNow={vi.fn()} onPayOnDelivery={vi.fn()} />);
  const sw = await screen.findByRole("switch", { name: /Bisnaguinha/ });
  fireEvent.click(sw);
  await waitFor(() => expect(rpc).toHaveBeenCalledWith("toggle_public_quote_accessory", expect.objectContaining({ p_product_id: "a1", p_on: true })));
  await waitFor(() => expect(onUpdated).toHaveBeenCalled());
  expect(screen.getByRole("switch", { name: /Bisnaguinha/ })).toHaveAttribute("aria-checked", "true");
});

it("pagar agora grava o pagamento no pedido (entrega grátis) antes de abrir o checkout", async () => {
  const onPayNow = vi.fn();
  render(<PublicCheckoutCard quote={{ ...base, delivery_address: "Rua B 2, Fortaleza" }} total={177} onUpdated={vi.fn()} onPayNow={onPayNow} onPayOnDelivery={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: /Pagar agora/ }));
  await waitFor(() => expect(onPayNow).toHaveBeenCalled());
  expect(rpc).toHaveBeenCalledWith("update_public_quote_checkout", expect.objectContaining({ p_payment: "agora" }));
});

it("pagar na entrega em Fortaleza: escolhe Pix (+R$30) ou dinheiro/cartão (+R$50)", async () => {
  const onPayOnDelivery = vi.fn();
  render(<PublicCheckoutCard quote={{ ...base, delivery_address: "Rua B 2, Fortaleza" }} total={177} onUpdated={vi.fn()} onPayNow={vi.fn()} onPayOnDelivery={onPayOnDelivery} />);
  fireEvent.click(screen.getByRole("button", { name: /Prefiro pagar na entrega/ }));
  expect(screen.getByRole("button", { name: /Dinheiro ou cartão na entrega.*50/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Pix na entrega.*30/ }));
  await waitFor(() => expect(onPayOnDelivery).toHaveBeenCalled());
  expect(rpc).toHaveBeenCalledWith("update_public_quote_checkout", expect.objectContaining({ p_payment: "entrega_pix" }));
});

it("fora de Fortaleza não oferece pagar na entrega", () => {
  render(<PublicCheckoutCard quote={{ ...base, delivery_address: "Rua C 3, Sobral" }} total={177} onUpdated={vi.fn()} onPayNow={vi.fn()} onPayOnDelivery={vi.fn()} />);
  expect(screen.queryByRole("button", { name: /pagar na entrega/i })).toBeNull();
});
