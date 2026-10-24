import type { Metadata } from "next";
import { requireAdmin } from "@/lib/session";
import { systemReport } from "@/lib/operations";
import { dateIn, TOP_UP_ERRORS, type TopUpError } from "@/lib/opsMath";
import { SystemView } from "./SystemView";
import { addTopUp, deleteTopUp } from "./actions";

export const metadata: Metadata = { title: "System and spending", robots: { index: false } };

export default async function SystemPage({ searchParams }: { searchParams: Promise<{ topup?: string }> }) {
  await requireAdmin();
  const [report, { topup }] = await Promise.all([systemReport(), searchParams]);
  const notice = topup === "saved" || (topup && topup in TOP_UP_ERRORS) ? (topup as TopUpError | "saved") : undefined;
  return <SystemView report={report} today={dateIn("Asia/Kolkata", new Date())} topUpNotice={notice} actions={{ addTopUp, deleteTopUp }} />;
}
