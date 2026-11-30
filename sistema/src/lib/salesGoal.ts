// Meta do mês: quanto falta e o ritmo necessário por dia.
export interface GoalSummary {
  goal: number;
  month_revenue: number;
  month_sales: number;
  today_revenue: number;
  today_sales: number;
  today_leads: number;
  today_quotes: number;
  /** Dias restantes no mês, contando hoje. */
  days_left: number;
}

export function goalProgress(s: GoalSummary) {
  const goal = Math.max(0, Number(s.goal) || 0);
  const revenue = Math.max(0, Number(s.month_revenue) || 0);
  const missing = Math.max(0, goal - revenue);
  const pct = goal ? Math.min(100, (revenue / goal) * 100) : 0;
  const days = Math.max(1, Number(s.days_left) || 1);
  return { goal, revenue, missing, pct, perDay: missing / days, done: goal > 0 && missing === 0 };
}
