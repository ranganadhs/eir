import {
  DesktopGoogleState,
  GoogleBrowserApp,
  type DesktopGoogleState as State,
  GoogleSendResult,
  GoogleThreadResult,
  type GoogleOutgoing,
} from "@t3tools/contracts/desktopGoogle";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { GOOGLE_STATE_CHANNEL } from "../ipc/channels.ts";
import { chromeUserAgent, sendChromeHeaders } from "../preview/BrowserSession.ts";
import * as DesktopBrowserHost from "../preview/DesktopBrowserHost.ts";
import {
  accountIn,
  composeUrl,
  GOOGLE_NOTIFICATION_CHANNEL,
  GOOGLE_PARTITION,
  GOOGLE_SITES,
  gmailUnread,
  googleAppOf,
  isGoogleUrl,
  makeRepeatFilter,
  signInUrl,
} from "./googleSites.ts";
import { gmailPage, type GmailStep } from "./gmailPage.ts";

const Saved = Schema.fromJsonString(
  Schema.Struct({
    signedIn: Schema.Boolean,
    account: Schema.NullOr(Schema.String),
    apps: DesktopGoogleState.fields.apps,
  }),
);
type Saved = typeof Saved.Type;
const decodeSaved = Schema.decodeUnknownEffect(Saved);
const encodeSaved = Schema.encodeEffect(Saved);
const isApp = Schema.is(GoogleBrowserApp);
const Pressed = Schema.fromJsonString(Schema.Array(Schema.String));
const decodePressed = Schema.decodeUnknownEffect(Pressed);
const encodePressed = Schema.encodeEffect(Pressed);
const decodeThreadResult = Schema.decodeUnknownEffect(GoogleThreadResult);
const decodeSendResult = Schema.decodeUnknownEffect(GoogleSendResult);
const StepDone = Schema.Struct({ ok: Schema.Boolean, problem: Schema.optionalKey(Schema.String) });
const decodeRows = Schema.decodeUnknownEffect(
  Schema.Struct({
    rows: Schema.Array(Schema.Struct({ from: Schema.String, body: Schema.String })),
  }),
);
const decodeStepDone = Schema.decodeUnknownEffect(StepDone);

/** Any number but 0 is a world of its own: the page's scripts cannot touch the step's. */
const GMAIL_WORLD = 4242;
const encodeStep = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
/** Carries nothing: what the page says can quote a mail. */
class GmailStepError extends Schema.TaggedError<GmailStepError>()("GmailStepError", {}) {}
const STEP_TIMEOUT = Duration.seconds(60);

const ACCOUNT_LABEL =
  "document.querySelector('a[aria-label^=\"Google Account\"]')?.getAttribute('aria-label') ?? ''";

/**
 * Keeps the chosen Google sites open in hidden windows, signed in on Google's own page, and passes
 * on what they notify. Event driven: it never checks on a timer. It reads no password or cookie.
 */
