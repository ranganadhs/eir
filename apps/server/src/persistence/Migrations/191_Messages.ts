import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS mail_messages (
      mail_id TEXT PRIMARY KEY,
      received_at TEXT NOT NULL,
      message_json TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS reminders (
      reminder_id TEXT PRIMARY KEY,
      remind_at TEXT NOT NULL,
      reminder_json TEXT NOT NULL
    )
  `;
});
