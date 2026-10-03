import "server-only";
import type { NewSubscriber } from "./subscribers";
import { checkHandle } from "./x";
import { cleanName, isTimeZone, isTone, normalizeHandle, parseList, TONES } from "./validate";

// Reading the paper-settings form (set up, and later edits from the account
// page). Everything typed is echoed back on an error, so nothing is lost.

export type Field = "name" | "xHandle" | "xConsent" | "interests" | "topicsToSkip" | "tone" | "timeZone" | "terms";
export interface FormState {
  errors?: Partial<Record<Field, string>>;
  message?: string;
  values?: Record<string, string>;
  saved?: boolean;
}

export async function readProfileForm(
  form: FormData,
  userId: string,
  opts: { requireTerms: boolean; currentHandle?: string | null }
): Promise<{ ok: true; value: NewSubscriber } | { ok: false; state: FormState }> {
  const raw = (k: string) => String(form.get(k) ?? "");
  const values = { name: raw("name"), xHandle: raw("xHandle"), interests: raw("interests"), topicsToSkip: raw("topicsToSkip"), tone: raw("tone"), timeZone: raw("timeZone"), xConsent: raw("xConsent"), terms: raw("terms") };
  const errors: FormState["errors"] = {};

  const name = cleanName(values.name);
  if (!name) errors.name = "Your name as it should appear on the masthead (2-60 characters).";

  let xHandle: string | null = null;
  if (values.xHandle.trim()) {
    const unchanged = opts.currentHandle && normalizeHandle(values.xHandle)?.toLowerCase() === opts.currentHandle.toLowerCase();
    if (unchanged) xHandle = opts.currentHandle!;
    else {
      // Only a new handle is looked up on X (each lookup is billed).
      const check = await checkHandle(userId, values.xHandle);
      if (check.ok) xHandle = check.handle;
      else errors.xHandle = check.error;
    }
    if (!values.xConsent) errors.xConsent = "We need your OK to read your public X follows and posts — or leave the handle empty.";
  }

  const interests = parseList(values.interests);
  if (!values.xHandle.trim() && interests.length === 0) errors.interests = "Without an X handle, tell us at least one topic you care about.";
  const topicsToSkip = parseList(values.topicsToSkip);
  const tone = isTone(values.tone) ? values.tone : TONES[0].value;
  if (!isTimeZone(values.timeZone)) errors.timeZone = "Choose your time zone from the list.";
  if (opts.requireTerms && !values.terms) errors.terms = "Please accept the terms and privacy policy to subscribe.";

  if (Object.keys(errors).length) return { ok: false, state: { errors, values, message: "Please fix the highlighted fields." } };
  return { ok: true, value: { name: name!, xHandle, interests, topicsToSkip, tone, timeZone: values.timeZone } };
}
