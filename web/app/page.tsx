import Link from "next/link";
import { formatInr, PLAN } from "@/lib/plan";
import s from "./home.module.css";

const PAGES = [
  { n: 1, title: "The week's biggest stories", text: "The story everyone covered, credited to every outlet that ran it, and the week's top stories — each with its picture." },
  { n: 2, title: "From your X feed", text: "What the accounts you follow said this week, the posts that travelled furthest first." },
  { n: 3, title: "Around the web", text: "The week from the sites you read, written up short, with quick hits for everything else worth a look." },
  { n: 4, title: "The deep dive", text: "One story told properly, from several sources, and more from the week to finish on." },
];

export default function Home() {
  const price = formatInr(PLAN.priceInr);
  return (
    <main>
      <div className="wrap">
        <section className={s.hero}>
          <div className={s.heroText}>
            <span className="kicker">A weekly newspaper, printed for one reader</span>
            <h1>All the news your feed was too fast to show.</h1>
            <p className={s.dek}>
              Every week we read the accounts you follow on X and the sites you read, pick the week&rsquo;s biggest stories for you, and
              print them as a four-page newspaper — written up from the original sources and checked against them.
            </p>
            <div className={s.ctaRow}>
              <Link href="/login?next=/start" className="btn">
                Start your subscription
              </Link>
              <span className={s.price}>
                <strong>{price}</strong> a {PLAN.period}
              </span>
            </div>
          </div>
          <div className={s.paperWrap} role="img" aria-label="A drawing of an Atomik News front page: masthead, a lead story with a large picture, and a row of three picture stories.">
            <div className={s.paper} aria-hidden="true">
              <div className={s.pMast}>ATOMIK NEWS</div>
              <div className={s.pMeta}>
                <span>Printed for you</span>
                <span>Week of Mon – Sun</span>
              </div>
              <div className={s.pLead}>
                <div className={s.pHead}>The story everyone covered this week</div>
                <div className={s.pPic} />
                <div className={s.pLines}>
                  {Array.from({ length: 9 }, (_, i) => (
                    <i key={i} />
                  ))}
                </div>
              </div>
              <div className={s.pCards}>
                {[0, 1, 2].map((c) => (
                  <div className={s.pCard} key={c}>
                    <div className={s.pPic} />
                    <div className={s.pKick} />
                    <div className={s.pLines}>
                      {Array.from({ length: 4 }, (_, i) => (
                        <i key={i} />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <div className={s.pBrief}>
                {Array.from({ length: 16 }, (_, i) => (
                  <i key={i} />
                ))}
              </div>
              <div className={s.pFoot}>
                <span>Every link in this edition — scan</span>
                <span className={s.pQr} />
                <span>Page 1</span>
              </div>
            </div>
          </div>
        </section>

        <section className={s.section} id="inside">
          <div className={s.sectionHead}>
            <span className="kicker">What&rsquo;s inside</span>
            <h2>Four pages, every week</h2>
            <p className="muted">A picture with every story, and a QR code on each page that opens every link in it.</p>
          </div>
          <div className={s.pages}>
            {PAGES.map((p) => (
              <article className={s.pageItem} key={p.n}>
                <span className={s.pageNum}>{p.n}</span>
                <h3>{p.title}</h3>
                <p>{p.text}</p>
              </article>
            ))}
          </div>
        </section>

        <section className={s.section}>
          <div className={s.sectionHead}>
            <span className="kicker">How it works</span>
            <h2>Three minutes to set up</h2>
          </div>
          <ol className={s.steps}>
            <li>
              <span className="label">Step 1</span>
              <h3>Sign in with your email</h3>
              <p>No password: we email you a six-digit code.</p>
            </li>
            <li>
              <span className="label">Step 2</span>
              <h3>Set up your paper</h3>
              <p>Your X handle — public posts only — and the topics you care about. No X? Just tell us your interests.</p>
            </li>
            <li>
              <span className="label">Step 3</span>
              <h3>A new paper every week</h3>
              <p>Each Sunday night we read the week and make your paper. Change your topics, pause or cancel any time.</p>
            </li>
          </ol>
        </section>

        <section className={s.section}>
          <div className={s.plan}>
            <div className={s.sectionHead}>
              <span className="kicker">Subscription</span>
              <h2>One plan</h2>
              <p className="muted">Online payment is coming soon. For now we confirm each new subscription personally, and your first paper follows.</p>
            </div>
            <div className={s.planCard}>
              <span className="label">Monthly</span>
              <div className={s.amount}>
                {price} <span>/ {PLAN.period}</span>
              </div>
              <ul className={s.planList}>
                <li>A four-page printed paper every week</li>
                <li>Made from your X and the sites you read</li>
                <li>Every story linked to its source</li>
                <li>Pause or cancel from your account</li>
              </ul>
              <Link href="/login?next=/start" className="btn">
                Start your subscription
              </Link>
            </div>
          </div>
        </section>

        <section className={s.section}>
          <div className={s.sectionHead}>
            <span className="kicker">Questions</span>
            <h2>Before you subscribe</h2>
          </div>
          <div className={s.faq}>
            <details>
              <summary>Do you need my X password?</summary>
              <p>No — only your public handle. We read the public posts of the accounts you follow and your own public posts. Never your messages, likes or anything private, and a private account won&rsquo;t work.</p>
            </details>
            <details>
              <summary>How are the stories chosen and written?</summary>
              <p>We rank the week by how many outlets ran a story and how far a post travelled, matched to your interests. The stories are written with AI from the original sources and checked against them; every one names its source.</p>
            </details>
            <details>
              <summary>Can I change what&rsquo;s in my paper?</summary>
              <p>Yes, any time from your account: your interests, topics to leave out, and how it&rsquo;s written. Changes apply from the next paper.</p>
            </details>
            <details>
              <summary>Can I pause or cancel?</summary>
              <p>Yes, from your account page, whenever you like.</p>
            </details>
          </div>
        </section>
      </div>
    </main>
  );
}
