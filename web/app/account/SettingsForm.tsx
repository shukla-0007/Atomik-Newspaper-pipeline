"use client";
import { useActionState } from "react";
import { ProfileFields, type ProfileInitial } from "@/app/components/ProfileFields";
import { SubmitButton } from "@/app/components/SubmitButton";
import type { FormState } from "@/lib/profileForm";
import { saveProfile } from "./actions";

export function SettingsForm({ initial, timeZones }: { initial: ProfileInitial; timeZones: string[] }) {
  const [state, action] = useActionState<FormState, FormData>(saveProfile, {});
  return (
    <form action={action} noValidate>
      <ProfileFields initial={initial} state={state} timeZones={timeZones} />
      <div className="form-section" style={{ gridTemplateColumns: "1fr" }}>
        <div className="row-actions" style={{ gap: "1rem" }}>
          <SubmitButton pendingText="Saving…">Save settings</SubmitButton>
          {state.message && (
            <p className={state.saved ? "sans small" : "error"} role="status" style={state.saved ? { color: "var(--ok)" } : undefined}>
              {state.message}
            </p>
          )}
        </div>
      </div>
    </form>
  );
}
