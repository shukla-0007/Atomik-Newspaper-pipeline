import type { Metadata } from "next";
import Link from "next/link";
import { Inter, Playfair_Display, Source_Serif_4 } from "next/font/google";
import { currentUser, isAdmin } from "@/lib/session";
import "./globals.css";

// The paper's own typefaces, self-hosted by Next.js (no requests to Google from readers' browsers).
const display = Playfair_Display({ subsets: ["latin"], weight: ["700", "800"], variable: "--font-display" });
const serif = Source_Serif_4({ subsets: ["latin"], variable: "--font-serif" });
const sans = Inter({ subsets: ["latin"], variable: "--font-sans" });

export const metadata: Metadata = {
  title: { default: "Atomik News — a newspaper printed for you", template: "%s · Atomik News" },
  description: "A four-page printed newspaper every week, made from the X accounts you follow and the sites you read.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  return (
    <html lang="en" className={`${display.variable} ${serif.variable} ${sans.variable}`}>
      <body>
        <header className="site-head">
          <div className="wrap">
            <Link href="/" className="wordmark">
              ATOMIK NEWS
            </Link>
            <nav className="nav" aria-label="Main">
              {user ? (
                <>
                  {isAdmin(user.email) && <Link href="/admin">Admin</Link>}
                  <Link href="/account">Your paper</Link>
                  <form action="/auth/signout" method="post">
                    <button className="linkish" type="submit">
                      Sign out
                    </button>
                  </form>
                </>
              ) : (
                <>
                  <Link href="/login">Sign in</Link>
                  <Link href="/login?next=/start" className="btn btn-small">
                    Subscribe
                  </Link>
                </>
              )}
            </nav>
          </div>
        </header>
        {children}
        <footer className="site-foot">
          <div className="wrap">
            <span>Atomik News · atomikgrowth.com · Tech Media &amp; Distribution</span>
            <nav aria-label="Legal">
              <Link href="/terms">Terms</Link>
              <Link href="/privacy">Privacy</Link>
            </nav>
          </div>
        </footer>
      </body>
    </html>
  );
}
