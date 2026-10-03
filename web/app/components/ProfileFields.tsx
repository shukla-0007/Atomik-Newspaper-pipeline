import { TONES } from "@/lib/validate";
import type { FormState } from "@/lib/profileForm";

// The paper's settings, as numbered sections. Used by the set-up page and the
// account page; `initial` fills them in, `state` brings back what was typed
// and any errors after a failed submit.

export interface ProfileInitial {
  name: string;
  xHandle: string;
  interests: string;
  topicsToSkip: string;
  tone: string;
  timeZone: string;
  xConsent: boolean;
}

function Err({ state, field }: { state: FormState; field: string }) {
  const msg = state.errors?.[field as keyof NonNullable<FormState["errors"]>];
  return msg ? (
    <p className="error" id={`${field}-error`}>
      {msg}
    </p>
  ) : null;
}

export function ProfileFields({ initial, state, timeZones: zones, startAt = 1 }: { initial: ProfileInitial; state: FormState; timeZones: string[]; startAt?: number }) {
  const v = (k: keyof ProfileInitial) => (state.values?.[k] !== undefined ? state.values[k] : String(initial[k] ?? ""));
  const invalid = (k: string) => (state.errors?.[k as keyof NonNullable<FormState["errors"]>] ? { "aria-invalid": true as const, "aria-describedby": `${k}-error` } : {});
  const consent = state.values ? state.values.xConsent === "on" : initial.xConsent;
  const n = (i: number) => String(startAt + i).padStart(2, "0");
  // A saved zone always appears in the list, even under a name the list doesn't use.
  const timeZones = zones.includes(v("timeZone")) || !v("timeZone") ? zones : [...zones, v("timeZone")].sort();
  return (
    <>
      <section className="form-section">
        <div className="form-section-head">
          <span className="num">{n(0)}</span>
          <h2>Your name</h2>
          <p className="hint">Printed on the masthead: &ldquo;Printed for &hellip;&rdquo;</p>
        </div>
        <div className="form-section-body">
          <div className="field">
            <label htmlFor="name">Name</label>
            <input id="name" name="name" type="text" required maxLength={60} autoComplete="name" defaultValue={v("name")} {...invalid("name")} />
            <Err state={state} field="name" />
          </div>
        </div>
      </section>

      <section className="form-section">
        <div className="form-section-head">
          <span className="num">{n(1)}</span>
          <h2>Your X account</h2>
          <p className="hint">Optional, but it&rsquo;s what makes the paper yours: page 2 is built from the accounts you follow.</p>
        </div>
        <div className="form-section-body">
          <div className="field">
            <label htmlFor="xHandle">X handle</label>
            <div className="prefix-input">
              <span>@</span>
              <input id="xHandle" name="xHandle" type="text" maxLength={60} autoCapitalize="none" autoCorrect="off" spellCheck={false} defaultValue={v("xHandle")} placeholder="yourhandle" {...invalid("xHandle")} />
            </div>
            <p className="hint">Public accounts only. We check it exists when you save.</p>
            <Err state={state} field="xHandle" />
          </div>
          <label className="check">
            <input type="checkbox" name="xConsent" defaultChecked={consent} />
            <span>
              I agree that Atomik News reads my public X profile, my public posts and the accounts I follow (and their public posts) to choose and write my paper. Nothing private — no messages, likes or password.
            </span>
          </label>
          <Err state={state} field="xConsent" />
        </div>
      </section>

      <section className="form-section">
        <div className="form-section-head">
          <span className="num">{n(2)}</span>
          <h2>What you care about</h2>
          <p className="hint">One per line, or separated by commas. Up to 10 of each.</p>
        </div>
        <div className="form-section-body">
          <div className="field">
            <label htmlFor="interests">Topics you want</label>
            <textarea id="interests" name="interests" defaultValue={v("interests")} placeholder={"AI startups and funding\nProduct launches\nIndian consumer tech"} {...invalid("interests")} />
            <p className="hint">With an X handle you can leave this empty: we&rsquo;ll work out your topics from what you post and follow.</p>
            <Err state={state} field="interests" />
          </div>
          <div className="field">
            <label htmlFor="topicsToSkip">Topics to leave out</label>
            <textarea id="topicsToSkip" name="topicsToSkip" defaultValue={v("topicsToSkip")} placeholder={"Crypto prices\nCelebrity news"} style={{ minHeight: "4rem" }} />
          </div>
        </div>
      </section>

      <section className="form-section">
        <div className="form-section-head">
          <span className="num">{n(3)}</span>
          <h2>How it&rsquo;s written</h2>
        </div>
        <div className="form-section-body">
          <fieldset className="choices" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="sr-only">
              Writing style
            </legend>
            {TONES.map((t) => (
              <label className="choice" key={t.value}>
                <input type="radio" name="tone" value={t.value} defaultChecked={v("tone") ? v("tone") === t.value : t === TONES[0]} />
                <strong>{t.label}</strong>
                <span>{t.hint}</span>
              </label>
            ))}
          </fieldset>
        </div>
      </section>

      <section className="form-section">
        <div className="form-section-head">
          <span className="num">{n(4)}</span>
          <h2>Your time zone</h2>
        </div>
        <div className="form-section-body">
          <div className="field">
            <label htmlFor="timeZone">Time zone</label>
            <select id="timeZone" name="timeZone" defaultValue={v("timeZone") || "Asia/Kolkata"} {...invalid("timeZone")}>
              {timeZones.map((tz) => (
                <option key={tz} value={tz}>
                  {tz.replace(/_/g, " ")}
                </option>
              ))}
            </select>
            <Err state={state} field="timeZone" />
          </div>
        </div>
      </section>
    </>
  );
}

export { timeZoneList } from "@/lib/validate";
