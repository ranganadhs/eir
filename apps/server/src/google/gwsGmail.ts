import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { McpToolClientError, type McpToolSession } from "../mcp/McpToolClient.ts";

/** Runs one `gws` command and gives back the JSON it printed. */
export type GwsJson = (args: ReadonlyArray<string>) => Effect.Effect<unknown, McpToolClientError>;

export const params = (value: object) => ["--params", encodeJson(value)];
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const unexpected = (cause: unknown) =>
  new McpToolClientError({
    server: "gws",
    reason: "failed",
    detail: "Google sent an answer Eir could not read.",
    cause,
  });

export const decodeAnswer =
  <S extends Schema.Codec<unknown, unknown>>(schema: S) =>
  (answer: unknown) =>
    Schema.decodeUnknownEffect(schema)(answer).pipe(Effect.mapError(unexpected));

interface Part {
  readonly mimeType?: string | undefined;
  readonly headers?: ReadonlyArray<{ readonly name: string; readonly value: string }> | undefined;
  readonly body?: { readonly data?: string | undefined } | undefined;
  readonly parts?: ReadonlyArray<Part> | undefined;
}

const Part: Schema.Codec<Part> = Schema.Struct({
  mimeType: Schema.optionalKey(Schema.String),
  headers: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
  ),
  body: Schema.optionalKey(Schema.Struct({ data: Schema.optionalKey(Schema.String) })),
  parts: Schema.optionalKey(Schema.Array(Schema.suspend((): Schema.Codec<Part> => Part))),
});

const Message = Schema.Struct({
  id: Schema.String,
  snippet: Schema.optionalKey(Schema.String),
  labelIds: Schema.optionalKey(Schema.Array(Schema.String)),
  internalDate: Schema.optionalKey(Schema.String),
  payload: Schema.optionalKey(Part),
});

const MessageList = Schema.Struct({
  messages: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, threadId: Schema.String })),
  ),
});
const Thread = Schema.Struct({ messages: Schema.optionalKey(Schema.Array(Message)) });
const SendAs = Schema.Struct({
  sendAs: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        isDefault: Schema.optionalKey(Schema.Boolean),
        signature: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});

const fromBase64 = (data: string) => Buffer.from(data, "base64url").toString("utf8");

