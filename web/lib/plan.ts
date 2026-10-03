// The subscription on offer. ₹3,000 a month is a placeholder price (user
// decision, 2026-10-03) — change it here. A subscription keeps the price the
// reader was shown when they subscribed (subscriptions.price_inr).
export const PLAN = {
  id: "monthly",
  priceInr: 3000,
  period: "month",
} as const;

export function formatInr(amount: number): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(amount);
}
