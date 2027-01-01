import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS meeting_sources (
      source TEXT PRIMARY KEY,
      connected_at TEXT NOT NULL,
      account_name TEXT
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS meetings (
      meeting_id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      external_id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      meeting_json TEXT NOT NULL,
      UNIQUE (source, external_id)
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS meeting_tasks (
      task_id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      task_json TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_meeting_tasks_meeting ON meeting_tasks(meeting_id)`;
});
