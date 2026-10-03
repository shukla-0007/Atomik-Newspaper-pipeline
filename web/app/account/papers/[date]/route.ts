import { NextResponse, type NextRequest } from "next/server";
import { currentUser } from "@/lib/session";
import { ensureAccount, issueFor } from "@/lib/subscribers";
import { signedPdfUrl } from "@/lib/storage";

// A reader's own paper as a PDF: a five-minute signed link to storage, only
// for their own reader code.
export async function GET(request: NextRequest, { params }: { params: Promise<{ date: string }> }) {
  const { date } = await params;
  const user = await currentUser();
  if (!user) return NextResponse.redirect(new URL(`/login?next=/account`, request.url));
  const account = await ensureAccount(user.id, user.email);
  if (!account.readerCode || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return new NextResponse("Not found", { status: 404 });
  const issue = await issueFor(account.readerCode, date);
  const url = issue?.pdfObject ? await signedPdfUrl(issue.pdfObject, `atomik-news-${date}.pdf`) : undefined;
  return url ? NextResponse.redirect(url, { status: 303 }) : new NextResponse("Not found", { status: 404 });
}
