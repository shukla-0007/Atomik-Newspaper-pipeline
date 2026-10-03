import { existsSync } from "node:fs";
import { ensureBucket, storageSettings } from "../lib/storage.js";

// Creates the private storage bucket hosted runs upload to (lib/storage.ts),
// if it isn't there yet. Safe to run again.
//
//   npm run storage:setup

if (existsSync(".env")) process.loadEnvFile();
const s = storageSettings();
if (!s) {
  console.error("SUPABASE_URL and SUPABASE_SECRET_KEY must be set (see .env.example).");
  process.exit(1);
}
try {
  console.log(`storage bucket "${s.bucket}": ${await ensureBucket(s)}`);
} catch (err) {
  console.error(String(err));
  process.exit(1);
}
