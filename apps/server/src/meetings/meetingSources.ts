import type { McpServerConfig, ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import type {
  MeetingLink,
  MeetingSource,
  MeetingTurn,
  UpcomingMeeting,
} from "@t3tools/contracts/meetings";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import type * as McpToolClient from "../mcp/McpToolClient.ts";

export interface FoundMeeting {
  readonly externalId: string;
  readonly title: string;
  readonly startedAt: string;
  readonly links: ReadonlyArray<MeetingLink>;
}

export interface MeetingText {
  readonly people: ReadonlyArray<string>;
  /** Notes someone or something already made of it; the full words are in `text`. */
  readonly notes: string;
  readonly text: string;
  readonly turns: ReadonlyArray<MeetingTurn>;
  readonly endedAt: string | null;
}

export type UpcomingEvent = Omit<UpcomingMeeting, "openTasks">;

/** A place meetings come from: a tool server Eir signs in to, which its agents also get. */
export interface MeetingSourceDefinition {
  readonly source: MeetingSource;
  readonly serverName: string;
  readonly url: string;
  /** Its sign-in server registers no apps itself, so the user makes a client once. */
  readonly client: {
    readonly issuer: string;
    readonly tokenEndpoint: string;
    readonly scopes: ReadonlyArray<string>;
  } | null;
  readonly everyMs: number;
  /** The signed-in user's name, when the server says it. */
  readonly accountName: (session: McpToolClient.McpToolSession) => string | null;
  readonly find: (
    session: McpToolClient.McpToolSession,
    since: DateTime.Utc,
  ) => Effect.Effect<
    ReadonlyArray<FoundMeeting>,
    McpToolClient.McpToolClientError | Schema.SchemaError
  >;
  readonly read: (
    session: McpToolClient.McpToolSession,
    externalId: string,
  ) => Effect.Effect<MeetingText, McpToolClient.McpToolClientError | Schema.SchemaError>;
  /** Meetings that have not ended, where the source knows them. */
  readonly upcoming?: (
    session: McpToolClient.McpToolSession,
  ) => Effect.Effect<ReadonlyArray<UpcomingEvent>, McpToolClient.McpToolClientError>;
}

const WisprMeetings = Schema.Struct({
  meetings: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.optionalKey(Schema.NullOr(Schema.String)),
      start: Schema.optionalKey(Schema.NullOr(Schema.String)),
      modified_at: Schema.String,
      finalized: Schema.optionalKey(Schema.Boolean),
      has_transcript: Schema.optionalKey(Schema.Boolean),
      share_link: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});
const decodeWisprMeetings = Schema.decodeUnknownEffect(WisprMeetings);

const WisprMeeting = Schema.Struct({
  attendees: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  content: Schema.optionalKey(Schema.NullOr(Schema.String)),
  summary: Schema.optionalKey(Schema.NullOr(Schema.String)),
  transcript: Schema.optionalKey(Schema.NullOr(Schema.String)),
  end: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const decodeWisprMeeting = Schema.decodeUnknownEffect(WisprMeeting);

const TRANSCRIPT_PART = 40_000;
/** Several hours of talk. Past it the start is what gets read. */
const TRANSCRIPT_PARTS_MAX = 15;

/**
 * One part of a transcript without the server's own markers, and where the next part starts. The
 * marker is only read at the very end, where words someone said can't imitate it.
 */
export function transcriptPart(raw: string): {
  readonly text: string;
  readonly next: number | null;
} {
  const body = raw.replace(/^<<<[^\n]*>>>\n/, "").replace(/\n?<<<END TRANSCRIPT>>>\s*$/, "");
  const marker =
    /\n*\(\.\.\.truncated, \d+ chars remaining; continue with view_transcript\.start_char=(\d+)\.\.\.\)\s*$/.exec(
      body,
    );
  return marker === null
    ? { text: body, next: null }
    : { text: body.slice(0, marker.index), next: Number(marker[1]) };
}

const HOSTS: ReadonlyArray<readonly [MeetingLink["kind"], RegExp]> = [
  ["call", /^https:\/\/(meet\.google\.com|([a-z0-9-]+\.)?zoom\.us|teams\.(microsoft|live)\.com)\//],
  ["calendar", /^https:\/\/(calendar\.google\.com\/|www\.google\.com\/calendar\/)/],
  ["file", /^https:\/\/(docs|drive)\.google\.com\//],
];
const LINKS_MAX = 12;

/** Addresses in what was written. Anyone can write one, so only well-known hosts are kept. */
export function meetingLinks(text: string): ReadonlyArray<MeetingLink> {
  const urls = new Set(
    (text.match(/https:\/\/[^\s<>()[\]"'`]+/g) ?? []).map((url) => url.replace(/[.,;:!?*]+$/, "")),
  );
  return [...urls]
    .flatMap((url) => {
      const kind = HOSTS.find(([, host]) => host.test(url))?.[0];
      return kind === undefined ? [] : [{ kind, url }];
    })
    .slice(0, LINKS_MAX);
}

const clock = String.raw`\d{1,2}:\d{2}(?::\d{2})?`;
const TURN = new RegExp(
  `^(?:[\\[(]?(${clock})[\\])]?\\s+)?([^:\\n]{1,60}?)(?:\\s*[\\[(](${clock})[\\])])?:\\s+(.*)$`,
);

/** A transcript as who said what. A line that names nobody belongs to the one before it. */
export function transcriptTurns(text: string): ReadonlyArray<MeetingTurn> {
  const turns: Array<MeetingTurn> = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const match = TURN.exec(line.trim());
    const last = turns.at(-1);
    if (match !== null) {
      turns.push({ speaker: match[2]!, saidAt: match[1] ?? match[3] ?? null, text: match[4]! });
    } else if (last === undefined) {
      turns.push({ speaker: null, saidAt: null, text: line.trim() });
    } else {
      turns[turns.length - 1] = { ...last, text: `${last.text}\n${line.trim()}` };
    }
  }
  return turns;
}

const textOf = (value: unknown, ...keys: ReadonlyArray<string>): string | null => {
  if (!Predicate.isObject(value)) return null;
  for (const key of keys) {
    const found = (value as Record<string, unknown>)[key];
    if (typeof found === "string" && found.trim() !== "") return found.trim();
  }
  return null;
};

export const personNames = (people: unknown): ReadonlyArray<string> =>
  Array.isArray(people)
    ? people.flatMap((person: unknown) => {
        const name =
          typeof person === "string"
            ? person.trim()
            : textOf(person, "name", "display_name", "displayName", "email");
        return name === null || name === "" ? [] : [name];
      })
    : [];

const isoOf = (value: unknown, ...keys: ReadonlyArray<string>): string | null => {
  if (!Predicate.isObject(value)) return null;
  for (const key of keys) {
    const found = (value as Record<string, unknown>)[key];
    const raw = typeof found === "string" ? found : textOf(found, "dateTime", "date_time");
    const time = raw === null ? Option.none() : DateTime.make(raw);
    if (Option.isSome(time)) return DateTime.formatIso(time.value);
  }
  return null;
};

/**
 * The calendar answer's shape is not confirmed against a real account, so each field is looked for
 * under the likely names. `unread` counts entries that had no usable id or start.
 */
export function upcomingEvents(answer: unknown): {
  readonly events: ReadonlyArray<UpcomingEvent>;
  readonly unread: number;
} {
  const record = Predicate.isObject(answer) ? (answer as Record<string, unknown>) : {};
  const entries = Array.isArray(answer)
    ? answer
    : [record.events, record.meetings, record.results].find(Array.isArray);
  if (entries === undefined) return { events: [], unread: 1 };
  const events = entries.flatMap((entry: unknown): ReadonlyArray<UpcomingEvent> => {
    const id = textOf(entry, "id", "event_id", "calendar_event_id", "meeting_id");
    const startsAt = isoOf(entry, "start", "start_time", "starts_at", "startTime");
    if (id === null || startsAt === null) return [];
    const link = textOf(
      entry,
      "join_url",
      "meeting_url",
      "conference_url",
      "video_link",
      "meeting_link",
      "hangoutLink",
    );
    const location = textOf(entry, "location") ?? "";
    return [
      {
        id,
        title: textOf(entry, "title", "summary", "name") ?? "",
        startsAt,
        endsAt:
          isoOf(entry, "end", "end_time", "ends_at", "endTime") ??
          DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(startsAt), { minutes: 30 })),
        joinUrl:
          meetingLinks(`${link ?? ""} ${location}`).find(({ kind }) => kind === "call")?.url ??
          null,
        people: personNames(
          (entry as Record<string, unknown>).attendees ??
            (entry as Record<string, unknown>).participants,
        ),
      },
    ];
  });
  return {
    events: events.toSorted((left, right) => left.startsAt.localeCompare(right.startsAt)),
    unread: entries.length - events.length,
  };
}

const wisprFlow: MeetingSourceDefinition = {
  source: "wispr-flow",
  serverName: "wispr-flow",
  url: "https://api.wisprflow.ai/connect/mcp",
  client: null,
  everyMs: 5 * 60_000,
  accountName: (session) =>
    /authenticated user is "([^"]{1,80})"/.exec(session.instructions)?.[1] ?? null,
  find: Effect.fn("wisprFlow.find")(function* (session, since) {
    const { meetings } = yield* session
      .call("search_meetings", {
        sort: "start",
        since: DateTime.formatIso(since),
        until: DateTime.formatIso(yield* DateTime.now),
        limit: 200,
      })
      .pipe(Effect.flatMap(decodeWisprMeetings));
    return meetings.flatMap((meeting) =>
      meeting.finalized === true && meeting.has_transcript === true
        ? [
            {
              externalId: meeting.id,
              title: meeting.title ?? "",
              startedAt: meeting.start ?? meeting.modified_at,
              links: meeting.share_link ? [{ kind: "note" as const, url: meeting.share_link }] : [],
            },
          ]
        : [],
    );
  }),
  read: Effect.fn("wisprFlow.read")(function* (session, externalId) {
    let text = "";
    let start = 0;
    let first: typeof WisprMeeting.Type | undefined;
    for (let part = 0; part < TRANSCRIPT_PARTS_MAX; part += 1) {
      const meeting = yield* session
        .call("get_meeting", {
          meeting_id: externalId,
          view_transcript: { start_char: start, char_limit: TRANSCRIPT_PART },
          ...(part === 0 ? {} : { view_content: { start_char: 0, char_limit: 1 } }),
        })
        .pipe(Effect.flatMap(decodeWisprMeeting));
      first ??= meeting;
      const { text: words, next } = transcriptPart(meeting.transcript ?? "");
      text += words;
      if (next === null || next <= start) break;
      start = next;
    }
    return {
      people: personNames(first?.attendees),
      notes: [first?.summary, first?.content].filter(Boolean).join("\n\n"),
      text,
      turns: transcriptTurns(text),
      endedAt: isoOf(first, "end"),
    };
  }),
  upcoming: Effect.fn("wisprFlow.upcoming")(function* (session) {
    const answer = yield* session.call("list_upcoming_meetings", {
      window_hours: 48,
      limit: 50,
    });
    const { events, unread } = upcomingEvents(answer);
    if (unread > 0) {
      yield* Effect.logWarning("Part of the calendar answer did not fit", {
        unread,
        keys: Predicate.isObject(answer) ? Object.keys(answer) : typeof answer,
      });
    }
    return events;
  }),
};

const GmailThreads = Schema.Struct({
  threads: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        viewUrl: Schema.optionalKey(Schema.String),
        messages: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              subject: Schema.optionalKey(Schema.String),
              date: Schema.optionalKey(Schema.String),
              viewUrl: Schema.optionalKey(Schema.String),
            }),
          ),
        ),
      }),
    ),
  ),
});
const decodeGmailThreads = Schema.decodeUnknownEffect(GmailThreads);

