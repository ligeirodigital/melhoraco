/**
 * Base para "Duplicar orçamento": copia cliente, endereço, entrega, instalação, desconto e itens,
 * mas NÃO leva o id (senão o formulário grava por cima do original), nem pagamento, status,
 * assinatura, tokens ou datas do pedido de origem.
 */
export function duplicateQuoteBase<T extends Record<string, any>>(quote: T) {
  return {
    client: quote.client,
    lead_origin: quote.lead_origin,
    cep: quote.cep,
    address_number: quote.address_number,
    address_complement: quote.address_complement,
    delivery_address: quote.delivery_address,
    deadline: quote.deadline,
    delivery_type: quote.delivery_type,
    delivery_fee: quote.delivery_fee,
    installation_required: quote.installation_required,
    installation_fee: quote.installation_fee,
    discount_amount: quote.discount_amount,
    discount_type: quote.discount_type,
    payment_method_type: quote.payment_method_type,
    down_payment: 0,
    items: (quote.items ?? []).map(({ id: _id, quote_id: _q, created_at: _c, ...item }: Record<string, any>) => item),
  };
}
