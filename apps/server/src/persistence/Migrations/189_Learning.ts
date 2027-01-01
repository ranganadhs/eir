import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS learning_state (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS learning_proposals (
      proposal_id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      proposal_json TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS learning_usage (
      item_id TEXT PRIMARY KEY,
      count INTEGER NOT NULL,
      last_used_at TEXT NOT NULL
    )
  `;
});
