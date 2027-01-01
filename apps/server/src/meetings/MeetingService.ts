import * as NodeOS from "node:os";

import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import { suggestMcpServerName } from "@t3tools/contracts/agentTools";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  Meeting,
  type MeetingDestination,
  MeetingId,
  type MeetingSource,
  MeetingTask,
  MeetingTaskId,
  type MeetingTaskRelated,
  type MeetingsConnectCompleteInput,
  type MeetingsConnectInput,
  type MeetingsConnectResult,
  type MeetingsEditTaskInput,
  MeetingsError,
  type MeetingsReadInput,
  type MeetingsSetTaskStatusInput,
  type MeetingsSnapshot,
  type MeetingsSourceInput,
  type MeetingTranscript,
  type UpcomingMeeting,
} from "@t3tools/contracts/meetings";
import type { MeetingAdviceGenerationResult } from "@t3tools/provider-core/server/textGeneration";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as GoogleService from "../google/GoogleService.ts";
import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import * as McpToolClient from "../mcp/McpToolClient.ts";
import { awaitLoopbackCallback } from "../mcp/loopbackCallback.ts";
import * as McpSignIn from "../mcpApps/McpSignIn.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { buildMeetingAdvicePrompt, type MeetingPromptContext } from "./meetingPrompt.ts";
import {
  MEETING_SOURCES,
  type MeetingSourceDefinition,
  findSourceServer,
  meetingLinks,
  meetingSourceDefinition,
  type UpcomingEvent,
  upcomingEvents,
} from "./meetingSources.ts";
import { readDestinations } from "./skillDestinations.ts";

/** The home folder whose skills may add places to send a task. */
export const SkillsHome = Context.Reference<string>("t3/meetings/SkillsHome", {
  defaultValue: () => NodeOS.homedir(),
});

/** How far back the first check goes, so connecting shows something without reading a whole year. */
const FIRST_CHECK_DAYS = 7;
/** Longer than the server is ever off, short enough that a source's page limit never hides new ones. */
const LATER_CHECK_DAYS = 30;
const LISTED_MEETINGS = 100;
const SIGN_IN_WAIT = "10 minutes";

/**
 * Reads finished meetings, from recordings and from notes that arrive by email, and keeps the
 * tasks they led to until the user decides. Only the summary, decisions and tasks are stored; the
 * words stay where they came from.
 */
export class MeetingService extends Context.Service<
  MeetingService,
  {
    readonly list: Effect.Effect<MeetingsSnapshot, MeetingsError>;
    readonly subscribe: () => Stream.Stream<MeetingsSnapshot, MeetingsError>;
    readonly connect: (
      input: MeetingsConnectInput,
    ) => Effect.Effect<MeetingsConnectResult, MeetingsError>;
    /** For a browser on another device, whose approval never reaches this computer by itself. */
    readonly completeConnect: (
      input: MeetingsConnectCompleteInput,
    ) => Effect.Effect<void, MeetingsError>;
    readonly disconnect: (input: MeetingsSourceInput) => Effect.Effect<void, MeetingsError>;
    readonly checkNow: Effect.Effect<void>;
    /** Reads a meeting again. Tasks the user already decided on stay. */
    readonly read: (input: MeetingsReadInput) => Effect.Effect<void, MeetingsError>;
    readonly setTaskStatus: (
      input: MeetingsSetTaskStatusInput,
    ) => Effect.Effect<void, MeetingsError>;
    readonly editTask: (input: MeetingsEditTaskInput) => Effect.Effect<void, MeetingsError>;
    /** The words, asked from the source each time and never kept. */
    readonly transcript: (
      input: MeetingsReadInput,
    ) => Effect.Effect<MeetingTranscript, MeetingsError>;
  }
>()("t3/meetings/MeetingService") {}

const decodeMeetings = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ value: Schema.fromJsonString(Meeting) })),
);
const encodeMeeting = Schema.encodeEffect(Schema.fromJsonString(Meeting));
const decodeTasks = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ value: Schema.fromJsonString(MeetingTask) })),
);
const encodeTask = Schema.encodeEffect(Schema.fromJsonString(MeetingTask));

const isMeetingsError = Schema.is(MeetingsError);
const failWith = (message: string) => (cause: unknown) =>
  isMeetingsError(cause) ? cause : new MeetingsError({ message, cause });

