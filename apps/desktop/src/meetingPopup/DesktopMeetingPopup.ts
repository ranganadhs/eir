import {
  advanceMeetingReminders,
  emptyMeetingReminders,
  meetingJoinUrl,
  runMeetingReminderClock,
  type MeetingReminderInput,
  type MeetingReminders,
} from "@t3tools/client-runtime/meeting-reminders";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Electron from "electron";
import { getLocale } from "gt-i18n";

import * as DesktopClockFormat from "../app/DesktopClockFormat.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import { MEETING_REMINDER_OPEN_CHANNEL } from "../ipc/channels.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import {
  meetingNoticeHtml,
  meetingPopupAction,
  meetingPopupHtml,
  type MeetingPopupAction,
} from "./meetingPopupPage.ts";

const WISPR_FLOW_URL = "wispr-flow://";
// Heights start small and grow to what the page needs.
const POPUP_SIZE = { width: 600, height: 240 };
const NOTICE_SIZE = { width: 384, height: 100 };
const MAX_HEIGHT = 720;
const EDGE = 16;

const StoredJson = fromLenientJson(
  Schema.Struct({
    shown: Schema.Array(Schema.String),
    noticed: Schema.Array(Schema.String),
    openWisprFlow: Schema.Boolean,
  }),
);
const decodeStored = Schema.decodeEffect(StoredJson);
const encodeStored = Schema.encodeEffect(StoredJson);

type Kind = "popup" | "notice";

class MeetingWindowError extends Schema.TaggedError<MeetingWindowError>()("MeetingWindowError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "A meeting window could not be shown or an app could not be opened.";
  }
}

/**
 * Lives in the main process, so reminders still appear while the app window is hidden or closed.
 * The window's page only hands over what it knows from the server.
 */
export class DesktopMeetingPopup extends Context.Service<
  DesktopMeetingPopup,
  {
    readonly update: (input: MeetingReminderInput) => Effect.Effect<void>;
    /** The meeting "See tasks" asked for, handed out once. */
    readonly takeOpenRequest: Effect.Effect<string | null>;
  }
>()("@t3tools/desktop/meetingPopup/DesktopMeetingPopup") {}

