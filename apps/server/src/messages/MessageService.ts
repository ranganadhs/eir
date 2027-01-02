import {
  isChatMessage,
  MailId,
  MailMessage,
  MessagesError,
  type MessagesDraftInput,
  type MessagesIdInput,
  type MessagesRemindInput,
  type MessagesReminderInput,
  type MessagesSendInput,
  type MessagesSetStateInput,
  type MessagesSnapshot,
  Reminder,
  ReminderId,
} from "@t3tools/contracts/messages";
import type { GoogleBrowserApp } from "@t3tools/contracts/desktopGoogle";
import { readyClaudeSelection, TRIAGE_MODEL } from "@t3tools/contracts/lead";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as GoogleService from "../google/GoogleService.ts";
import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import * as McpToolClient from "../mcp/McpToolClient.ts";
import { findSourceServer, meetingSourceDefinition } from "../meetings/meetingSources.ts";
import * as DesktopBrowserChannel from "../preview/DesktopBrowserChannel.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import {
  answers,
  bareSubject,
  isSkipped,
  mailFromChat,
  mailFromNotification,
  mailFromThread,
  mailPrompt,
  mailQuery,
  MailThread,
  MailThreads,
  filled,
} from "./mail.ts";

const EVERY_MS = 5 * 60_000;
/** A first check must not send a whole inbox to a model; email and chat each have this. */
const READ_PER_CHECK = 15;
const LISTED = 200;

/**
 * Reads new email and Google Chat, sorts them and suggests replies, through the `gws` sign-in or
 * else the Gmail one the meetings use. A reply leaves only through `send`, with the text the user
 * saw.
 */
export class MessageService extends Context.Service<
  MessageService,
  {
    readonly subscribe: () => Stream.Stream<MessagesSnapshot, MessagesError>;
    readonly checkNow: Effect.Effect<void>;
    /** Sorts one notification from the desktop's Google windows. Its text is untrusted. */
    readonly receive: (notification: {
      readonly app: GoogleBrowserApp;
      readonly title: string;
      readonly body: string;
    }) => Effect.Effect<void>;
    /** Writes down a new mail for the user to send or not. It sends nothing. */
    readonly compose: (input: {
      readonly to: string;
      readonly subject: string;
      readonly text: string;
    }) => Effect.Effect<MailId, MessagesError>;
    readonly draft: (input: MessagesDraftInput) => Effect.Effect<void, MessagesError>;
    readonly send: (input: MessagesSendInput) => Effect.Effect<void, MessagesError>;
    readonly setState: (input: MessagesSetStateInput) => Effect.Effect<void, MessagesError>;
    /** Reads one again, after a failed try. */
    readonly read: (input: MessagesIdInput) => Effect.Effect<void, MessagesError>;
    readonly remind: (input: MessagesRemindInput) => Effect.Effect<void, MessagesError>;
    readonly removeReminder: (input: MessagesReminderInput) => Effect.Effect<void, MessagesError>;
    readonly reminderShown: (input: MessagesReminderInput) => Effect.Effect<void, MessagesError>;
  }
>()("t3/messages/MessageService") {}

const decodeMails = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ value: Schema.fromJsonString(MailMessage) })),
);
const encodeMail = Schema.encodeEffect(Schema.fromJsonString(MailMessage));
const decodeReminders = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ value: Schema.fromJsonString(Reminder) })),
);
const encodeReminder = Schema.encodeEffect(Schema.fromJsonString(Reminder));
const decodeThreads = Schema.decodeUnknownEffect(MailThreads);
const decodeThread = Schema.decodeUnknownEffect(MailThread);

/** A Gmail or Calendar notification is too short to reply from until its thread has been read. */
const needsThread = (mail: MailMessage) =>
  mail.browser !== undefined && mail.browser !== "chat" && mail.replyTo === undefined;

const isMessagesError = Schema.is(MessagesError);
const messageOf = (cause: unknown) =>
  Predicate.hasProperty(cause, "detail") && typeof cause.detail === "string"
    ? cause.detail
    : Predicate.hasProperty(cause, "message") && typeof cause.message === "string"
      ? cause.message
      : "Something went wrong.";
