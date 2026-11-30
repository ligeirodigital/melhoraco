import { describe, expect, it } from "vitest";
import { goalProgress } from "./salesGoal";

const base = { goal: 10000, month_revenue: 6000, month_sales: 10, today_revenue: 0, today_sales: 0, today_leads: 0, today_quotes: 0, days_left: 4 };

describe("goalProgress", () => {
  it("falta e ritmo por dia", () => {
    expect(goalProgress(base)).toMatchObject({ missing: 4000, pct: 60, perDay: 1000, done: false });
  });
  it("meta batida não passa de 100%", () => {
    expect(goalProgress({ ...base, month_revenue: 12000 })).toMatchObject({ missing: 0, pct: 100, done: true });
  });
});
