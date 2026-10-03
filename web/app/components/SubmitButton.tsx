"use client";
import { useFormStatus } from "react-dom";

// A form's submit button that says it's working while the server action runs.
export function SubmitButton({ children, pendingText, className = "btn", name, value }: { children: React.ReactNode; pendingText: string; className?: string; name?: string; value?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={className} disabled={pending} name={name} value={value} aria-busy={pending}>
      {pending ? pendingText : children}
    </button>
  );
}
