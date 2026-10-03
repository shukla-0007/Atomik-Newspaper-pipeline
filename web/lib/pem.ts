// A PEM certificate whose line breaks were lost is rebuilt, so Node can read
// it: written as literal "\n", or folded into spaces by a settings form (the
// pipeline's src/db/client.ts does the same — its collect job once failed with
// "self-signed certificate in certificate chain" for exactly this reason).
export function normalizePem(raw: string): string {
  return raw
    .trim()
    .replace(/\\n/g, "\n")
    .replace(/-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g, (pem, label: string, body: string) => {
      if (body.trim().includes("\n")) return pem; // still has its line breaks: left as it is
      const lines = body.replace(/\s+/g, "").match(/.{1,64}/g) ?? [];
      return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----`;
    });
}
