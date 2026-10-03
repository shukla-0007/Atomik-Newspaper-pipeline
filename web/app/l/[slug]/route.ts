import { NextResponse } from "next/server";
import { linksPage } from "@/lib/storage";

// An edition's links page — where each page's printed QR code points (hosted
// runs: LINKS_HOST=website in the pipeline). Public: the unguessable name is
// the key, as on the paper. The page is plain HTML and links; it's served
// with a policy that lets it do nothing else.
const SLUG = /^\d{4}-\d{2}-\d{2}-[a-z0-9]{12}$/;

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const html = SLUG.test(slug) ? await linksPage(slug) : undefined;
  if (!html) {
    return new NextResponse("<!doctype html><title>Not found</title><p style=\"font-family:system-ui;margin:3rem\">This links page doesn't exist, or its edition is more than a few weeks old.</p>", {
      status: 404,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
  return new NextResponse(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=3600",
      "X-Robots-Tag": "noindex",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}
