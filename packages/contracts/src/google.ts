import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** What one Google sign-in through `gws`, Google's Workspace CLI, covers. */
export const GoogleService = Schema.Literals(["gmail", "chat", "calendar", "drive"]);
export type GoogleService = typeof GoogleService.Type;

export const GoogleSnapshot = Schema.Struct({
  /** The `gws` program was found on this machine. */
  installed: Schema.Boolean,
  version: Schema.NullOr(Schema.String),
  installing: Schema.Boolean,
  /** What can install it; null when neither Homebrew nor npm is there. */
  installer: Schema.NullOr(Schema.Literals(["brew", "npm"])),
  /** `gcloud` is there, so `gws auth setup` can make the Cloud project. */
  gcloud: Schema.Boolean,
  /** The user's own OAuth client is saved where `gws` looks for it. */
  hasClient: Schema.Boolean,
  /** The sign-in page still waiting for an answer. */
  authorizationUrl: Schema.NullOr(Schema.String),
  /** Eir reads mail and chat through this sign-in. */
  connected: Schema.Boolean,
  account: Schema.NullOr(Schema.String),
  /** Google no longer accepts the sign-in; signing in again fixes it. */
  expired: Schema.Boolean,
  /** Granted by the sign-in. */
  services: Schema.Array(GoogleService),
  /** Why Chat could not be read; mail keeps working. */
  chatError: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type GoogleSnapshot = typeof GoogleSnapshot.Type;

export const GoogleActInput = Schema.Union([
  /** Looks again, after the user did a step outside Eir. */
  Schema.Struct({ action: Schema.Literal("check") }),
  Schema.Struct({ action: Schema.Literal("install") }),
  /** The text of the client file downloaded from Google Cloud. */
  Schema.Struct({
    action: Schema.Literal("save-client"),
    json: TrimmedNonEmptyString.check(Schema.isMaxLength(20_000)),
  }),
  Schema.Struct({ action: Schema.Literal("sign-in") }),
  /** For a browser on another device, whose approval never reaches this computer by itself. */
  Schema.Struct({ action: Schema.Literal("finish-sign-in"), callbackUrl: TrimmedNonEmptyString }),
  Schema.Struct({ action: Schema.Literal("disconnect") }),
]);
export type GoogleActInput = typeof GoogleActInput.Type;

export const GoogleActResult = Schema.Struct({
  /** A page to open and approve on; null when there is none. */
  authorizationUrl: Schema.NullOr(Schema.String),
});
export type GoogleActResult = typeof GoogleActResult.Type;

export class GoogleError extends Schema.TaggedError<GoogleError>()("GoogleError", {
  message: TrimmedNonEmptyString,
  cause: Schema.optional(Schema.Defect()),
}) {}
