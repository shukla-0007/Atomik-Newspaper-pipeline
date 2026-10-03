// What a subscription can do next. Pure (tests/unit.test.ts), shared by the
// account and admin pages. Until a payment gateway is chosen (user decision,
// 2026-10-03), only an admin activates or extends one; the reader can pause,
// resume, cancel and subscribe again.
//
//   awaiting_payment --activate--> active --pause--> paused --resume--> active
//          ^                          |  \--extend--> active (more months)
//          |                          v
//          +--resubscribe-- cancelled <--cancel-- (any but cancelled)
//
// A paused subscription's paid time keeps running; resuming after it ran out
// goes back to awaiting payment. The reader's status follows: only 'active'
// readers get a paper (the pipeline's rule).

export type SubscriptionStatus = "awaiting_payment" | "active" | "paused" | "cancelled";
export type SubscriptionAction = "activate" | "extend" | "pause" | "resume" | "cancel" | "resubscribe";
export type ReaderStatus = "pending" | "active" | "paused" | "cancelled";

export interface Transition {
  subscription: SubscriptionStatus;
  reader: ReaderStatus;
  event: string;
}

export function nextStatus(current: SubscriptionStatus, action: SubscriptionAction, periodEnd: Date | null, now: Date): Transition | undefined {
  const paidUp = periodEnd !== null && periodEnd > now;
  switch (action) {
    case "activate":
      return current === "active" ? undefined : { subscription: "active", reader: "active", event: "activated" };
    case "extend":
      return current === "active" ? { subscription: "active", reader: "active", event: "extended" } : undefined;
    case "pause":
      return current === "active" ? { subscription: "paused", reader: "paused", event: "paused" } : undefined;
    case "resume":
      if (current !== "paused") return undefined;
      return paidUp ? { subscription: "active", reader: "active", event: "resumed" } : { subscription: "awaiting_payment", reader: "pending", event: "resumed" };
    case "cancel":
      return current === "cancelled" ? undefined : { subscription: "cancelled", reader: "cancelled", event: "cancelled" };
    case "resubscribe":
      return current === "cancelled" ? { subscription: "awaiting_payment", reader: "pending", event: "requested" } : undefined;
  }
}

/** An active subscription whose paid time has run out is ending: the next weekly run moves it back to awaiting payment. */
export function hasLapsed(status: SubscriptionStatus, periodEnd: string | null, now: Date): boolean {
  return status === "active" && periodEnd !== null && new Date(periodEnd) <= now;
}
