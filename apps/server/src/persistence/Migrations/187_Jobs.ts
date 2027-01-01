import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS jobs (
      job_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      settled_at TEXT,
      job_json TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_jobs_settled ON jobs(settled_at)`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS job_tasks (
      task_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      state TEXT NOT NULL,
      details TEXT NOT NULL,
      task_json TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_job_tasks_job ON job_tasks(job_id)`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS job_task_changes (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id TEXT NOT NULL,
      change_json TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_job_task_changes_job ON job_task_changes(job_id)`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS job_task_checks (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      start INTEGER NOT NULL,
      check_json TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_job_task_checks_task ON job_task_checks(task_id)`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS job_weights (
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      weight_bytes INTEGER NOT NULL,
      PRIMARY KEY (project_id, kind)
    )
  `;
  // One row while everything is stopped.
  yield* sql`CREATE TABLE IF NOT EXISTS job_queue_hold (held_at TEXT PRIMARY KEY)`;
});