export class DesktopGoogle extends Context.Service<
  DesktopGoogle,
  {
    /** Opens the windows again for a sign-in made earlier. */
    readonly start: Effect.Effect<void>;
    readonly state: Effect.Effect<State>;
    readonly signIn: Effect.Effect<State>;
    readonly signOut: Effect.Effect<State>;
    readonly setApps: (apps: ReadonlyArray<GoogleBrowserApp>) => Effect.Effect<State>;
    /** Sends what the user said yes to, once at most. Reachable only from the app window. */
    readonly send: (mail: GoogleOutgoing) => Effect.Effect<GoogleSendResult>;
    /** Brings a site's window up, on its notification settings. */
    readonly show: (app: GoogleBrowserApp) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/google/DesktopGoogle") {}

export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const desktopState = yield* DesktopState.DesktopState;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const shell = yield* ElectronShell.ElectronShell;
  const browserHost = yield* DesktopBrowserHost.DesktopBrowserHost;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const context = yield* Effect.context<never>();
  const scope = yield* Effect.scope;
  const runFork = Effect.runForkWith(context);
  const runSync = Effect.runSyncWith(context);

  const savedPath = path.join(environment.stateDir, "google-browser.json");
  let saved: Saved = yield* fileSystem.readFileString(savedPath).pipe(
    Effect.flatMap(decodeSaved),
    Effect.orElseSucceed((): Saved => ({
      signedIn: false,
      account: null,
      apps: ["gmail", "chat", "calendar"],
    })),
  );
  const writeLock = yield* Semaphore.make(1);
  const persist = writeLock.withPermits(1)(
    Effect.suspend(() => encodeSaved(saved)).pipe(
      Effect.flatMap((json) => fileSystem.writeFileString(savedPath, json)),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not save the Google sites.", { cause }),
      ),
    ),
  );

  const windows = new Map<GoogleBrowserApp, Electron.BrowserWindow>();
  const pages = new Map<GoogleBrowserApp, State["sites"][number]["page"]>();
  const notifiedAt = new Map<GoogleBrowserApp, string>();
  const repeated = makeRepeatFilter();
  let browserSession: Electron.Session | null = null;
  /** The window shown for signing in, which hides once it gets through. */
  let signingIn: Electron.BrowserWindow | null = null;
  let unread: number | null = null;

  const snapshot = (): State => ({
    signedIn: saved.signedIn,
    account: saved.account,
    apps: saved.apps,
    sites: saved.apps.map((app) => ({
      app,
      page: pages.get(app) ?? "loading",
      notifiedAt: notifiedAt.get(app) ?? null,
    })),
  });
  const announce = Effect.gen(function* () {
    const main = yield* electronWindow.main;
    if (main._tag === "Some" && !main.value.isDestroyed()) {
      main.value.webContents.send(GOOGLE_STATE_CHANNEL, snapshot());
    }
  });
  const changed = () => void runFork(announce);
  const save = () => void runFork(persist.pipe(Effect.andThen(announce)));

  const reveal = (window: Electron.BrowserWindow) => {
    window.show();
    window.focus();
  };

  // Held until dismissed: a collected notification loses its click.
  const alerts = new Set<Electron.Notification>();
  // The sites' own popups are swallowed, so Eir shows one for everything they report.
  const alertUser = (app: GoogleBrowserApp | null, title: string, body: string) => {
    if (!Electron.Notification.isSupported()) return;
    // Silent: a browser signed in to the same account already makes the sound.
    const alert = new Electron.Notification({ title, body, silent: true });
    alerts.add(alert);
    alert.on("click", () => {
      alerts.delete(alert);
      if (app === null) {
        // About something in Eir itself, so its own window comes up.
        void runFork(
          electronWindow.main.pipe(
            Effect.map((main) => {
              if (main._tag === "Some" && !main.value.isDestroyed()) reveal(main.value);
            }),
          ),
        );
        return;
      }
      const window = windows.get(app);
      if (window !== undefined && !window.isDestroyed()) reveal(window);
    });
    alert.on("close", () => alerts.delete(alert));
    alert.show();
  };

  /** What the hidden windows are doing, by service only: never anything they hold. */
  const note = (what: string, detail: Record<string, unknown>) =>
    void runFork(Effect.logInfo(`google: ${what}`, detail));

  const receive = (app: GoogleBrowserApp, title: unknown, body: unknown) => {
    note("notification", { app });
    if (typeof title !== "string" || typeof body !== "string") return;
    if (!saved.apps.includes(app) || (title === "" && body === "")) return;
    const now = runSync(DateTime.now);
    if (repeated(`${app}\u0000${title}\u0000${body}`, DateTime.toEpochMillis(now))) return;
    notifiedAt.set(app, DateTime.formatIso(now));
    browserHost.publish({
      type: "googleNotification",
      app,
      title: title.slice(0, 500),
      body: body.slice(0, 4_000),
    });
    alertUser(app, title.slice(0, 500), body.slice(0, 4_000));
    changed();
  };

  const prepareSession = () => {
    if (browserSession !== null) return;
    const session = Electron.session.fromPartition(GOOGLE_PARTITION);
    session.setUserAgent(
      chromeUserAgent(Electron.session.defaultSession.getUserAgent(), process.versions.chrome),
    );
    sendChromeHeaders(session, platform);
    session.setPermissionRequestHandler((_contents, permission, callback, details) =>
      callback(permission === "notifications" && googleAppOf(details.requestingUrl) !== null),
    );
    session.setPermissionCheckHandler(
      (_contents, permission, origin) =>
        permission === "notifications" && googleAppOf(origin) !== null,
    );
    const preload = path.join(environment.dirname, "google-preload.cjs");
    session.registerPreloadScript({ type: "frame", filePath: preload });
    session.registerPreloadScript({ type: "service-worker", filePath: preload });
    const heard = new WeakSet<Electron.ServiceWorkerMain>();
    session.serviceWorkers.on("running-status-changed", ({ versionId, runningStatus }) => {
      if (runningStatus !== "starting" && runningStatus !== "running") return;
      const worker = session.serviceWorkers.getWorkerFromVersionID(versionId);
      if (worker === undefined || heard.has(worker)) return;
      heard.add(worker);
      worker.ipc.on(GOOGLE_NOTIFICATION_CHANNEL, (_event, title, body) => {
        const app = googleAppOf(worker.scope);
        if (app !== null) receive(app, title, body);
      });
    });
    browserSession = session;
  };

  const load = (window: Electron.BrowserWindow, url: string) =>
    void window.loadURL(url).catch(() => undefined);

  const onPage = (app: GoogleBrowserApp, window: Electron.BrowserWindow, url: string) => {
    const ready = googleAppOf(url) !== null;
    pages.set(app, ready ? "ready" : "signed-out");
    note("page", { app, ready });
    if (!ready) return changed();
    if (window === signingIn) {
      signingIn = null;
      window.hide();
    }
    if (saved.signedIn) return changed();
    saved = { ...saved, signedIn: true };
    save();
    runFork(openAll);
  };

  const learnAccount = (text: string) => {
    const account = accountIn(text);
    if (account === null || account === saved.account) return;
    saved = { ...saved, account };
    save();
  };

  const open = Effect.fnUntraced(function* (app: GoogleBrowserApp, url: string) {
    const existing = windows.get(app);
    if (existing !== undefined && !existing.isDestroyed()) return existing;
    prepareSession();
    const window = yield* electronWindow.create(
      {
        show: false,
        width: 1100,
        height: 800,
        autoHideMenuBar: true,
        webPreferences: {
          partition: GOOGLE_PARTITION,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      },
      { auxiliary: true },
    );
    windows.set(app, window);
    pages.set(app, "loading");
    const contents = window.webContents;
    contents.setAudioMuted(true);
    // Closing only hides it: a closed site would stop notifying.
    window.on("close", (event) => {
      if (runSync(Ref.get(desktopState.quitting))) return;
      event.preventDefault();
      window.hide();
    });
    window.on("closed", () => {
      if (windows.get(app) === window) windows.delete(app);
    });
    const keepOnGoogle = (event: { preventDefault: () => void; url: string }) => {
      if (!isGoogleUrl(event.url)) event.preventDefault();
    };
    contents.on("will-navigate", keepOnGoogle);
    contents.on("will-redirect", (event) => {
      if (event.isMainFrame) keepOnGoogle(event);
    });
    contents.setWindowOpenHandler(({ url: target }) => {
      // Only a window the user is looking at may send them elsewhere.
      if (window.isVisible()) {
        if (isGoogleUrl(target)) load(window, target);
        else runFork(shell.openExternal(target));
      }
      return { action: "deny" };
    });
    contents.on("did-navigate", (_event, target) => onPage(app, window, target));
    contents.on("page-title-updated", (_event, title) => {
      if (googleAppOf(contents.getURL()) === null) return;
      if (saved.account === null) learnAccount(title);
      if (app !== "gmail") return;
      const count = gmailUnread(title);
      if (count === null) return;
      if (count !== unread) note("unread", { count });
      // A fallback for a Gmail that never notifies: the title says only that something came.
      if (unread !== null && count > unread && !notifiedAt.has(app) && saved.apps.includes(app)) {
        browserHost.publish({
          type: "googleNotification",
          app,
          title: "Gmail",
          body: `${count} unread in the inbox.`,
        });
        alertUser(app, "Gmail", `${count} unread in the inbox.`);
      }
      unread = count;
    });
    contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
      if (isMainFrame) note("load failed", { app, code });
    });
    contents.on("render-process-gone", (_event, details) => {
      note("page crashed", { app, reason: details.reason });
    });
    contents.on("did-finish-load", () => {
      if (app === "gmail" && googleAppOf(contents.getURL()) === "gmail") runFork(catchUp(window));
      void contents
        .executeJavaScript("typeof Notification === 'undefined' ? 'none' : Notification.permission")
        .then((permission) => note("loaded", { app, permission: String(permission) }))
        .catch(() => undefined);
      if (saved.account !== null || googleAppOf(contents.getURL()) === null) return;
      void contents
        .executeJavaScript(ACCOUNT_LABEL)
        .then((label) => learnAccount(String(label)))
        .catch(() => undefined);
    });
    contents.ipc.on(GOOGLE_NOTIFICATION_CHANNEL, (event, title, body) => {
      const from = googleAppOf(event.senderFrame?.url ?? "");
      if (from !== null) receive(from, title, body);
    });
    load(window, url);
    return window;
  });

  const openAll: Effect.Effect<void> = Effect.suspend(() =>
    Effect.forEach(saved.apps, (app) => open(app, GOOGLE_SITES[app].url), { discard: true }),
  ).pipe(
    Effect.catchCause((cause) => Effect.logWarning("Could not open the Google sites.", { cause })),
  );

  const destroy = (app: GoogleBrowserApp) => {
    windows.get(app)?.destroy();
    windows.delete(app);
    pages.delete(app);
    notifiedAt.delete(app);
    if (app === "gmail") unread = null;
  };

  const pressedPath = path.join(environment.stateDir, "google-sent.json");
  const pressed = new Set(
    yield* fileSystem.readFileString(pressedPath).pipe(
      Effect.flatMap(decodePressed),
      // A record that cannot be read must not allow a second send; only a missing one is empty.
      Effect.catchTags({
        PlatformError: (error) =>
          error.reason._tag === "NotFound" ? Effect.succeed([]) : Effect.fail(error),
      }),
      Effect.orDie,
    ),
  );
  const savePressed = Effect.suspend(() => encodePressed([...pressed])).pipe(
    Effect.flatMap((json) => fileSystem.writeFileString(pressedPath, json)),
  );
  /** One thing at a time in Gmail: a read must not move the page while a reply is being sent. */
  const pageLock = yield* Semaphore.make(1);
  /** New messages have a window each, kept until Gmail has really sent. */
  const composing = new Set<Electron.BrowserWindow>();

  const step = (window: Electron.BrowserWindow, input: GmailStep) =>
    encodeStep(input).pipe(
      Effect.flatMap((json) =>
        Effect.tryPromise({
          try: (): Promise<unknown> =>
            window.webContents.executeJavaScriptInIsolatedWorld(
              GMAIL_WORLD,
              [{ code: `(${gmailPage.toString()})(${json})` }],
              true,
            ),
          catch: () => new GmailStepError(),
        }),
      ),
      Effect.timeout(STEP_TIMEOUT),
    );

  const gmailWindow = () => {
    const window = windows.get("gmail");
    return window !== undefined && !window.isDestroyed() && pages.get("gmail") === "ready"
      ? window
      : null;
  };

  const readThread = (from: string, preview: string) =>
    pageLock.withPermits(1)(
      Effect.suspend(() => {
        const window = gmailWindow();
        const problem = (text: string) => Effect.succeed({ ok: false as const, problem: text });
        if (window === null || saved.account === null) {
          return problem("Gmail is not signed in here.");
        }
        // Never move a page the user is looking at.
        if (window.isVisible()) return problem("The Gmail window is open. Close it and try again.");
        return step(window, { op: "read", account: saved.account, from, preview }).pipe(
          Effect.flatMap(decodeThreadResult),
          // The error can quote the page, so nothing of it is kept.
          Effect.catchCause(() => problem("Couldn't read the email in Gmail.")),
        );
      }),
    );

  /** Hands over what reached the inbox while nothing was listening; kept mail is not repeated. */
  const catchUp = (window: Electron.BrowserWindow) =>
    pageLock.withPermits(1)(
      step(window, { op: "today", account: saved.account ?? "" }).pipe(
        Effect.flatMap(decodeRows),
        Effect.map(({ rows }) => {
          note("catch up", { rows: rows.length });
          for (const row of rows) {
            browserHost.publish({
              type: "googleNotification",
              app: "gmail",
              title: row.from.slice(0, 500),
              body: row.body.slice(0, 4_000),
              caughtUp: true,
            });
          }
        }),
        Effect.catchCause(() => Effect.logWarning("Could not look through the inbox.")),
      ),
    );

  const openComposer = Effect.fnUntraced(function* (mail: GoogleOutgoing) {
    prepareSession();
    const window = yield* electronWindow.create(
      {
        show: false,
        width: 900,
        height: 700,
        autoHideMenuBar: true,
        webPreferences: {
          partition: GOOGLE_PARTITION,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      },
      { auxiliary: true },
    );
    composing.add(window);
    window.on("closed", () => composing.delete(window));
    window.webContents.setAudioMuted(true);
    window.webContents.on("will-navigate", (event) => {
      if (!isGoogleUrl(event.url)) event.preventDefault();
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    yield* Effect.tryPromise({
      try: () => window.loadURL(composeUrl(mail.address, mail.subject)),
      catch: () => new GmailStepError(),
    });
    if (googleAppOf(window.webContents.getURL()) !== "gmail") window.destroy();
    return window;
  });

  const notSent = (problem: string): GoogleSendResult => ({ outcome: "not-sent", problem });

  const sendOnce = Effect.fnUntraced(function* (mail: GoogleOutgoing) {
    const key =
      mail.thread === undefined ? mail.id : `${mail.thread.threadId}:${mail.thread.messageId}`;
    if (pressed.has(key)) {
      return notSent("Send was already pressed for this. Check Sent in Gmail.");
    }
    const account = saved.account;
    const signedIn = gmailWindow();
    if (signedIn === null || account === null) return notSent("Gmail is not signed in here.");
    const window =
      mail.thread === undefined
        ? yield* openComposer(mail).pipe(Effect.orElseSucceed(() => null))
        : signedIn;
    if (window === null || window.isDestroyed()) return notSent("Gmail did not open.");
    /** Nothing was pressed: leave the typed draft in front of the user. */
    const leave = (problem: string) => {
      if (!window.isDestroyed()) reveal(window);
      return notSent(problem);
    };
    const drafted = yield* step(window, { op: "draft", account, mail }).pipe(
      Effect.flatMap(decodeStepDone),
      Effect.orElseSucceed(() => ({ ok: false, problem: "Couldn't use the Gmail page." })),
    );
    if (!drafted.ok) return leave(drafted.problem ?? "Couldn't use the Gmail page.");
    // Recorded before the press, so a crash in between can never lead to a second one.
    pressed.add(key);
    const recorded = yield* savePressed.pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (!recorded) {
      pressed.delete(key);
      return leave("Couldn't note the send on disk, so I did not press Send.");
    }
    // A hidden page's timers are slowed, and Gmail sends a few seconds after the press.
    window.webContents.setBackgroundThrottling(false);
    const result = yield* step(window, { op: "press", account, mail }).pipe(
      Effect.flatMap(decodeSendResult),
      Effect.orElseSucceed((): GoogleSendResult => ({
        outcome: "unknown",
        problem: "Send may have gone out. Check Sent in Gmail before anything else.",
      })),
    );
    if (result.outcome === "not-sent") {
      pressed.delete(key);
      yield* savePressed.pipe(Effect.ignore);
      return leave(result.problem ?? "Not sent.");
    }
    if (result.outcome === "unknown") reveal(window);
    else if (mail.thread === undefined) {
      // Closing at once would cancel a send that Gmail still holds for undo.
      yield* Effect.sleep(Duration.seconds(45)).pipe(
        Effect.andThen(Effect.sync(() => window.isDestroyed() || window.destroy())),
        Effect.forkIn(scope),
      );
    }
    return result;
  });

  yield* browserHost.googleCommands.pipe(
    Stream.runForEach((command) =>
      command.type === "googleAlert"
        ? Effect.sync(() => alertUser(null, command.title, command.body))
        : readThread(command.from, command.preview).pipe(
            Effect.flatMap((result) =>
              Effect.sync(() =>
                browserHost.publish({
                  type: "googleThread",
                  requestId: command.requestId,
                  result,
                }),
              ),
            ),
            Effect.forkIn(scope),
          ),
    ),
    Effect.forkScoped,
  );

  // Off macOS the app quits when its last window closes, which hidden windows would prevent.
  if (platform !== "darwin") {
    const closeWhenAlone = () => {
      const own = new Set([...windows.values(), ...composing]);
      if (own.size === 0 || runSync(Ref.get(desktopState.quitting))) return;
      if (!Electron.BrowserWindow.getAllWindows().every((window) => own.has(window))) return;
      for (const window of own) window.destroy();
    };
    const watch = (_event: unknown, window: Electron.BrowserWindow) =>
      void window.on("closed", closeWhenAlone);
    yield* Effect.acquireRelease(
      Effect.sync(() => Electron.app.on("browser-window-created", watch)),
      () => Effect.sync(() => Electron.app.removeListener("browser-window-created", watch)),
    );
  }

  return DesktopGoogle.of({
    start: Effect.suspend(() => (saved.signedIn ? openAll : Effect.void)),
    state: Effect.sync(snapshot),
    signIn: Effect.gen(function* () {
      const app = saved.apps[0] ?? "gmail";
      if (saved.apps.length === 0) saved = { ...saved, apps: [app] };
      const opened = windows.has(app);
      const window = yield* open(app, signInUrl(app)).pipe(Effect.orDie);
      if (pages.get(app) !== "ready") {
        signingIn = window;
        if (opened) load(window, signInUrl(app));
      }
      reveal(window);
      return snapshot();
    }),
    signOut: Effect.gen(function* () {
      for (const app of windows.keys()) destroy(app);
      for (const window of composing) window.destroy();
      saved = { ...saved, signedIn: false, account: null };
      prepareSession();
      const session = browserSession!;
      yield* Effect.promise(() => session.clearStorageData().then(() => session.clearCache()));
      yield* persist;
      return snapshot();
    }),
    setApps: Effect.fn("DesktopGoogle.setApps")(function* (apps) {
      saved = { ...saved, apps: [...new Set(apps.filter((app) => isApp(app)))] };
      for (const app of windows.keys()) if (!saved.apps.includes(app)) destroy(app);
      yield* persist;
      if (saved.signedIn) yield* openAll;
      return snapshot();
    }),
    send: Effect.fn("DesktopGoogle.send")((mail: GoogleOutgoing) =>
      pageLock.withPermits(1)(sendOnce(mail)),
    ),
    show: Effect.fn("DesktopGoogle.show")(function* (app) {
      const opened = windows.has(app);
      const window = yield* open(app, GOOGLE_SITES[app].settingsUrl).pipe(Effect.orDie);
      if (pages.get(app) === "signed-out") {
        signingIn = window;
        load(window, signInUrl(app));
      } else if (opened) {
        load(window, GOOGLE_SITES[app].settingsUrl);
      }
      reveal(window);
    }),
  });
});

export const layer = Layer.effect(DesktopGoogle, make);
