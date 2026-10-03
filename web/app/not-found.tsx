import Link from "next/link";

export default function NotFound() {
  return (
    <main>
      <div className="wrap stack" style={{ maxWidth: "36rem" }}>
        <span className="kicker">Page not found</span>
        <h1>Nothing printed here</h1>
        <p>
          The page you were looking for doesn&rsquo;t exist. <Link href="/">Back to the front page</Link>.
        </p>
      </div>
    </main>
  );
}