export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const windows = yield* ElectronWindow.ElectronWindow;
  const shell = yield* ElectronShell.ElectronShell;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const desktopState = yield* DesktopState.DesktopState;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const { hourCycle } = yield* DesktopClockFormat.DesktopClockFormat;
  const platform = yield* HostProcess.Platform;
  const filePath = path.join(environment.stateDir, "meeting-reminders.json");

  const stored = yield* fileSystem.readFileString(filePath).pipe(
    Effect.flatMap(decodeStored),
    Effect.orElseSucceed(() => ({ shown: [], noticed: [], openWisprFlow: true })),
  );
  let state: MeetingReminders = {
    ...emptyMeetingReminders,
    memory: { shown: stored.shown, noticed: stored.noticed },
  };
  let openWisprFlow = stored.openWisprFlow;
  let input: MeetingReminderInput = { upcoming: [], found: [] };
  let openRequest: string | null = null;
  const open: Partial<Record<Kind, { window: Electron.BrowserWindow; html: string }>> = {};
  const lock = yield* Semaphore.make(1);
  const runFork = Effect.runForkWith(yield* Effect.context<never>());

  const save = Effect.suspend(() =>
    encodeStored({ ...state.memory, openWisprFlow }).pipe(
      Effect.flatMap((contents) =>
        writeFileStringAtomically({ filePath, contents }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      ),
      Effect.catchCause((cause) => Effect.logWarning("Could not save meeting reminders.", cause)),
    ),
  );

  // Asked each time: it can be installed while the app runs.
  const hasWisprFlow = () => Electron.app.getApplicationNameForProtocol(WISPR_FLOW_URL) !== "";

  // The app's clock setting, else the machine's way of writing a time.
  const timeFormat = clientSettings.get.pipe(
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined),
    Effect.map((settings) => {
      const format = settings?.timestampFormat ?? "locale";
      const formatter = new Intl.DateTimeFormat(
        format === "locale" ? Electron.app.getSystemLocale() || getLocale() : getLocale(),
        {
          hour: "numeric",
          minute: "2-digit",
          ...(format === "locale"
            ? hourCycle === undefined
              ? {}
              : { hourCycle }
            : { hourCycle: format === "24-hour" ? "h23" : "h12" }),
        },
      );
      return (ms: number) => formatter.format(ms);
    }),
  );

  const destroy = (kind: Kind) => {
    const current = open[kind];
    delete open[kind];
    if (current && !current.window.isDestroyed()) current.window.destroy();
  };

  const place = (window: Electron.BrowserWindow, kind: Kind) => {
    const { workArea } = Electron.screen.getDisplayNearestPoint(
      Electron.screen.getCursorScreenPoint(),
    );
    const [width = 0, height = 0] = window.getSize();
    window.setPosition(
      kind === "popup"
        ? Math.round(workArea.x + (workArea.width - width) / 2)
        : workArea.x + workArea.width - width - EDGE,
      kind === "popup"
        ? Math.round(workArea.y + Math.max(0, workArea.height - height) / 3)
        : workArea.y + EDGE,
    );
  };

  const create = Effect.fn("DesktopMeetingPopup.create")(function* (kind: Kind, title: string) {
    const size = kind === "popup" ? POPUP_SIZE : NOTICE_SIZE;
    const window = yield* windows.create(
      {
        ...size,
        title,
        useContentSize: true,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        autoHideMenuBar: true,
        // A panel takes clicks without bringing the app forward, also over full-screen apps.
        ...(platform === "darwin" ? { type: "panel" as const } : {}),
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          javascript: false,
          enablePreferredSizeMode: true,
        },
      },
      { auxiliary: true },
    );
    window.setAlwaysOnTop(true, platform === "darwin" ? "floating" : "normal");
    window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      // Electron's temporary UIElement transformation would remove the app from the Dock.
      skipTransformProcessType: true,
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event, url) => {
      event.preventDefault();
      const action = meetingPopupAction(url);
      if (action !== null) runFork(act(action));
    });
    window.webContents.on("preferred-size-changed", (_event, preferred) => {
      if (window.isDestroyed()) return;
      const [width = size.width, height] = window.getContentSize();
      const next = Math.min(Math.ceil(preferred.height), MAX_HEIGHT);
      if (next === height) return;
      window.setContentSize(width, next);
      place(window, kind);
    });
    // Closed some other way than by its buttons, such as with the keyboard.
    window.once("closed", () => {
      if (open[kind]?.window !== window) return;
      delete open[kind];
      runFork(act(kind === "popup" ? "close" : "later"));
    });
    place(window, kind);
    return window;
  });

  const render = Effect.fn("DesktopMeetingPopup.render")(function* (
    kind: Kind,
    html: string | null,
  ) {
    if (html === null) return destroy(kind);
    const current = open[kind];
    if (current && !current.window.isDestroyed() && current.html === html) {
      // A theme change paints every window's background, which would square off the card.
      current.window.setBackgroundColor("#00000000");
      return;
    }
    const window =
      current && !current.window.isDestroyed()
        ? current.window
        : yield* create(kind, "Eir").pipe(Effect.orDie);
    open[kind] = { window, html };
    yield* Effect.tryPromise({
      try: () => window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`),
      catch: (cause) => new MeetingWindowError({ cause }),
    }).pipe(
      Effect.tap(() =>
        // Inactive: the pop-up must not take the keyboard from what the user is typing.
        Effect.sync(() => {
          if (!window.isDestroyed() && !window.isVisible()) window.showInactive();
        }),
      ),
      Effect.catchCause((cause) => Effect.logWarning("Could not show a meeting window.", cause)),
    );
  });

  const sync = Effect.fnUntraced(function* (nowMs: number) {
    const formatTime = yield* timeFormat;
    yield* render(
      "popup",
      state.popup === null
        ? null
        : meetingPopupHtml(state.popup, nowMs, hasWisprFlow() ? openWisprFlow : null, formatTime),
    );
    yield* render(
      "notice",
      state.notice === null ? null : meetingNoticeHtml(state.notice, formatTime),
    );
  });

  const advance = Effect.fnUntraced(function* (nowMs: number) {
    if (yield* Ref.get(desktopState.quitting)) return;
    const next = advanceMeetingReminders(state, input, nowMs);
    const remembered = next.memory !== state.memory;
    state = next;
    if (remembered) yield* save;
    yield* sync(nowMs);
  });

  const tick = (nowMs: number) => lock.withPermit(advance(nowMs));
  const tickNow = Clock.currentTimeMillis.pipe(Effect.flatMap(tick));

  const act: (action: MeetingPopupAction) => Effect.Effect<void> = Effect.fn(
    "DesktopMeetingPopup.act",
  )(function* (action) {
    yield* lock.withPermit(
      Effect.gen(function* () {
        const { popup, notice } = state;
        if (action === "wispr") {
          openWisprFlow = !openWisprFlow;
          yield* save;
        } else if (action === "join" || action === "close") {
          state = { ...state, popup: null };
          const url = action === "join" && popup !== null ? meetingJoinUrl(popup.joinUrl) : null;
          if (url === null) return;
          // Wispr Flow first, so the call ends up in front.
          if (openWisprFlow && hasWisprFlow()) {
            yield* Effect.tryPromise({
              try: () => Electron.shell.openExternal(WISPR_FLOW_URL),
              catch: (cause) => new MeetingWindowError({ cause }),
            }).pipe(Effect.ignore);
          }
          yield* shell.openExternal(url);
        } else {
          state = { ...state, notice: null };
          if (action !== "tasks" || notice === null) return;
          openRequest = notice.meetingId;
          yield* desktopWindow.activate.pipe(
            Effect.catchCause((cause) => Effect.logWarning("Could not open the app.", cause)),
          );
          // A window that was just created asks for the request itself once it has loaded.
          const main = yield* windows.main;
          if (Option.isSome(main)) main.value.webContents.send(MEETING_REMINDER_OPEN_CHANNEL);
        }
      }),
    );
    yield* tickNow;
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      destroy("popup");
      destroy("notice");
    }),
  );
  yield* runMeetingReminderClock(tick).pipe(Effect.forkScoped);

  return DesktopMeetingPopup.of({
    update: Effect.fn("DesktopMeetingPopup.update")(function* (next) {
      input = next;
      yield* tickNow;
    }),
    takeOpenRequest: Effect.sync(() => {
      const request = openRequest;
      openRequest = null;
      return request;
    }),
  });
});

export const layer = Layer.effect(DesktopMeetingPopup, make);