const GmailThread = Schema.Struct({
  messages: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        sender: Schema.optionalKey(Schema.String),
        date: Schema.optionalKey(Schema.String),
        toRecipients: Schema.optionalKey(Schema.Array(Schema.String)),
        plaintextBody: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});
const decodeGmailThread = Schema.decodeUnknownEffect(GmailThread);

const NOTE_SENDERS = [
  "gemini-notes@google.com",
  "fireflies.ai",
  "otter.ai",
  "read.ai",
  "fathom.video",
  "tldv.io",
  "granola.ai",
  "wisprflow.ai",
];
const NOTE_SUBJECTS = [
  '"meeting notes"',
  '"meeting summary"',
  '"meeting recap"',
  '"notes from"',
  '"minutes of"',
  "MoM",
  '"action items"',
];

/** Wide on purpose: what isn't about a meeting is dropped after it is read. */
export const meetingNotesQuery = (since: DateTime.Utc) =>
  [
    `after:${DateTime.formatIso(since).slice(0, 10).replaceAll("-", "/")}`,
    "-in:sent",
    `{${[
      ...NOTE_SENDERS.map((sender) => `from:${sender}`),
      ...NOTE_SUBJECTS.map((subject) => `subject:${subject}`),
    ].join(" ")}}`,
  ].join(" ");

