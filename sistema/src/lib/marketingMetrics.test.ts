import { describe, expect, it } from "vitest";
import { compareMetaGoogle, derive, estimatedResult, normalizeChannels, totalRow, weekRange, type ChannelRow } from "./marketingMetrics";

const row = (over: Partial<ChannelRow>): ChannelRow => ({
  channel: "Meta Ads", spend: 0, spend_platform: 0, platform_conversations: 0, whatsapp_leads: 0, site_clicks: 0,
  site_conversations: 0, quotes: 0, orders: 0, paid_orders: 0, new_buyers: 0, units: 0, revenue: 0, revenue_paid: 0,
  variable_cost: 0, orders_unproven: 0, ...over,
});

describe("painel Resultados — fórmulas", () => {
  // Pedidos de teste: 3 pedidos (2, 3 e 4 números a R$59), 2 clientes novos, R$ 300 de anúncio, 100 leads.
  const meta = row({ spend: 300, whatsapp_leads: 100, orders: 3, paid_orders: 2, new_buyers: 2, units: 9, revenue: 531, variable_cost: 270 });

  it("CAC usa clientes novos; custo por pedido usa pedidos (não confunde os dois)", () => {
    const d = derive(meta);
    expect(d.cac).toBe(150);
    expect(d.costPerOrder).toBe(100);
  });
  it("unidades e pedidos são separados", () => {
    const d = derive(meta);
    expect(d.unitsPerOrder).toBe(3);
    expect(d.ticket).toBe(177);
  });
  it("CPL, taxa lead→pedido, ROAS e margem", () => {
    const d = derive(meta);
    expect(d.cpl).toBe(3);
    expect(d.leadToOrder).toBeCloseTo(0.03);
    expect(d.roas).toBeCloseTo(1.77);
    expect(d.margin).toBe(261);
    expect(d.marginAfterAds).toBe(-39);
  });
  it("sem investimento não inventa CAC/CPL", () => {
    const d = derive(row({ channel: "Desconhecido", orders: 1, revenue: 59, units: 1, new_buyers: 1 }));
    expect(d.cac).toBeNull();
    expect(d.cpl).toBeNull();
    expect(d.roas).toBeNull();
  });
  it("leads do site contam como conversas recebidas, não como cliques", () => {
    expect(derive(row({ channel: "Google Ads", site_clicks: 40, site_conversations: 12 })).leads).toBe(12);
  });
  it("junta 'WhatsApp' com 'WhatsApp direto' e ordena Meta, Google, …, Desconhecido", () => {
    const rows = normalizeChannels([
      { channel: "Desconhecido", orders: "1" }, { channel: "WhatsApp", quotes: "7" }, { channel: "WhatsApp direto", whatsapp_leads: 8 },
      { channel: "Google Ads", spend: "70" }, { channel: "Meta Ads", spend: "1412.3" },
    ]);
    expect(rows.map((r) => r.channel)).toEqual(["Meta Ads", "Google Ads", "WhatsApp direto", "Desconhecido"]);
    expect(rows[2].quotes).toBe(7);
    expect(rows[2].whatsapp_leads).toBe(8);
    expect(rows[0].spend).toBeCloseTo(1412.3);
  });
  it("resultado estimado = margem − anúncio − fixos", () => {
    expect(estimatedResult(totalRow([meta]), 800)).toBe(-839);
  });
  it("comparativo Meta x Google", () => {
    const google = row({ channel: "Google Ads", spend: 70, site_conversations: 20, orders: 1, paid_orders: 1, new_buyers: 1, units: 4, revenue: 236, variable_cost: 120 });
    const c = compareMetaGoogle([meta, google])!;
    expect(c.leads).toBe("Meta Ads");
    expect(c.cac).toBe("Google Ads");
    expect(c.unitsPerOrder).toBe("Google Ads");
    expect(c.marginAfterAds).toBe("Google Ads");
    expect(compareMetaGoogle([meta])).toBeNull();
  });
  it("semana de fechamento vai de domingo a sábado", () => {
    expect(weekRange(new Date(2026, 11, 16))).toEqual({ from: "2026-12-13", to: "2026-12-19" }); // quarta
    expect(weekRange(new Date(2026, 11, 19))).toEqual({ from: "2026-12-13", to: "2026-12-19" }); // sábado
    expect(weekRange(new Date(2026, 11, 20))).toEqual({ from: "2026-12-20", to: "2026-12-26" }); // domingo
  });
});
