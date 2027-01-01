import * as Schema from "effect/Schema";

import { NonNegativeInt } from "./baseSchemas.ts";

/** Disk use of what Eir keeps on this machine. A null size could not be measured. */
export const StorageUsage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["workspaces", "history", "tools", "attachments"]),
      bytes: Schema.NullOr(NonNegativeInt),
      /** Folders in it, where that says something. */
      count: Schema.NullOr(NonNegativeInt),
    }),
  ),
});
export type StorageUsage = typeof StorageUsage.Type;