const messageOf = (cause: unknown) =>
  Predicate.hasProperty(cause, "detail") && typeof cause.detail === "string"
    ? cause.detail
    : Predicate.hasProperty(cause, "message") && typeof cause.message === "string"
      ? cause.message
      : "Something went wrong.";

const orNull = (text: string) => (text.trim().length === 0 ? null : text.trim());

/** The model's answer as tasks, keeping only ids that were really offered to it. */
export function meetingTasksFrom(
  advice: Pick<MeetingAdviceGenerationResult, "tasks">,
  input: {
    readonly meetingId: MeetingId;
    readonly now: string;
    readonly context: Pick<MeetingPromptContext, "projects" | "threads" | "tasks" | "destinations">;
  },
): ReadonlyArray<MeetingTask> {
  const { projects, threads, tasks, destinations } = input.context;
  return advice.tasks.flatMap((task, index): ReadonlyArray<MeetingTask> => {
    const title = task.title.trim();
    if (title.length === 0) return [];
    const related = [...new Set(task.relatedIds)].flatMap(
      (id): ReadonlyArray<MeetingTaskRelated> => {
        const thread = threads.find((candidate) => candidate.id === id);
        if (thread)
          return [{ type: "thread", threadId: thread.id as ThreadId, title: thread.title }];
        const earlier = tasks.find((candidate) => candidate.id === id);
        return earlier ? [{ type: "task", taskId: earlier.id, title: earlier.title }] : [];
      },
    );
    return [
      {
        id: MeetingTaskId.make(`${input.meetingId}:${input.now}:${index}`),
        meetingId: input.meetingId,
        status: "proposed",
        owner: task.mine ? null : (orNull(task.owner) ?? "Someone else"),
        title,
        what: task.what.trim(),
        why: task.why.trim(),
        askedBy: orNull(task.askedBy),
        quote: orNull(task.quote),
        due: orNull(task.due),
        projectId: (projects.find(({ id }) => id === task.projectId)?.id ??
          null) as MeetingTask["projectId"],
        unclear: task.unclear.map((question) => question.trim()).filter(Boolean),
        answers: [],
        advice: task.advice.trim(),
        related,
        topic: orNull(task.topic),
        saidAt: orNull(task.saidAt),
        development: task.development,
        suggestedSkill:
          destinations.find(({ skill }) => skill === task.destination.trim())?.skill ?? null,
        sentTo: null,
        threadId: null,
        createdAt: input.now,
      },
    ];
  });
}

/** A proposal nobody has touched, which a new read may replace. */
const isOpen = (task: MeetingTask) => task.status === "proposed" && task.answers.length === 0;

const samePeople = (people: ReadonlyArray<string>, userName: string | null) =>
  [...new Set(people.map((name) => name.trim().toLowerCase()))]
    .filter((name) => name !== userName?.toLowerCase())
    .toSorted()
    .join("\n");

/** Each event with what was left from the last meeting that had the same people. */
export function withOpenTasks(
  events: ReadonlyArray<UpcomingEvent>,
  input: {
    /** Newest first. */
    readonly meetings: ReadonlyArray<Meeting>;
    readonly tasks: ReadonlyArray<MeetingTask>;
    readonly userName: string | null;
  },
): ReadonlyArray<UpcomingMeeting> {
  return events.map((event) => {
    const people = samePeople(event.people, input.userName);
    const last =
      people === ""
        ? undefined
        : input.meetings.find(
            (meeting) =>
              meeting.status === "read" &&
              meeting.startedAt < event.startsAt &&
              samePeople(meeting.people, input.userName) === people,
          );
    return {
      ...event,
      openTasks: input.tasks
        .filter((task) => task.meetingId === last?.id && task.status !== "dismissed")
        .map(({ title, owner, status }) => ({ title, owner, done: status === "done" })),
    };
  });
}

const SAME_MEETING_MS = 15 * 60_000;

const plainWords = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

type MeetingIdentity = Pick<Meeting, "source" | "title" | "startedAt" | "people">;

/**
 * Whether a recording and a notes email are about one meeting: the same day, starting within 15
 * minutes, with the same title (an email subject may wrap it) or the same people.
 */
