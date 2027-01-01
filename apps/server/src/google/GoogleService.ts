import {
  type GoogleActInput,
  type GoogleActResult,
  GoogleError,
  type GoogleService as GoogleApp,
  type GoogleSnapshot,
} from "@t3tools/contracts/google";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import { McpToolClientError, type McpToolSession } from "../mcp/McpToolClient.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import { chatClient, type ChatClient } from "./gwsChat.ts";
import { calendarEvents, gmailSession, type GwsJson } from "./gwsGmail.ts";

/** The programs setup uses; the first `gws` that answers is the one. */
export const GoogleCommands = Context.Reference<{
  readonly gws: ReadonlyArray<string>;
  readonly brew: string;
  readonly npm: string;
  readonly gcloud: string;
}>("t3/google/GoogleCommands", {
  // The desktop app is not started from a shell, so Homebrew may be missing from its PATH.
  defaultValue: () => ({
    gws: ["gws", "/opt/homebrew/bin/gws", "/usr/local/bin/gws"],
    brew: "brew",
    npm: "npm",
    gcloud: "gcloud",
  }),
});

const SCOPE = "https://www.googleapis.com/auth/";
/** Full addresses: without a terminal `gws` takes exactly these and asks nothing. */
export const googleScopes = (chat: boolean) =>
  [
    "gmail.modify",
    ...(chat ? ["chat.messages", "chat.spaces.readonly", "chat.memberships.readonly"] : []),
    "calendar.readonly",
    "drive.readonly",
  ].map((scope) => `${SCOPE}${scope}`);

const grantedApps = (scopes: ReadonlyArray<string>): ReadonlyArray<GoogleApp> =>
  (
    [
      ["gmail", /gmail|mail\.google\.com/],
      ["chat", /auth\/chat\./],
      ["calendar", /auth\/calendar/],
      ["drive", /auth\/drive/],
    ] as const
  ).flatMap(([app, pattern]) => (scopes.some((scope) => pattern.test(scope)) ? [app] : []));

const EXPIRED = /invalid_grant|invalid_rapt|expired|revoked|reauth|no credentials/i;
const EXPIRED_MESSAGE = "Your Google sign-in has expired. Sign in again in Settings, Google.";
const SIGN_IN_WAIT = "10 minutes";
const STALE_AFTER_MS = 60_000;

const AuthStatus = Schema.Struct({
  auth_method: Schema.optionalKey(Schema.String),
  client_config: Schema.optionalKey(Schema.String),
  client_config_exists: Schema.optionalKey(Schema.Boolean),
  credential_source: Schema.optionalKey(Schema.String),
  token_valid: Schema.optionalKey(Schema.Boolean),
  token_error: Schema.optionalKey(Schema.NullOr(Schema.String)),
  user: Schema.optionalKey(Schema.String),
  scopes: Schema.optionalKey(Schema.Array(Schema.String)),
});
const decodeStatus = Schema.decodeUnknownEffect(AuthStatus);
const decodeFailure = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.Struct({
        code: Schema.optionalKey(Schema.Number),
        message: Schema.String,
      }),
    }),
  ),
);
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const Connection = Schema.fromJsonString(
  Schema.Struct({
    connectedAt: Schema.String,
    account: Schema.String,
    chatUserId: Schema.NullOr(Schema.String),
  }),
);
const decodeConnection = Schema.decodeUnknownEffect(Connection);
const encodeConnection = Schema.encodeEffect(Connection);
const ClientFile = Schema.fromJsonString(
  Schema.Struct({
    installed: Schema.Struct({
      client_id: Schema.String,
      client_secret: Schema.String,
      project_id: Schema.String,
    }),
  }),
);
const decodeClientFile = Schema.decodeUnknownEffect(ClientFile);
const encodeClientFile = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Struct({ installed: Schema.Record(Schema.String, Schema.Unknown) })),
);

const failed = (message: string, cause?: unknown) => new GoogleError({ message, cause });
const isGoogleError = Schema.is(GoogleError);

interface Probe {
  readonly command: string | null;
  readonly version: string | null;
  readonly installer: "brew" | "npm" | null;
  readonly gcloud: boolean;
  readonly status: typeof AuthStatus.Type;
  readonly at: number;
}