export const plainFromHtml = (html: string) =>
  html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, "")
    .replace(/<(br|\/p|\/div|\/tr|\/li)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();

const textOfType = (part: Part, type: string): string | undefined => {
  if (part.mimeType === type && part.body?.data !== undefined) return fromBase64(part.body.data);
  for (const child of part.parts ?? []) {
    const found = textOfType(child, type);
    if (found !== undefined) return found;
  }
  return undefined;
};

const header = (message: typeof Message.Type, name: string) =>
  message.payload?.headers?.find((entry) => entry.name.toLowerCase() === name)?.value;

/** A Gmail API message in the shape the Gmail tool server answers with. */
export function mailShape(message: typeof Message.Type, url: string) {
  const sent = Option.map(
    DateTime.make(Number(message.internalDate ?? Number.NaN)),
    DateTime.formatIso,
  );
  const date = Option.getOrUndefined(sent) ?? header(message, "date");
  const sender = header(message, "from");
  const subject = header(message, "subject");
  const to = header(message, "to");
  const body =
    message.payload === undefined
      ? undefined
      : (textOfType(message.payload, "text/plain") ??
        Option.getOrUndefined(
          Option.map(
            Option.fromUndefinedOr(textOfType(message.payload, "text/html")),
            plainFromHtml,
          ),
        ));
  return {
    id: message.id,
    viewUrl: url,
    ...(sender === undefined ? {} : { sender }),
    ...(subject === undefined ? {} : { subject }),
    ...(date === undefined ? {} : { date }),
    ...(to === undefined ? {} : { toRecipients: to.split(",").map((entry) => entry.trim()) }),
    ...(body === undefined ? {} : { plaintextBody: body }),
    ...(message.snippet === undefined ? {} : { snippet: message.snippet }),
    ...(message.labelIds === undefined ? {} : { labelIds: message.labelIds }),
  };
}

const threadUrl = (account: string | null, threadId: string) =>
  `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(account ?? "0")}#all/${threadId}`;

const SearchInput = Schema.Struct({ query: Schema.String, pageSize: Schema.Number });
const ThreadInput = Schema.Struct({ threadId: Schema.String });
const ReplyInput = Schema.Struct({
  messageId: Schema.String,
  body: Schema.String,
  includeSignature: Schema.optionalKey(Schema.Boolean),
});

/**
 * `gws` behind the calls Eir makes to the Gmail tool server, so mail and meeting notes are read the
 * same way whichever sign-in the user has.
 */
export function gmailSession(input: {
  readonly json: GwsJson;
  readonly account: string | null;
  /** Also fetch subject and date for each search hit, which meeting notes are listed by. */
  readonly headers: boolean;
  /** Subjects already fetched, by message id. */
  readonly seen: Map<string, { readonly subject: string; readonly date: string }>;
}): McpToolSession {
  const { json, account, seen } = input;

  const headersOf = Effect.fnUntraced(function* (threadId: string, messageId: string) {
    const known = seen.get(messageId);
    if (known !== undefined) return known;
    const { messages } = yield* json([
      "gmail",
      "users",
      "threads",
      "get",
      ...params({
        userId: "me",
        id: threadId,
        format: "metadata",
        metadataHeaders: ["Subject", "Date", "From"],
      }),
    ]).pipe(Effect.flatMap(decodeAnswer(Thread)));
    const first = messages?.[0];
    const shaped = first === undefined ? undefined : mailShape(first, "");
    const found = { subject: shaped?.subject ?? "", date: shaped?.date ?? "" };
    seen.set(messageId, found);
    return found;
  });

  const search = Effect.fnUntraced(function* (query: string, pageSize: number) {
    // Messages rather than threads: only they say which email in a thread is the newest.
    const { messages } = yield* json([
      "gmail",
      "users",
      "messages",
      "list",
      ...params({ userId: "me", q: query, maxResults: pageSize }),
    ]).pipe(Effect.flatMap(decodeAnswer(MessageList)));
    const newest = new Map<string, string>();
    for (const { id, threadId } of messages ?? []) {
      if (!newest.has(threadId)) newest.set(threadId, id);
    }
    const threads = yield* Effect.forEach([...newest], ([threadId, id]) =>
      Effect.gen(function* () {
        const viewUrl = threadUrl(account, threadId);
        if (!input.headers) return { id: threadId, viewUrl, messages: [{ id }] };
        const found = yield* headersOf(threadId, id);
        return {
          id: threadId,
          viewUrl,
          messages: [{ id, subject: found.subject, ...(found.date ? { date: found.date } : {}) }],
        };
      }),
    );
    return { threads };
  });

  const thread = Effect.fnUntraced(function* (threadId: string) {
    const { messages } = yield* json([
      "gmail",
      "users",
      "threads",
      "get",
      ...params({ userId: "me", id: threadId, format: "full" }),
    ]).pipe(Effect.flatMap(decodeAnswer(Thread)));
    return {
      messages: (messages ?? []).map((message) => mailShape(message, threadUrl(account, threadId))),
    };
  });

  const signature = json([
    "gmail",
    "users",
    "settings",
    "sendAs",
    "list",
    ...params({ userId: "me" }),
  ]).pipe(
    Effect.flatMap(decodeAnswer(SendAs)),
    Effect.map(({ sendAs }) =>
      plainFromHtml(sendAs?.find((entry) => entry.isDefault === true)?.signature ?? ""),
    ),
  );

  const reply = Effect.fnUntraced(function* (request: typeof ReplyInput.Type) {
    const signed = request.includeSignature === true ? yield* signature : "";
    const body = signed === "" ? request.body : `${request.body}\n\n${signed}`;
    // `--flag=value`, so text that starts with a dash is never taken for another flag.
    return yield* json(["gmail", "+reply", `--message-id=${request.messageId}`, `--body=${body}`]);
  });

  return {
    instructions: "",
    call: (tool, request) => {
      if (tool === "search_threads") {
        return decodeAnswer(SearchInput)(request).pipe(
          Effect.flatMap(({ query, pageSize }) => search(query, pageSize)),
        );
      }
      if (tool === "get_thread") {
        return decodeAnswer(ThreadInput)(request).pipe(
          Effect.flatMap(({ threadId }) => thread(threadId)),
        );
      }
      if (tool === "reply") return decodeAnswer(ReplyInput)(request).pipe(Effect.flatMap(reply));
      return Effect.fail(unexpected(tool));
    },
  };
}

const Events = Schema.Struct({
  items: Schema.optionalKey(Schema.Array(Schema.Record(Schema.String, Schema.Unknown))),
});

/** The next two days of the user's own calendar, without all-day entries. */
export const calendarEvents = Effect.fn("GoogleCalendar.events")(function* (json: GwsJson) {
  const now = yield* DateTime.now;
  const { items } = yield* json([
    "calendar",
    "events",
    "list",
    ...params({
      calendarId: "primary",
      timeMin: DateTime.formatIso(now),
      timeMax: DateTime.formatIso(DateTime.add(now, { hours: 48 })),
      singleEvents: true,
      orderBy: "startTime",
      maxResults: 50,
    }),
  ]).pipe(Effect.flatMap(decodeAnswer(Events)));
  return (items ?? []).filter(
    (event) => typeof event.start === "object" && event.start !== null && "dateTime" in event.start,
  );
});