const gmail: MeetingSourceDefinition = {
  source: "email",
  serverName: "gmail",
  url: "https://gmailmcp.googleapis.com/mcp/v1",
  client: {
    issuer: "https://accounts.google.com",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    // Everything the server's tools need: read, send, reply, label, trash and filters.
    scopes: [
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.compose",
      "https://www.googleapis.com/auth/gmail.modify",
      "https://www.googleapis.com/auth/gmail.settings.basic",
    ],
  },
  everyMs: 5 * 60_000,
  accountName: () => null,
  find: Effect.fn("gmail.find")(function* (session, since) {
    const { threads } = yield* session
      .call("search_threads", { query: meetingNotesQuery(since), pageSize: 50 })
      .pipe(Effect.flatMap(decodeGmailThreads));
    const now = DateTime.formatIso(yield* DateTime.now);
    return (threads ?? []).map((thread) => {
      const message = thread.messages?.[0];
      return {
        externalId: thread.id,
        title: message?.subject ?? "",
        startedAt: message?.date ?? now,
        links: [thread.viewUrl ?? message?.viewUrl].flatMap((url) =>
          url === undefined ? [] : [{ kind: "email" as const, url }],
        ),
      };
    });
  }),
  read: Effect.fn("gmail.read")(function* (session, externalId) {
    const { messages } = yield* session
      .call("get_thread", { threadId: externalId, messageFormat: "PLAIN_TEXT" })
      .pipe(Effect.flatMap(decodeGmailThread));
    return {
      people: [
        ...new Set(
          (messages ?? []).flatMap(({ sender }) => (sender === undefined ? [] : [sender])),
        ),
      ],
      notes: "",
      endedAt: null,
      turns: (messages ?? []).map(({ sender, plaintextBody }) => ({
        speaker: sender ?? null,
        saidAt: null,
        text: plaintextBody ?? "",
      })),
      text: (messages ?? [])
        .map(({ sender, date, plaintextBody }) =>
          `From: ${sender ?? ""}\nDate: ${date ?? ""}\n\n${plaintextBody ?? ""}`.trim(),
        )
        .join("\n\n---\n\n"),
    };
  }),
};

export const MEETING_SOURCES: ReadonlyArray<MeetingSourceDefinition> = [wisprFlow, gmail];

export const meetingSourceDefinition = (source: MeetingSource) =>
  source === "email" ? gmail : wisprFlow;

/** The environment's server at the source's address, whatever the user named it. */
export function findSourceServer(
  servers: Readonly<Record<string, McpServerConfig>>,
  definition: MeetingSourceDefinition,
): { readonly server: ResolvedMcpServer; readonly enabled: boolean } | undefined {
  const found = Option.fromUndefinedOr(
    Object.entries(servers).find(
      ([, { transport }]) => transport.type === "http" && transport.url === definition.url,
    ),
  );
  return Option.getOrUndefined(
    Option.map(found, ([name, { transport, enabled }]) => ({
      server: { name, transport },
      enabled,
    })),
  );
}