/**
 * The Google sign-in that `gws` holds, and Eir's use of it. `gws` keeps the tokens; Eir only ever
 * sees what `gws` answers, and never stores or logs a token.
 */
export class GoogleService extends Context.Service<
  GoogleService,
  {
    readonly subscribe: () => Stream.Stream<GoogleSnapshot>;
    readonly act: (input: GoogleActInput) => Effect.Effect<GoogleActResult, GoogleError>;
    /** Null while Eir is not connected through `gws`. */
    readonly mail: (options: { readonly headers: boolean }) => Effect.Effect<{
      readonly connectedAt: string;
      /** Changes when the user signs in, so a reader can look again at once. */
      readonly signedInAt: number;
      readonly session: McpToolSession;
    } | null>;
    readonly chat: Effect.Effect<{
      readonly connectedAt: string;
      readonly client: ChatClient;
    } | null>;
    /** Null while not connected. */
    readonly calendar: Effect.Effect<ReadonlyArray<object> | null, McpToolClientError>;
    /** Why Chat could not be read, or null after it worked. */
    readonly chatFailed: (error: string | null) => Effect.Effect<void>;
  }
>()("t3/google/GoogleService") {}

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const http = yield* HttpClient.HttpClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settings = yield* ServerSettings.ServerSettingsService;
  const commands = yield* GoogleCommands;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const file = path.join(stateDir, "google.json");

  const changes = yield* PubSub.sliding<void>(1);
  const changed = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  const signIns = yield* FiberHandle.make<void, never>();
  const installs = yield* FiberHandle.make<void>();
  const probing = yield* Semaphore.make(1);
  const seen = new Map<string, { readonly subject: string; readonly date: string }>();

  let connection = yield* fileSystem.readFileString(file).pipe(
    Effect.flatMap(decodeConnection),
    Effect.orElseSucceed(() => null),
  );
  let probe: Probe | null = null;
  let installing = false;
  let authorizationUrl: string | null = null;
  let expired = false;
  let signedInAt = 0;
  let error: string | null = null;
  let chatError: string | null = null;

  const saveConnection = Effect.fn("GoogleService.saveConnection")(
    function* (next: typeof connection) {
      connection = next;
      if (next === null) return yield* fileSystem.remove(file, { force: true });
      yield* fileSystem.makeDirectory(stateDir, { recursive: true });
      yield* fileSystem.writeFileString(file, yield* encodeConnection(next));
    },
    Effect.catch((cause) => Effect.logWarning("Couldn't save the Google connection", { cause })),
    Effect.andThen(changed),
  );

  const run = (
    command: string,
    args: ReadonlyArray<string>,
    timeout: Duration.Input = "60 seconds",
  ) =>
    runner.run({
      command,
      args,
      // `gws` reads a .env file from where it starts, so never from a checkout.
      cwd: stateDir,
      timeout,
      maxOutputBytes: 16 * 1024 * 1024,
    });
  const answers = (command: string, args: ReadonlyArray<string>) =>
    run(command, args).pipe(
      Effect.map((output) => (output.code === 0 ? output.stdout : null)),
      Effect.orElseSucceed(() => null),
    );

  const gwsError = (detail: string, reason: "sign-in" | "failed" = "failed", cause?: unknown) =>
    new McpToolClientError({ server: "gws", reason, detail, cause });

  /** What `gws` printed, or why it failed. */
  const call = Effect.fn("GoogleService.call")(function* (
    command: string,
    args: ReadonlyArray<string>,
  ) {
    const output = yield* run(command, args).pipe(
      Effect.mapError((cause) => gwsError("Couldn't run gws.", "failed", cause)),
    );
    if (output.code !== 0) {
      const failure = Option.getOrUndefined(decodeFailure(output.stdout))?.error;
      const message = failure?.message ?? "gws failed.";
      return yield* failure?.code === 401 || EXPIRED.test(message)
        ? gwsError(EXPIRED_MESSAGE, "sign-in")
        : gwsError(message);
    }
    return yield* decodeJson(output.stdout).pipe(
      Effect.mapError((cause) =>
        gwsError("gws sent an answer Eir could not read.", "failed", cause),
      ),
    );
  });

  const findGws = Effect.gen(function* () {
    for (const command of commands.gws) {
      const version = yield* answers(command, ["--version"]);
      if (version !== null) return { command, version: /\d+\.\d+\.\d+/.exec(version)?.[0] ?? null };
    }
    return { command: null, version: null };
  });

  const look = Effect.gen(function* () {
    yield* fileSystem.makeDirectory(stateDir, { recursive: true }).pipe(Effect.ignore);
    const { command, version } = yield* findGws;
    const installer =
      (yield* answers(commands.brew, ["--version"])) !== null
        ? ("brew" as const)
        : (yield* answers(commands.npm, ["--version"])) !== null
          ? ("npm" as const)
          : null;
    const gcloud = (yield* answers(commands.gcloud, ["version"])) !== null;
    const status =
      command === null
        ? {}
        : yield* call(command, ["auth", "status"]).pipe(
            Effect.flatMap(decodeStatus),
            Effect.orElseSucceed(() => ({})),
          );
    const found: Probe = {
      command,
      version,
      installer,
      gcloud,
      status,
      at: DateTime.toEpochMillis(yield* DateTime.now),
    };
    probe = found;
    if (command !== null && connection !== null) {
      const { auth_method, token_valid, token_error } = found.status;
      // A failed check with no such reason may just be the network.
      if (auth_method === "none" || (token_valid === false && EXPIRED.test(token_error ?? ""))) {
        expired = true;
      } else if (token_valid === true) expired = false;
    }
    yield* changed;
    return found;
  }).pipe(probing.withPermit, Effect.withSpan("GoogleService.look"));

  const known = Effect.suspend(() => (probe === null ? look : Effect.succeed(probe)));

  const snapshot = Effect.sync((): GoogleSnapshot => {
    const status = probe?.status ?? {};
    return {
      installed: probe !== null && probe.command !== null,
      version: probe?.version ?? null,
      installing,
      installer: probe?.installer ?? null,
      gcloud: probe?.gcloud ?? false,
      hasClient:
        status.client_config_exists === true ||
        status.credential_source === "environment_variables",
      authorizationUrl,
      connected: connection !== null,
      account: connection?.account ?? null,
      expired: connection !== null && expired,
      services: grantedApps(status.scopes ?? []),
      chatError,
      error,
    };
  });

  const markExpired = (value: boolean) =>
    Effect.suspend(() => {
      if (expired === value) return Effect.void;
      expired = value;
      return changed;
    });

  /** Runs `gws` for the readers and remembers when the sign-in stops working. */
  const json: GwsJson = Effect.fn("GoogleService.json")(function* (args) {
    const { command } = yield* known;
    if (command === null) return yield* gwsError("gws is no longer installed.");
    const answer = yield* call(command, args).pipe(
      Effect.tapError((cause) => (cause.reason === "sign-in" ? markExpired(true) : Effect.void)),
    );
    yield* markExpired(false);
    return answer;
  });

  const connect = Effect.fnUntraced(function* (account: string) {
    const same = connection?.account === account ? connection : null;
    expired = false;
    error = null;
    chatError = null;
    signedInAt = DateTime.toEpochMillis(yield* DateTime.now);
    yield* saveConnection({
      connectedAt: same?.connectedAt ?? DateTime.formatIso(yield* DateTime.now),
      account,
      chatUserId: same?.chatUserId ?? null,
    });
  });

  const wantsChat = settings.getSettings.pipe(
    Effect.map((current) => current.messagesReadChat || current.messagesSendChat),
    Effect.orElseSucceed(() => true),
  );

  const login = Effect.fnUntraced(
    function* (
      command: string,
      scopes: ReadonlyArray<string>,
      url: Deferred.Deferred<string, GoogleError>,
    ) {
      const child = yield* spawner.spawn(
        ChildProcess.make(command, ["auth", "login", "--scopes", scopes.join(",")], {
          cwd: stateDir,
        }),
      );
      const printed: Array<string> = [];
      // The page is printed to one of the two streams, depending on proxy settings.
      const watch = <E>(stream: Stream.Stream<Uint8Array, E>, keep: boolean) =>
        stream.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.runForEach((line) => {
            if (keep) printed.push(line);
            const found = /https:\/\/accounts\.google\.com\/\S+/.exec(line)?.[0];
            if (found === undefined) return Effect.void;
            authorizationUrl = found;
            return Deferred.succeed(url, found).pipe(Effect.andThen(changed));
          }),
        );
      yield* Effect.all([watch(child.stdout, true), watch(child.stderr, false)], {
        concurrency: 2,
        discard: true,
      });
      if ((yield* child.exitCode) !== 0) {
        const output = printed.join("\n");
        const failure = Option.getOrUndefined(decodeFailure(output.slice(output.indexOf("{"))));
        return yield* failed(failure?.error.message ?? "Google sign-in did not finish.");
      }
      const { status } = yield* look;
      if (status.user === undefined) {
        return yield* failed("Signed in, but gws could not say which account. Check again.");
      }
      yield* connect(status.user);
    },
    Effect.scoped,
    Effect.timeout(SIGN_IN_WAIT),
    (effect, _command, _scopes, url) =>
      effect.pipe(
        Effect.catch((cause) => {
          error = isGoogleError(cause) ? cause.message : "Google sign-in did not finish.";
          return Effect.void;
        }),
        Effect.ensuring(
          Effect.suspend(() => {
            authorizationUrl = null;
            return Deferred.fail(url, failed(error ?? "gws gave no sign-in page.")).pipe(
              Effect.andThen(changed),
            );
          }),
        ),
      ),
  );

  const signIn = Effect.gen(function* () {
    const { command, status } = yield* look;
    if (command === null) return yield* failed("Install gws first.");
    const scopes = googleScopes(yield* wantsChat);
    const granted = new Set(status.scopes ?? []);
    error = null;
    if (
      status.token_valid === true &&
      status.user !== undefined &&
      scopes.every((scope) => granted.has(scope))
    ) {
      yield* FiberHandle.clear(signIns);
      yield* connect(status.user);
      return { authorizationUrl: null };
    }
    if (
      status.client_config_exists !== true &&
      status.credential_source !== "environment_variables"
    ) {
      return yield* failed("Add your Google Cloud app first.");
    }
    yield* FiberHandle.clear(signIns);
    authorizationUrl = null;
    const url = yield* Deferred.make<string, GoogleError>();
    yield* FiberHandle.run(signIns, login(command, scopes, url));
    const found = yield* Deferred.await(url).pipe(
      Effect.timeoutOrElse({
        duration: "30 seconds",
        orElse: () => Effect.fail(failed("gws gave no sign-in page.")),
      }),
    );
    return { authorizationUrl: found };
  });

  const finishSignIn = Effect.fnUntraced(function* (callbackUrl: string) {
    const redirect = URL.parse(
      URL.parse(authorizationUrl ?? "")?.searchParams.get("redirect_uri") ?? "",
    );
    const pasted = URL.parse(callbackUrl);
    if (redirect === null) return yield* failed("Start signing in again.");
    // Only the address `gws` is waiting on: a pasted link must not make Eir ask for anything else.
    if (
      pasted === null ||
      !["localhost", "127.0.0.1"].includes(pasted.hostname) ||
      pasted.port !== redirect.port
    ) {
      return yield* failed("Paste the address of the page Google ended on.");
    }
    yield* http
      .get(`http://127.0.0.1:${redirect.port}${pasted.pathname}${pasted.search}`)
      .pipe(Effect.mapError((cause) => failed("gws is no longer waiting. Start again.", cause)));
    // Signed in once `gws` has ended; past this the page still shows it as waiting.
    yield* FiberHandle.awaitEmpty(signIns).pipe(
      Effect.timeoutOption("30 seconds"),
      Effect.catchCause(() => Effect.void),
    );
    if (error !== null) return yield* failed(error);
  });

  const install = Effect.gen(function* () {
    const { command, installer } = yield* look;
    if (command !== null || installing) return;
    if (installer === null) {
      return yield* failed("Install Homebrew or Node.js first, or download gws yourself.");
    }
    installing = true;
    error = null;
    yield* changed;
    yield* FiberHandle.run(
      installs,
      run(
        installer === "brew" ? commands.brew : commands.npm,
        installer === "brew"
          ? ["install", "googleworkspace-cli"]
          : ["install", "-g", "@googleworkspace/cli"],
        "10 minutes",
      ).pipe(
        Effect.map((output) =>
          output.code === 0 ? null : output.stderr.trim().split("\n").slice(-3).join(" "),
        ),
        Effect.orElseSucceed(() => "The install did not finish."),
        Effect.flatMap((problem) => {
          error = problem === null ? null : `Couldn't install gws. ${problem}`;
          installing = false;
          return look;
        }),
        Effect.asVoid,
      ),
    );
  });

  const saveClient = Effect.fnUntraced(function* (text: string) {
    const { command, status } = yield* look;
    if (command === null || status.client_config === undefined) {
      return yield* failed("Install gws first.");
    }
    const { installed } = yield* decodeClientFile(text).pipe(
      Effect.mapError(() =>
        failed('That is not a "Desktop app" client file. Download one and choose it.'),
      ),
    );
    const target = status.client_config;
    const contents = yield* encodeClientFile({
      installed: {
        ...installed,
        auth_uri: "https://accounts.google.com/o/oauth2/auth",
        token_uri: "https://oauth2.googleapis.com/token",
        redirect_uris: ["http://localhost"],
      },
    });
    yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true, mode: 0o700 });
    yield* fileSystem.writeFileString(target, contents, { mode: 0o600 });
    yield* fileSystem.chmod(target, 0o600);
    error = null;
    yield* look;
  });

  const disconnect = Effect.gen(function* () {
    yield* FiberHandle.clear(signIns);
    const { command } = yield* known;
    if (command !== null) {
      yield* call(command, ["auth", "logout"]).pipe(
        Effect.mapError((cause) => failed(cause.message, cause)),
      );
    }
    expired = false;
    error = null;
    chatError = null;
    seen.clear();
    yield* saveConnection(null);
    yield* look;
  });

  const act: GoogleService["Service"]["act"] = Effect.fn("GoogleService.act")(
    function* (input) {
      const none = { authorizationUrl: null };
      switch (input.action) {
        case "sign-in":
          return yield* signIn;
        case "check":
          error = null;
          yield* look;
          return none;
        case "install":
          yield* install;
          return none;
        case "save-client":
          yield* saveClient(input.json);
          return none;
        case "finish-sign-in":
          yield* finishSignIn(input.callbackUrl);
          return none;
        case "disconnect":
          yield* disconnect;
          return none;
      }
    },
    Effect.mapError((cause) =>
      isGoogleError(cause) ? cause : failed("Couldn't finish that. Try again.", cause),
    ),
  );

  return GoogleService.of({
    subscribe: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          const now = DateTime.toEpochMillis(yield* DateTime.now);
          if (probe !== null && now - probe.at > STALE_AFTER_MS) probe = null;
          yield* known;
          return Stream.concat(
            Stream.fromEffect(snapshot),
            Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => snapshot)),
          );
        }),
      ),
    act,
    mail: Effect.fn("GoogleService.mail")(({ headers }) =>
      Effect.sync(() =>
        connection === null
          ? null
          : {
              connectedAt: connection.connectedAt,
              signedInAt,
              session: gmailSession({ json, account: connection.account, headers, seen }),
            },
      ),
    ),
    chat: Effect.sync(() =>
      connection === null
        ? null
        : {
            connectedAt: connection.connectedAt,
            client: chatClient({
              json,
              account: connection.account,
              userId: connection.chatUserId,
              foundUserId: (chatUserId) =>
                connection === null ? Effect.void : saveConnection({ ...connection, chatUserId }),
            }),
          },
    ),
    calendar: Effect.suspend(() =>
      connection === null ? Effect.succeed(null) : calendarEvents(json),
    ),
    chatFailed: Effect.fn("GoogleService.chatFailed")(function* (problem) {
      if (chatError === problem) return;
      chatError = problem;
      yield* changed;
    }),
  });
});

export const layer = Layer.effect(GoogleService, make);
