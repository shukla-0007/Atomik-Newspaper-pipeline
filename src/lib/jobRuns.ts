import { databaseConfigured, pool } from "../db/client.js";

// Heartbeats for the admin page's health panel (user decision, 2026-10-24;
// db/migrations/004_operations.sql): each job records when it started, when it
// finished and how it went. A row left 'running' tells the admin page the job
// crashed or was killed. Best effort: a job never fails because its heartbeat
// couldn't be written (no database, or migration 004 not applied yet).

export type JobName = "collect" | "papers";
type Detail = Record<string, unknown>;

export interface JobRun {
  finish(status: "ok" | "failed", detail?: Detail): Promise<void>;
}

/** A job that records nothing (test runs, or no database). */
export const unrecordedJob: JobRun = { finish: async () => {} };

export async function startJob(job: JobName, detail: Detail = {}): Promise<JobRun> {
  if (!databaseConfigured()) return unrecordedJob;
  let id: string;
  try {
    const { rows } = await pool().query<{ id: string }>(
      "insert into job_runs (job, status, detail) values ($1, 'running', $2) returning id",
      [job, JSON.stringify(detail)]
    );
    id = rows[0].id;
  } catch (err) {
    console.warn(`${job}: run not recorded for the admin page (${String(err)})`);
    return unrecordedJob;
  }
  let finished = false;
  return {
    async finish(status, more = {}) {
      if (finished) return;
      finished = true;
      try {
        await pool().query(
          "update job_runs set status = $2, finished_at = now(), detail = coalesce(detail, '{}'::jsonb) || $3::jsonb where id = $1",
          [id, status, JSON.stringify(more)]
        );
      } catch (err) {
        console.warn(`${job}: run's end not recorded for the admin page (${String(err)})`);
      }
    },
  };
}
