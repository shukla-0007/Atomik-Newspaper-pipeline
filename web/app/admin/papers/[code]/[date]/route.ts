import { NextResponse } from "next/server";
import { currentUser, isAdmin } from "@/lib/session";
import { issueFor } from "@/lib/subscribers";
import { signedPdfUrl } from "@/lib/storage";

// Any reader's paper, for admins: a five-minute signed link to storage.
export async function GET(_req: Request, { params }: { params: Promise<{ code: string; date: string }> }) {
  const { code, date } = await params;
  const user = await currentUser();
  if (!user || !isAdmin(user.email) || !/^[A-Za-z0-9_-]+$/.test(code) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return new NextResponse("Not found", { status: 404 });
  const issue = await issueFor(code, date);
  const url = issue?.pdfObject ? await signedPdfUrl(issue.pdfObject, `atomik-news-${date}-${code}.pdf`) : undefined;
  return url ? NextResponse.redirect(url, { status: 303 }) : new NextResponse("Not found", { status: 404 });
}