const failWith = (message: string) => (cause: unknown) =>
  isMessagesError(cause) ? cause : new MessagesError({ message, cause });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const tools = yield* McpToolClient.McpToolClient;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const fileSystem = yield* FileSystem.FileSystem;
  const scheduler = yield* Scheduler.Scheduler;
  const google = yield* GoogleService.GoogleService;
  const desktop = yield* DesktopBrowserChannel.DesktopBrowserChannel;

  const changes = yield* PubSub.sliding<void>(1);
  const changed = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  let checking = false;
  let checkedAt: string | null = null;
  let error: string | null = null;
  let nextAt = 0;
  let signedInAt: number | null = null;
  let received = 0;
  /** What was just notified, as one message can come from two windows. */
  const heard = new Map<string, number>();

  const allMails = sql`
    SELECT message_json AS "value" FROM mail_messages ORDER BY received_at DESC
  `.pipe(
    Effect.flatMap(decodeMails),
    Effect.map((rows) => rows.map(({ value }) => value)),
  );
  const allReminders = sql`
    SELECT reminder_json AS "value" FROM reminders ORDER BY remind_at
  `.pipe(
    Effect.flatMap(decodeReminders),
    Effect.map((rows) => rows.map(({ value }) => value)),
  );
  const save = Effect.fnUntraced(function* (mail: MailMessage) {
    const json = yield* encodeMail(mail);
    yield* sql`
      INSERT INTO mail_messages (mail_id, received_at, message_json)
      VALUES (${mail.id}, ${mail.receivedAt}, ${json})
      ON CONFLICT (mail_id) DO UPDATE SET received_at = ${mail.receivedAt}, message_json = ${json}
    `;
    yield* changed;
  });
  const mailById = Effect.fnUntraced(function* (id: string) {
    const mail = (yield* allMails).find((candidate) => candidate.id === id);
    if (mail === undefined) {
      return yield* new MessagesError({ message: "That message is no longer here." });
    }
    return mail;
  });

  /** Where email is read from: the `gws` sign-in, else the Gmail server the meetings use. */
  const mailSource = Effect.gen(function* () {
    const settings = yield* settingsService.getSettings;
    const gws = yield* google.mail({ headers: false });
    if (gws !== null) {
      return { ...gws, settings, open: Effect.succeed(gws.session) };
    }
    const rows = yield* sql<{ readonly connectedAt: string }>`
      SELECT connected_at AS "connectedAt" FROM meeting_sources WHERE source = 'email'
    `;
    const found = findSourceServer(settings.mcpServers, meetingSourceDefinition("email"));
    if (rows[0] === undefined || found === undefined || !found.enabled) return undefined;
    if (!(yield* oauth.holdsToken(found.server))) return undefined;
    return {
      connectedAt: rows[0].connectedAt,
      signedInAt: null,
      settings,
      open: tools.open(found.server),
    };
  });

  const snapshot = Effect.gen(function* () {
    const now = yield* DateTime.now;
    // "Nothing to do" leaves the list after a day. Hidden, not deleted: a check would read it again.
    const dayAgo = DateTime.formatIso(DateTime.subtract(now, { hours: 24 }));
    const messages = (yield* allMails)
      .filter(
        (mail) =>
          mail.status !== "read" ||
          mail.bucket !== "nothing" ||
          mail.needsUser === true ||
          mail.receivedAt >= dayAgo,
      )
      .slice(0, LISTED);
    const today = DateTime.formatIso(now).slice(0, 10);
    return {
      connected:
        (yield* mailSource) !== undefined || messages.some((mail) => mail.browser !== undefined),
      checking,
      checkedAt,
      error,
      messages,
      reminders: yield* allReminders,
      readToday: messages.filter(
        (mail) =>
          !isChatMessage(mail) && mail.status === "read" && mail.receivedAt.startsWith(today),
      ).length,
    };
  }).pipe(
    NodeSqliteClient.readOnly,
    Effect.mapError(failWith("Couldn't read your messages.")),
    Effect.withSpan("MessageService.snapshot"),
  );

  const ask = Effect.fnUntraced(function* (
    mail: MailMessage,
    change?: { readonly previous: string; readonly instruction: string },
  ) {
    const settings = yield* settingsService.getSettings;
    const today = DateTime.formatIso(yield* DateTime.now).slice(0, 10);
    const haiku = readyClaudeSelection(yield* providers.getProviders, TRIAGE_MODEL);
    return yield* Effect.scoped(
      Effect.gen(function* () {
        // Providers run in a working directory; what a stranger wrote must not reach a checkout.
        const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "eir-mail-" });
        return yield* textGeneration.generateMailTriage({
          cwd,
          prompt: mailPrompt(mail, {
            today,
            // A notification's preview is too little to answer from; its whole thread is not.
            // A Chat notification holds the message itself, so it is enough to draft from.
            writeReply:
              mail.browser === undefined || mail.browser === "chat"
                ? change !== undefined || settings.messagesWriteReplies
                : mail.replyTo !== undefined,
            style: settings.messagesReplyStyle,
            change,
          }),
          modelSelection:
            (mail.browser === undefined ? null : settings.googleModelSelection) ??
            haiku ??
            settings.defaultModelSelection ??
            settings.textGenerationModelSelection,
        });
      }),
    );
  });

  /** What the model makes of one, not yet saved. */
  const judge = Effect.fnUntraced(function* (mail: MailMessage) {
    const made = yield* ask(mail).pipe(
      Effect.map((result): MailMessage => ({
        ...mail,
        status: "read",
        error: null,
        bucket: result.bucket,
        line: filled(result.line),
        summary: filled(result.summary),
        facts: result.facts.slice(0, 3),
        task: filled(result.task),
        taskWhy: filled(result.taskWhy),
        remindOn: /^\d{4}-\d{2}-\d{2}$/.test(result.remindOn) ? result.remindOn : "",
        reply: needsThread(mail) ? "" : filled(result.reply),
        state:
          mail.browser !== undefined && result.bucket === "nothing" && !result.wake
            ? "ignored"
            : mail.state,
        needsUser: result.wake && mail.state === "open",
      })),
      Effect.catch((cause) =>
        // A notification's text must never reach the log, and an error can quote it.
        Effect.logWarning(
          "Couldn't read a message",
          mail.browser === undefined ? { cause } : {},
        ).pipe(
          Effect.as<MailMessage>({
            ...mail,
            status: "failed",
            error: messageOf(cause),
            needsUser: mail.state === "open",
          }),
        ),
      ),
    );
    return made;
  });
  const triage = Effect.fnUntraced(function* (mail: MailMessage) {
    yield* save(yield* judge(mail));
  });

  /** The user's new mails that this notification looks like an answer to. */
  const awaiting = (preview: string) =>
    allMails.pipe(
      Effect.map((mails) =>
        mails.filter(
          (other) =>
            other.outgoing === true &&
            other.state === "sent" &&
            other.answeredAt === undefined &&
            answers(preview, other.subject),
        ),
      ),
    );

  /**
   * Sorts a notification. For Gmail mail that wants an answer, or may answer one of the user's,
   * the desktop reads the whole thread and the reply is written from that.
   */
  const sortNotification = Effect.fnUntraced(function* (mail: MailMessage) {
    const preview = mail.turns[0]?.text ?? "";
    const asked = mail.browser === "gmail" ? yield* awaiting(preview) : [];
    const first = mail.replyTo === undefined ? yield* judge(mail) : mail;
    const settings = yield* settingsService.getSettings;
    const wantsReply = first.bucket === "reply" && settings.messagesWriteReplies;
    if (mail.browser === "chat" && wantsReply && first.reply !== "") {
      yield* save({ ...first, needsUser: first.state === "open" });
      return yield* desktop.googleAlert("A reply waits for your yes", `To ${first.from}`);
    }
    if (mail.browser !== "gmail" || (mail.replyTo === undefined && !wantsReply && !asked.length)) {
      return yield* save(first);
    }
    let full = first;
    if (full.replyTo === undefined) {
      // Reading opens the thread, which marks it read in Gmail.
      const read = yield* desktop.readGoogleThread({ from: mail.from, preview });
      if (!read.ok) {
        return yield* save({ ...first, note: read.problem, needsUser: first.state === "open" });
      }
      const { thread } = read;
      if (isSkipped(thread.address, settings.messagesSkip)) return yield* save(first);
      full = {
        ...first,
        from: thread.name,
        subject: bareSubject(thread.subject) === "" ? first.subject : thread.subject,
        replyTo: {
          threadId: thread.threadId,
          messageId: thread.messageId,
          subject: thread.subject,
          address: thread.address,
          name: thread.name,
          others: thread.others,
        },
        turns: thread.messages.map((message) => ({
          from: message.from,
          mine: message.mine,
          at: first.receivedAt,
          text: message.text,
          ...(message.html === undefined ? {} : { html: message.html }),
        })),
      };
    }
    const written = yield* judge(full);
    // Only the person a mail went to can answer it.
    const sent = asked.find((other) => other.replyTo?.address === full.replyTo?.address);
    if (sent !== undefined) {
      yield* save({ ...sent, answeredAt: mail.receivedAt });
      yield* desktop.googleAlert(
        `${written.from} answered your mail`,
        written.line || written.subject,
      );
    }
    // One card for a thread: the newest.
    for (const other of yield* allMails) {
      if (
        other.id !== written.id &&
        other.browser !== undefined &&
        other.outgoing !== true &&
        other.state === "open" &&
        other.replyTo?.threadId === written.replyTo?.threadId
      ) {
        yield* save({ ...other, state: "ignored", needsUser: false });
      }
    }
    const waits = written.reply !== "" && written.bucket === "reply";
    yield* save({
      ...written,
      reply: waits ? written.reply : "",
      line: sent ? `Answered your mail "${sent.subject}". ${written.line}` : written.line,
      state: sent || waits ? "open" : written.state,
      needsUser: sent !== undefined || waits || written.needsUser === true,
    });
    if (waits) {
      yield* desktop.googleAlert("A reply waits for your yes", `To ${written.from}`);
    }
  });

  const receive = Effect.fn("MessageService.receive")(
    function* (notification: {
      readonly app: GoogleBrowserApp;
      readonly title: string;
      readonly body: string;
      readonly caughtUp?: boolean;
    }) {
      const settings = yield* settingsService.getSettings;
      if (isSkipped(notification.title, settings.messagesSkip)) return;
      const now = yield* DateTime.now;
      received += 1;
      const mail = mailFromNotification({
        ...notification,
        id: `browser:${notification.app}:${DateTime.toEpochMillis(now)}:${received}`,
        now: DateTime.formatIso(now),
      });
      if (
        notification.caughtUp === true &&
        (yield* allMails).some(
          (other) =>
            other.browser === mail.browser &&
            bareSubject(other.subject) === bareSubject(mail.subject),
        )
      ) {
        return;
      }
      // Gmail shows chats too, so one message can be notified by two windows.
      const millis = DateTime.toEpochMillis(now);
      for (const [key, at] of heard) if (millis - at > 60_000) heard.delete(key);
      const key = `${mail.from}\u0000${mail.turns[0]?.text}`;
      if (heard.has(key)) return;
      heard.set(key, millis);
      yield* save(mail);
      yield* sortNotification(mail);
    },
    Effect.catchCause(() => Effect.logWarning("Couldn't keep a Google notification")),
  );

  const forget = Effect.gen(function* () {
    const { messagesKeepDays } = yield* settingsService.getSettings;
    if (messagesKeepDays === null) return;
    const before = DateTime.formatIso(
      DateTime.subtract(yield* DateTime.now, { days: messagesKeepDays }),
    );
    yield* sql`DELETE FROM mail_messages WHERE received_at < ${before}`;
  });

  const findMail = Effect.gen(function* () {
    const gmail = yield* mailSource;
    if (gmail === undefined || !gmail.settings.messagesRead) return;
    const session = yield* gmail.open;
    const since = DateTime.max(
      DateTime.subtract(DateTime.makeUnsafe(gmail.connectedAt), { days: 1 }),
      DateTime.subtract(yield* DateTime.now, { days: 7 }),
    );
    const { threads } = yield* session
      .call("search_threads", {
        query: mailQuery({ since, newsletters: gmail.settings.messagesShowNewsletters }),
        pageSize: 50,
      })
      .pipe(Effect.flatMap(decodeThreads));
    const known = new Map((yield* allMails).map((mail) => [mail.id as string, mail]));
    let read = 0;
    for (const thread of threads ?? []) {
      if (read === READ_PER_CHECK) break;
      const before = known.get(thread.id);
      const lastId = thread.messages?.at(-1)?.id;
      if (before !== undefined && (lastId === undefined || lastId === before.lastMessageId)) {
        continue;
      }
      const full = yield* session
        .call("get_thread", { threadId: thread.id, messageFormat: "PLAIN_TEXT" })
        .pipe(Effect.flatMap(decodeThread));
      const now = DateTime.formatIso(yield* DateTime.now);
      const found = mailFromThread({ id: thread.id, url: thread.viewUrl ?? null, now }, full);
      if (found === undefined || isSkipped(found.sender, gmail.settings.messagesSkip)) continue;
      // The list of a thread may show only some of its emails.
      if (before !== undefined && found.mail.lastMessageId === before.lastMessageId) continue;
      read += 1;
      yield* triage(found.mail);
    }
  });

  const findChat = Effect.gen(function* () {
    const chat = yield* google.chat;
    const settings = yield* settingsService.getSettings;
    if (chat === null || !settings.messagesReadChat) return;
    const since = DateTime.max(
      DateTime.subtract(DateTime.makeUnsafe(chat.connectedAt), { days: 1 }),
      DateTime.subtract(yield* DateTime.now, { days: 2 }),
    );
    const found = yield* chat.client.conversations(DateTime.formatIso(since));
    const known = new Map((yield* allMails).map((mail) => [mail.id as string, mail]));
    let read = 0;
    for (const conversation of found) {
      if (read === READ_PER_CHECK) break;
      const before = known.get(conversation.id);
      if (before?.lastMessageId === conversation.lastMessageId) continue;
      if (isSkipped(conversation.from, settings.messagesSkip)) continue;
      const mail = mailFromChat(conversation);
      // The user wrote last, so nothing waits and no model is asked.
      if (mail.state === "sent") {
        if (before !== undefined) {
          const { lastMessageId, receivedAt, turns } = mail;
          yield* save({
            ...before,
            lastMessageId,
            receivedAt,
            turns,
            state: "sent",
            needsUser: false,
          });
        }
        continue;
      }
      read += 1;
      yield* triage(mail);
    }
    yield* google.chatFailed(null);
  });

  const runDue = Effect.gen(function* () {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    // Signing in or out of `gws` is looked at straight away, not at the next check.
    const signedIn = (yield* google.mail({ headers: false }))?.signedInAt ?? null;
    if (nextAt > now && signedIn === signedInAt) return;
    nextAt = now + EVERY_MS;
    if (signedIn !== signedInAt) {
      signedInAt = signedIn;
      yield* changed;
    }
    yield* forget;
    if ((yield* mailSource) === undefined) return;
    checking = true;
    yield* changed;
    error = yield* findMail.pipe(
      Effect.as(null),
      Effect.catch((cause) =>
        Effect.logWarning("Couldn't check for email", { cause }).pipe(Effect.as(messageOf(cause))),
      ),
    );
    // Chat that is blocked or not set up must not hide email.
    yield* findChat.pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Couldn't check Google Chat", { cause }).pipe(
          Effect.andThen(google.chatFailed(messageOf(cause))),
        ),
      ),
    );
    checking = false;
    if (error === null) checkedAt = DateTime.formatIso(yield* DateTime.now);
    yield* changed;
  }).pipe(
    Effect.catch((cause) => Effect.logWarning("Couldn't check for email", { cause })),
    Effect.withSpan("MessageService.runDue"),
  );

  yield* scheduler.register("messages", runDue);

  return MessageService.of({
    subscribe: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          return Stream.concat(
            Stream.fromEffect(snapshot),
            Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => snapshot)),
          );
        }),
      ),
    receive,
    checkNow: Effect.sync(() => {
      nextAt = 0;
    }),
    compose: Effect.fn("MessageService.compose")(
      function* ({ to, subject, text }) {
        const address = to.trim().toLowerCase();
        if (!/^[^\s@<>,;:"]+@[^\s@<>,;:"]+\.[^\s@<>,;:"]+$/.test(address)) {
          return yield* new MessagesError({ message: "Give exactly one email address." });
        }
        if (subject.trim() === "" || text.trim() === "") {
          return yield* new MessagesError({ message: "The mail needs a subject and a text." });
        }
        const now = yield* DateTime.now;
        received += 1;
        const at = DateTime.formatIso(now);
        const id = MailId.make(`out:${DateTime.toEpochMillis(now)}:${received}`);
        yield* save({
          browser: "gmail",
          outgoing: true,
          id,
          lastMessageId: id,
          from: address,
          subject: subject.trim(),
          receivedAt: at,
          url: "https://mail.google.com/",
          status: "read",
          error: null,
          bucket: "reply",
          line: "A new mail waits for your yes.",
          summary: "",
          facts: [],
          task: "",
          taskWhy: "",
          remindOn: "",
          reply: text.trim(),
          replyTo: {
            threadId: "",
            messageId: "",
            subject: subject.trim(),
            address,
            name: address,
            others: [],
          },
          state: "open",
          turns: [],
        });
        yield* desktop.googleAlert("A mail waits for your yes", `To ${address}`);
        return id;
      },
      Effect.mapError(failWith("Couldn't keep that mail.")),
    ),
    draft: Effect.fn("MessageService.draft")(
      function* ({ id, instruction }) {
        const mail = yield* mailById(id);
        if (needsThread(mail)) {
          return yield* new MessagesError({ message: "Open it in Google to reply." });
        }
        const result = yield* ask(mail, { previous: mail.reply, instruction });
        if (result.reply.trim() === "") {
          return yield* new MessagesError({ message: "No reply came back. Try again." });
        }
        const { note: _, ...rest } = mail;
        yield* save({ ...rest, reply: result.reply.trim(), state: "open" });
      },
      Effect.mapError((cause) => failWith(messageOf(cause))(cause)),
    ),
    send: Effect.fn("MessageService.send")(
      function* ({ id, text }) {
        const mail = yield* mailById(id);
        if (mail.browser !== undefined) {
          return yield* new MessagesError({ message: "Open it in Google to reply." });
        }
        if (mail.channel === "chat") {
          const chat = yield* google.chat;
          if (chat === null) {
            return yield* new MessagesError({ message: "Connect Google again to send." });
          }
          if (!(yield* settingsService.getSettings).messagesSendChat) {
            return yield* new MessagesError({
              message: "Sending chat messages is turned off in Settings, Google.",
            });
          }
          yield* chat.client.send(mail.id, text);
          return yield* save({ ...mail, reply: text, state: "sent" });
        }
        const gmail = yield* mailSource;
        if (gmail === undefined) {
          return yield* new MessagesError({ message: "Connect Gmail again to send." });
        }
        if (!gmail.settings.messagesSend) {
          return yield* new MessagesError({
            message: "Sending is turned off in Settings, Google.",
          });
        }
        const session = yield* gmail.open;
        yield* session.call("reply", {
          messageId: mail.lastMessageId,
          body: text,
          includeSignature: gmail.settings.messagesSignature,
        });
        yield* save({ ...mail, reply: text, state: "sent" });
      },
      Effect.mapError((cause) => failWith(messageOf(cause))(cause)),
    ),
    setState: Effect.fn("MessageService.setState")(
      function* ({ id, state, reply, note }) {
        const { note: _, ...mail } = yield* mailById(id);
        // Only the desktop app sends for a browser message, so only there is "sent" reported.
        if (state === "sent" && mail.browser === undefined) {
          return yield* new MessagesError({ message: "That message is sent from here." });
        }
        yield* save({
          ...mail,
          state,
          ...(state === "sent" ? { reply: reply ?? mail.reply, needsUser: false } : {}),
          ...(note === undefined ? {} : { note }),
        });
      },
      Effect.mapError(failWith("Couldn't update the message.")),
    ),
    read: Effect.fn("MessageService.read")(
      function* ({ id }) {
        const mail = yield* mailById(id);
        if (mail.browser === undefined) return yield* triage(mail);
        const { note: _, ...rest } = mail;
        yield* sortNotification(rest);
      },
      Effect.mapError(failWith("Couldn't read that message again.")),
    ),
    remind: Effect.fn("MessageService.remind")(
      function* ({ target, title, at }) {
        // One reminder for one thing: setting it again moves it.
        const reminder: Reminder = {
          id: ReminderId.make(`${target.type}:${target.id}`),
          target,
          title,
          at,
          shownAt: null,
        };
        const json = yield* encodeReminder(reminder);
        yield* sql`
          INSERT INTO reminders (reminder_id, remind_at, reminder_json)
          VALUES (${reminder.id}, ${at}, ${json})
          ON CONFLICT (reminder_id) DO UPDATE SET remind_at = ${at}, reminder_json = ${json}
        `;
        yield* changed;
      },
      Effect.mapError(failWith("Couldn't set the reminder.")),
    ),
    removeReminder: Effect.fn("MessageService.removeReminder")(
      function* ({ reminderId }) {
        yield* sql`DELETE FROM reminders WHERE reminder_id = ${reminderId}`;
        yield* changed;
      },
      Effect.mapError(failWith("Couldn't remove the reminder.")),
    ),
    reminderShown: Effect.fn("MessageService.reminderShown")(
      function* ({ reminderId }) {
        const reminder = (yield* allReminders).find(({ id }) => id === reminderId);
        if (reminder === undefined) return;
        const json = yield* encodeReminder({
          ...reminder,
          shownAt: DateTime.formatIso(yield* DateTime.now),
        });
        yield* sql`UPDATE reminders SET reminder_json = ${json} WHERE reminder_id = ${reminderId}`;
        yield* changed;
      },
      Effect.mapError(failWith("Couldn't update the reminder.")),
    ),
  });
});

export const layer = Layer.effect(MessageService, make).pipe(Layer.provide(McpToolClient.layer));