export function isSameMeeting(
  left: MeetingIdentity,
  right: MeetingIdentity,
  userName: string | null,
): boolean {
  if (left.source === right.source) return false;
  const [from, to] = [Date.parse(left.startedAt), Date.parse(right.startedAt)];
  if (!(Math.abs(from - to) <= SAME_MEETING_MS)) return false;
  if (left.startedAt.slice(0, 10) !== right.startedAt.slice(0, 10)) return false;
  const [short, long] = [plainWords(left.title), plainWords(right.title)].toSorted(
    (a, b) => a.length - b.length,
  );
  if (short !== undefined && short !== "" && ` ${long} `.includes(` ${short} `)) return true;
  const people = samePeople(left.people, userName);
  return people !== "" && people === samePeople(right.people, userName);
}

interface SourceProgress {
  readonly checking: boolean;
  readonly checkedAt: string | null;
  readonly error: string | null;
  readonly nextAt: number;
}
const IDLE: SourceProgress = { checking: false, checkedAt: null, error: null, nextAt: 0 };

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const signIn = yield* McpSignIn.McpSignIn;
  const tools = yield* McpToolClient.McpToolClient;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const projectService = yield* ProjectService.ProjectService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const fileSystem = yield* FileSystem.FileSystem;
  const scheduler = yield* Scheduler.Scheduler;
  const path = yield* Path.Path;
  const skillsHome = yield* SkillsHome;
  const google = yield* GoogleService.GoogleService;

  const changes = yield* PubSub.sliding<void>(1);
  const changed = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  const progress = new Map<MeetingSource, SourceProgress>();
  let upcoming: ReadonlyArray<UpcomingEvent> = [];
  /** From Google Calendar, which is preferred to what a recorder knows of it. */
  let calendar: ReadonlyArray<UpcomingEvent> = [];
  let throughGws = false;
  const destinations: Effect.Effect<ReadonlyArray<MeetingDestination>> = readDestinations(
    skillsHome,
  ).pipe(
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(Path.Path, path),
  );
  const progressOf = (source: MeetingSource) => progress.get(source) ?? IDLE;
  const setProgress = (source: MeetingSource, patch: Partial<SourceProgress>) =>
    Effect.sync(() => progress.set(source, { ...progressOf(source), ...patch })).pipe(
      Effect.andThen(changed),
    );
  // One per source: starting again replaces the wait for the previous approval.
  const signIns = yield* FiberMap.make<MeetingSource>();

  const connections = Effect.gen(function* () {
    const rows = yield* sql<{
      readonly source: MeetingSource;
      readonly connectedAt: string;
      readonly accountName: string | null;
    }>`SELECT source, connected_at AS "connectedAt", account_name AS "accountName" FROM meeting_sources`;
    const gws = yield* google.mail({ headers: true });
    return gws === null
      ? rows
      : [
          ...rows.filter(({ source }) => source !== "email"),
          { source: "email" as const, connectedAt: gws.connectedAt, accountName: null },
        ];
  });

  const allMeetings = sql`
    SELECT meeting_json AS "value" FROM meetings ORDER BY started_at DESC
  `.pipe(
    Effect.flatMap(decodeMeetings),
    Effect.map((rows) => rows.map(({ value }) => value)),
  );
  const allTasks = sql`
    SELECT task_json AS "value" FROM meeting_tasks ORDER BY created_at DESC, position
  `.pipe(
    Effect.flatMap(decodeTasks),
    Effect.map((rows) => rows.map(({ value }) => value)),
  );
  const saveMeeting = Effect.fnUntraced(function* (meeting: Meeting) {
    const json = yield* encodeMeeting(meeting);
    yield* sql`UPDATE meetings SET meeting_json = ${json} WHERE meeting_id = ${meeting.id}`;
    yield* changed;
  });

  const sourceServer = Effect.fnUntraced(function* (definition: MeetingSourceDefinition) {
    const settings = yield* settingsService.getSettings;
    return findSourceServer(settings.mcpServers, definition);
  });

  /** A way to ask the source: `gws` for email once signed in with it, else its tool server. */
  const openSource = Effect.fnUntraced(function* (definition: MeetingSourceDefinition) {
    if (definition.source === "email") {
      const gws = yield* google.mail({ headers: true });
      if (gws !== null) return { enabled: true, open: Effect.succeed(gws.session) };
    }
    const found = yield* sourceServer(definition);
    return found === undefined
      ? undefined
      : { enabled: found.enabled, open: tools.open(found.server) };
  });

  const snapshot = Effect.gen(function* () {
    const settings = yield* settingsService.getSettings;
    const connected = new Set((yield* connections).map(({ source }) => source));
    const gws = (yield* google.mail({ headers: true })) !== null;
    const sources = yield* Effect.forEach(MEETING_SOURCES, (definition) =>
      Effect.gen(function* () {
        if (gws && definition.source === "email") {
          const { checking, checkedAt, error } = progressOf("email");
          return {
            source: definition.source,
            connected: true,
            via: "gws" as const,
            needsClient: false,
            checking,
            checkedAt,
            error,
          };
        }
        const found = findSourceServer(settings.mcpServers, definition);
        const holds =
          found !== undefined && found.enabled && (yield* oauth.holdsToken(found.server));
        const { checking, checkedAt, error } = progressOf(definition.source);
        return {
          source: definition.source,
          connected: connected.has(definition.source) && holds,
          needsClient:
            definition.client !== null &&
            !(
              found?.server.transport.type === "http" && found.server.transport.oauth !== undefined
            ),
          checking,
          checkedAt,
          error,
        };
      }),
    );
    const meetings = (yield* allMeetings)
      .filter(({ status }) => status !== "skipped")
      .slice(0, LISTED_MEETINGS);
    const tasks = yield* allTasks;
    const now = DateTime.formatIso(yield* DateTime.now);
    return {
      sources,
      meetings,
      tasks,
      destinations: yield* destinations,
      upcoming: withOpenTasks(
        (gws && calendar.length > 0 ? calendar : upcoming).filter(({ endsAt }) => endsAt > now),
        {
          meetings,
          tasks,
          userName:
            (yield* connections).find(({ accountName }) => accountName !== null)?.accountName ??
            null,
        },
      ),
    };
  }).pipe(
    NodeSqliteClient.readOnly,
    Effect.mapError(failWith("Couldn't read your meetings.")),
    Effect.withSpan("MeetingService.snapshot"),
  );

  const subscribe: MeetingService["Service"]["subscribe"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a change between the two is not lost.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(snapshot),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => snapshot)),
        );
      }),
    );

  const markConnected = Effect.fnUntraced(function* (source: MeetingSource) {
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO meeting_sources (source, connected_at) VALUES (${source}, ${now})
      ON CONFLICT (source) DO NOTHING
    `;
    yield* setProgress(source, { error: null, nextAt: 0 });
  });

  /** Saves the server for Eir and its agents, on, with the client when one was given. */
  const ensureServer = Effect.fnUntraced(function* (
    definition: MeetingSourceDefinition,
    client: MeetingsConnectInput["client"],
  ) {
    const { mcpServers } = yield* settingsService.getSettings;
    const found = findSourceServer(mcpServers, definition);
    const saved = found?.server.transport.type === "http" ? found.server.transport : undefined;
    if (definition.client !== null && client === undefined && saved?.oauth === undefined) {
      return yield* new MeetingsError({ message: "Add your Google client ID and secret first." });
    }
    if (found?.enabled === true && client === undefined) return found.server;
    const name =
      found?.server.name ??
      suggestMcpServerName(definition.serverName, new Set(Object.keys(mcpServers)));
    const config: McpServerConfig = {
      enabled: true,
      transport: {
        type: "http",
        url: definition.url,
        headers: saved?.headers ?? [],
        ...(definition.client !== null && client !== undefined
          ? {
              oauth: {
                ...definition.client,
                clientId: client.clientId,
                clientSecret: { value: client.clientSecret, sensitive: true },
              },
            }
          : saved?.oauth === undefined
            ? {}
            : { oauth: saved.oauth }),
      },
    };
    yield* signIn.saveServer({ threadId: undefined, name, config });
    const added = yield* sourceServer(definition);
    if (added === undefined) {
      return yield* new MeetingsError({ message: `Couldn't save ${definition.serverName}.` });
    }
    return added.server;
  });

  const finishSignIn = Effect.fnUntraced(function* (
    source: MeetingSource,
    server: string,
    callbackUrl: string,
  ) {
    yield* signIn.gatewaySignInComplete({ server, callbackUrl });
    yield* markConnected(source);
  });

  const connect: MeetingService["Service"]["connect"] = Effect.fn("MeetingService.connect")(
    function* ({ source, client }) {
      const server = yield* ensureServer(meetingSourceDefinition(source), client);
      if (yield* oauth.holdsToken(server)) {
        yield* markConnected(source);
        return { authorizationUrl: null };
      }
      const { authorizationUrl } = yield* signIn.gatewaySignInStart({ server: server.name });
      yield* setProgress(source, { error: null });
      yield* awaitLoopbackCallback(authorizationUrl).pipe(
        Effect.timeout(SIGN_IN_WAIT),
        Effect.flatMap((callbackUrl) =>
          finishSignIn(source, server.name, callbackUrl).pipe(
            Effect.catch((cause) => setProgress(source, { error: messageOf(cause) })),
          ),
        ),
        Effect.ignore,
        FiberMap.run(signIns, source),
      );
      return { authorizationUrl };
    },
    Effect.mapError((cause) => failWith(messageOf(cause))(cause)),
  );

  const completeConnect: MeetingService["Service"]["completeConnect"] = Effect.fn(
    "MeetingService.completeConnect",
  )(
    function* ({ source, callbackUrl }) {
      const found = yield* sourceServer(meetingSourceDefinition(source));
      if (found === undefined) {
        return yield* new MeetingsError({ message: "Start connecting again." });
      }
      yield* finishSignIn(source, found.server.name, callbackUrl);
      yield* FiberMap.remove(signIns, source);
    },
    Effect.mapError((cause) => failWith(messageOf(cause))(cause)),
  );

  const disconnect: MeetingService["Service"]["disconnect"] = Effect.fn(
    "MeetingService.disconnect",
  )(
    function* ({ source }) {
      yield* FiberMap.remove(signIns, source);
      yield* sql`DELETE FROM meeting_sources WHERE source = ${source}`;
      if (meetingSourceDefinition(source).upcoming !== undefined) upcoming = [];
      const found = yield* sourceServer(meetingSourceDefinition(source));
      if (found !== undefined) {
        yield* signIn.gatewaySignOut({ server: found.server.name });
        // Kept but off: agents stop asking for a sign-in, and connecting again needs no new client.
        yield* signIn.saveServer({
          threadId: undefined,
          name: found.server.name,
          config: { enabled: false, transport: found.server.transport },
        });
      }
      yield* setProgress(source, IDLE);
    },
    Effect.mapError((cause) => failWith(messageOf(cause))(cause)),
  );

  const userName = connections.pipe(
    Effect.map(
      (accounts) => accounts.find(({ accountName }) => accountName !== null)?.accountName ?? null,
    ),
  );

  /** The same meeting as already read from the other source. */
  const twinOf = Effect.fnUntraced(function* (meeting: Meeting) {
    const name = yield* userName;
    return (yield* allMeetings).find(
      (other) =>
        other.id !== meeting.id && other.status === "read" && isSameMeeting(meeting, other, name),
    );
  });

  const withLinks = (meeting: Meeting, links: Meeting["links"]): Meeting => ({
    ...meeting,
    links: [
      ...meeting.links,
      ...links.filter(({ url }) => !meeting.links.some((link) => link.url === url)),
    ],
  });

  const promptContext = Effect.fnUntraced(function* (meetingIds: ReadonlyArray<MeetingId>) {
    const projects = yield* projectService.listShells();
    const titles = new Map(projects.map(({ id, title }) => [id, title]));
    const threads = yield* projections.listActiveThreads();
    return {
      userName: yield* userName,
      today: DateTime.formatIso(yield* DateTime.now).slice(0, 10),
      projects: projects.map(({ id, title }) => ({ id, title })),
      threads: threads.slice(0, 150).map(({ id, title, projectId }) => ({
        id,
        title,
        project: titles.get(projectId) ?? "",
      })),
      // This meeting's own undecided proposals are about to be replaced, so they hide nothing.
      tasks: (yield* allTasks)
        .filter((task) => !meetingIds.includes(task.meetingId) || isOpen(task) === false)
        .slice(0, 150),
      destinations: yield* destinations,
    } satisfies MeetingPromptContext;
  });

  const readMeeting = Effect.fn("MeetingService.readMeeting")(function* (meeting: Meeting) {
    const definition = meetingSourceDefinition(meeting.source);
    const found = yield* openSource(definition);
    if (found === undefined) return;
    yield* saveMeeting({ ...meeting, status: "reading", error: null });
    const session = yield* found.open;
    const text = yield* definition.read(session, meeting.externalId);
    if (text.text.trim().length === 0) {
      return yield* new MeetingsError({ message: "There is no text to read yet." });
    }
    // Known before the model is asked, so an email's proposals don't hide the recording's.
    const emailTwin =
      meeting.source === "email" ? undefined : yield* twinOf({ ...meeting, people: text.people });
    const context = yield* promptContext(
      emailTwin === undefined ? [meeting.id] : [meeting.id, emailTwin.id],
    );
    const settings = yield* settingsService.getSettings;
    const advice = yield* Effect.scoped(
      Effect.gen(function* () {
        // Providers run in a working directory; what a stranger said must not reach a checkout.
        const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "eir-meeting-" });
        return yield* textGeneration.generateMeetingAdvice({
          cwd,
          prompt: buildMeetingAdvicePrompt(meeting, text, context),
          modelSelection: settings.defaultModelSelection ?? settings.textGenerationModelSelection,
        });
      }),
    );
    const now = DateTime.formatIso(yield* DateTime.now);
    // An email arrives after its meeting, so the time it states is the better one.
    const stated =
      meeting.source === "email" ? DateTime.make(advice.startedAt.trim()) : Option.none();
    const read = withLinks(
      {
        ...meeting,
        startedAt: Option.match(stated, {
          onNone: () => meeting.startedAt,
          onSome: DateTime.formatIso,
        }),
        endedAt: text.endedAt,
        people: text.people,
        notes: advice.notes.map((note) => ({
          title: note.title.trim(),
          summary: note.summary.trim(),
          points: note.points.map((point) => point.trim()).filter(Boolean),
          saidAt: orNull(note.saidAt),
        })),
        status: advice.isMeeting ? "read" : "skipped",
        summary: advice.summary.trim(),
        decisions: advice.decisions.map((decision) => decision.trim()).filter(Boolean),
        error: null,
        readAt: now,
      },
      meetingLinks(`${text.notes}\n${text.text}`),
    );

    // The recording's list is the one kept; an email that follows it only adds its links.
    const recording =
      advice.isMeeting && meeting.source === "email" ? yield* twinOf(read) : undefined;
    const stored = yield* allTasks;
    const ids = [meeting.id, ...(emailTwin === undefined ? [] : [emailTwin.id])];
    const replaced = stored.filter((task) => ids.includes(task.meetingId) && isOpen(task));
    const moved = stored
      .filter((task) => task.meetingId === emailTwin?.id && !isOpen(task))
      .map((task) => ({ ...task, meetingId: meeting.id }));
    const kept = new Set(
      [...stored.filter((task) => task.meetingId === meeting.id && !isOpen(task)), ...moved].map(
        ({ title }) => plainWords(title),
      ),
    );
    const tasks =
      advice.isMeeting && recording === undefined
        ? meetingTasksFrom(advice, { meetingId: meeting.id, now, context }).filter(
            ({ title }) => !kept.has(plainWords(title)),
          )
        : [];
    const rows = yield* Effect.forEach(tasks, (task) =>
      encodeTask(task).pipe(Effect.map((json) => ({ task, json }))),
    );
    const movedRows = yield* Effect.forEach(moved, (task) =>
      encodeTask(task).pipe(Effect.map((json) => ({ task, json }))),
    );
    yield* sql.withTransaction(
      Effect.gen(function* () {
        for (const { id } of replaced) yield* sql`DELETE FROM meeting_tasks WHERE task_id = ${id}`;
        for (const { task, json } of movedRows) {
          yield* sql`
            UPDATE meeting_tasks SET meeting_id = ${meeting.id}, task_json = ${json}
            WHERE task_id = ${task.id}
          `;
        }
        for (const [position, { task, json }] of rows.entries()) {
          yield* sql`
            INSERT INTO meeting_tasks (task_id, meeting_id, position, created_at, task_json)
            VALUES (${task.id}, ${meeting.id}, ${position}, ${now}, ${json})
          `;
        }
      }),
    );
    if (recording !== undefined) {
      yield* saveMeeting(withLinks(recording, read.links));
      yield* saveMeeting({ ...read, status: "skipped" });
      return;
    }
    if (emailTwin !== undefined && advice.isMeeting) {
      yield* saveMeeting({ ...emailTwin, status: "skipped" });
      yield* saveMeeting(withLinks(read, emailTwin.links));
      return;
    }
    yield* saveMeeting(read);
  });

  const findMeetings = Effect.fn("MeetingService.findMeetings")(function* (
    definition: MeetingSourceDefinition,
    connectedAt: string,
  ) {
    const { source } = definition;
    const found = yield* openSource(definition);
    if (found === undefined || !found.enabled) return;
    const session = yield* found.open;
    const accountName = definition.accountName(session);
    if (accountName !== null) {
      yield* sql`UPDATE meeting_sources SET account_name = ${accountName} WHERE source = ${source}`;
    }
    const since = DateTime.max(
      DateTime.subtract(DateTime.makeUnsafe(connectedAt), { days: FIRST_CHECK_DAYS }),
      DateTime.subtract(yield* DateTime.now, { days: LATER_CHECK_DAYS }),
    );
    for (const { externalId, title, startedAt, links } of yield* definition.find(session, since)) {
      const meeting: Meeting = {
        id: MeetingId.make(`${source}:${externalId}`),
        source,
        externalId,
        title,
        startedAt,
        endedAt: null,
        people: [],
        links,
        status: "waiting",
        summary: "",
        decisions: [],
        notes: [],
        error: null,
        readAt: null,
      };
      yield* sql`
        INSERT INTO meetings (meeting_id, source, external_id, started_at, meeting_json)
        VALUES (${meeting.id}, ${source}, ${externalId}, ${startedAt}, ${yield* encodeMeeting(meeting)})
        ON CONFLICT DO NOTHING
      `;
    }
    if (source === "email") {
      // Extra, like a recorder's calendar: without it the meetings still arrive.
      calendar = yield* google.calendar.pipe(
        Effect.map((events) => (events === null ? [] : upcomingEvents(events).events)),
        Effect.catch((cause) =>
          Effect.logWarning("Couldn't read the calendar", { cause }).pipe(Effect.as(calendar)),
        ),
      );
    }
    if (definition.upcoming !== undefined) {
      // The calendar is extra: without it the recorded meetings still arrive.
      upcoming = yield* definition
        .upcoming(session)
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Couldn't list upcoming meetings", { source, cause }).pipe(
              Effect.as(upcoming),
            ),
          ),
        );
    }
  });

  const needsSignIn = (cause: unknown) =>
    Predicate.isTagged(cause, "McpToolClientError") &&
    Predicate.hasProperty(cause, "reason") &&
    cause.reason === "sign-in";

  const runDue = Effect.gen(function* () {
    const gws = (yield* google.mail({ headers: true })) !== null;
    if (gws !== throughGws) {
      throughGws = gws;
      yield* changed;
    }
    const connected = yield* connections;
    if (connected.length === 0) return;
    for (const { source, connectedAt } of connected) {
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      if (progressOf(source).nextAt > now) continue;
      const definition = meetingSourceDefinition(source);
      yield* setProgress(source, { checking: true });
      const error = yield* findMeetings(definition, connectedAt).pipe(
        Effect.as(null),
        Effect.catch((cause) =>
          Effect.logWarning("Couldn't check for meetings", { source, cause }).pipe(
            Effect.as(messageOf(cause)),
          ),
        ),
      );
      const checkedAt = yield* DateTime.now;
      yield* setProgress(source, {
        checking: false,
        error,
        ...(error === null ? { checkedAt: DateTime.formatIso(checkedAt) } : {}),
        nextAt: DateTime.toEpochMillis(checkedAt) + definition.everyMs,
      });
    }
    const active = new Set(connected.map(({ source }) => source));
    // Oldest first, so a later meeting is read knowing the tasks of an earlier one.
    const waiting = (yield* allMeetings)
      .filter(({ status, source }) => status === "waiting" && active.has(source))
      .toReversed();
    for (const meeting of waiting) {
      yield* readMeeting(meeting).pipe(
        Effect.catch((cause) =>
          needsSignIn(cause)
            ? saveMeeting(meeting).pipe(
                Effect.andThen(setProgress(meeting.source, { error: messageOf(cause) })),
              )
            : Effect.logWarning("Couldn't read a meeting", { source: meeting.source, cause }).pipe(
                Effect.andThen(
                  saveMeeting({ ...meeting, status: "failed", error: messageOf(cause) }),
                ),
              ),
        ),
      );
    }
  }).pipe(Effect.withSpan("MeetingService.runDue"));

  const read: MeetingService["Service"]["read"] = Effect.fn("MeetingService.read")(
    function* ({ meetingId }) {
      const meeting = (yield* allMeetings).find(({ id }) => id === meetingId);
      if (meeting === undefined) {
        return yield* new MeetingsError({ message: "That meeting is no longer here." });
      }
      if (meeting.status !== "reading") {
        yield* saveMeeting({ ...meeting, status: "waiting", error: null });
      }
    },
    Effect.mapError(failWith("Couldn't read that meeting again.")),
  );

  const updateTasks = Effect.fnUntraced(function* (
    ids: ReadonlyArray<MeetingTaskId>,
    update: (task: MeetingTask) => MeetingTask,
  ) {
    const wanted = new Set(ids);
    const updated = (yield* allTasks).filter(({ id }) => wanted.has(id)).map(update);
    if (updated.length < wanted.size) {
      return yield* new MeetingsError({ message: "That task is no longer here." });
    }
    const rows = yield* Effect.forEach(updated, (task) =>
      encodeTask(task).pipe(Effect.map((json) => ({ id: task.id, json }))),
    );
    yield* sql.withTransaction(
      Effect.forEach(
        rows,
        ({ id, json }) => sql`UPDATE meeting_tasks SET task_json = ${json} WHERE task_id = ${id}`,
        { discard: true },
      ),
    );
    yield* changed;
  });

  // A stop in the middle of a read leaves nothing to resume, so it starts over.
  yield* Effect.gen(function* () {
    for (const meeting of yield* allMeetings) {
      if (meeting.status === "reading") yield* saveMeeting({ ...meeting, status: "waiting" });
    }
  }).pipe(Effect.catch((cause) => Effect.logWarning("Couldn't restore meetings", { cause })));
  yield* scheduler.register("meetings", runDue);

  return MeetingService.of({
    list: snapshot,
    subscribe,
    connect,
    completeConnect,
    disconnect,
    checkNow: Effect.forEach(MEETING_SOURCES, ({ source }) => setProgress(source, { nextAt: 0 }), {
      discard: true,
    }),
    read,
    transcript: Effect.fn("MeetingService.transcript")(
      function* ({ meetingId }) {
        const meeting = (yield* allMeetings).find(({ id }) => id === meetingId);
        if (meeting === undefined) {
          return yield* new MeetingsError({ message: "That meeting is no longer here." });
        }
        const definition = meetingSourceDefinition(meeting.source);
        const found = yield* openSource(definition);
        if (found === undefined || !found.enabled) {
          return yield* new MeetingsError({
            message: `Connect ${definition.source === "email" ? "Gmail" : "Wispr Flow"} again.`,
          });
        }
        const session = yield* found.open;
        const { turns } = yield* definition.read(session, meeting.externalId);
        return { turns };
      },
      Effect.mapError((cause) => failWith(messageOf(cause))(cause)),
    ),
    setTaskStatus: Effect.fn("MeetingService.setTaskStatus")(
      function* ({ taskIds, status, sent }) {
        yield* updateTasks(taskIds, (task) => {
          // Back on the list or undecided, a task is no longer with a skill.
          const reset = status === "proposed" || status === "listed";
          return {
            ...task,
            status,
            sentTo: sent?.skill ?? (reset ? null : task.sentTo),
            threadId: sent?.threadId ?? (reset ? null : task.threadId),
          };
        });
      },
      Effect.mapError(failWith("Couldn't update the task.")),
    ),
    editTask: Effect.fn("MeetingService.editTask")(
      function* ({ taskId, title, what, due, projectId, answer }) {
        yield* updateTasks([taskId], (task) => ({
          ...task,
          title,
          what,
          due,
          projectId,
          answers:
            answer === undefined
              ? task.answers
              : [
                  ...task.answers.filter(({ question }) => question !== answer.question),
                  ...(answer.answer.trim() === "" ? [] : [answer]),
                ],
        }));
      },
      Effect.mapError(failWith("Couldn't save the task.")),
    ),
  });
});

export const layer = Layer.effect(MeetingService, make).pipe(Layer.provide(McpToolClient.layer));
