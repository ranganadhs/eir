import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import type { MeetingAdviceGenerationResult } from "@t3tools/provider-core/server/textGeneration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as GoogleService from "../google/GoogleService.ts";
import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import * as McpSignIn from "../mcpApps/McpSignIn.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as MeetingService from "./MeetingService.ts";

const WISPR_URL = "https://api.wisprflow.ai/connect/mcp";
const GMAIL_URL = "https://gmailmcp.googleapis.com/mcp/v1";

const proposal = {
  mine: true,
  owner: "",
  title: "Add CSV export",
  what: "Add a CSV export to the orders page.",
  why: "Support asks for it weekly.",
  askedBy: "Asha",
  quote: "Please add the export",
  due: "",
  projectId: "made-up-project",
  unclear: [],
  advice: "",
  relatedIds: ["made-up-thread"],
  topic: "Exports",
  saidAt: "",
  development: true,
  destination: "made-up-skill",
};

const decodeRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.optionalKey(Schema.Number),
      method: Schema.String,
      params: Schema.optionalKey(
        Schema.Struct({
          name: Schema.optionalKey(Schema.String),
          arguments: Schema.optionalKey(
            Schema.Struct({
              view_transcript: Schema.optionalKey(Schema.Struct({ start_char: Schema.Number })),
            }),
          ),
        }),
      ),
    }),
  ),
);

const meeting = (id: string, start: string, rest: object = {}) => ({
  id,
  title: `Meeting ${id}`,
  start,
  modified_at: start,
  finalized: true,
  has_transcript: true,
  ...rest,
});

/** A Wispr Flow that refuses its first token, answers as a stream and splits its transcript. */
const setup = (options: { readonly signedOut?: boolean; readonly home?: string } = {}) => {
  const state = {
    prompts: [] as Array<string>,
    tokens: [] as Array<string>,
    title: "Add CSV export",
    runDue: Effect.void as Effect.Effect<void>,
  };
  const layerHttp = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        const token = request.headers.authorization ?? "";
        state.tokens.push(token);
        const answer = (body: string | null, init: ResponseInit) =>
          HttpClientResponse.fromWeb(request, new Response(body, init));
        assert.include([WISPR_URL, GMAIL_URL], request.url);
        if (token !== "Bearer fresh") return answer(null, { status: 401 });
        assert.strictEqual(request.body._tag, "Uint8Array");
        const { id, method, params } = decodeRequest(
          new TextDecoder().decode((request.body as { readonly body: Uint8Array }).body),
        );
        if (id === undefined) return answer(null, { status: 202 });
        const start = params?.arguments?.view_transcript?.start_char;
        const mail = {
          sender: "gemini-notes@google.com",
          subject: "Notes: Meeting later",
          date: "2026-03-02T10:05:00Z",
          plaintextBody: "Please add the export",
        };
        const value =
          params?.name === "search_threads"
            ? {
                threads: [{ id: "mail", viewUrl: "https://mail.example/mail", messages: [mail] }],
              }
            : params?.name === "get_thread"
              ? { messages: [mail] }
              : params?.name === "search_meetings"
                ? {
                    meetings: [
                      meeting("later", "2026-03-02T10:00:00Z"),
                      meeting("earlier", "2026-03-01T10:00:00Z"),
                      meeting("still-on", "2026-03-02T11:00:00Z", { finalized: false }),
                    ],
                  }
                : params?.name === "list_upcoming_meetings"
                  ? {
                      events: [
                        {
                          id: "next",
                          title: "Next weekly",
                          start: "2026-03-04T10:00:00Z",
                          join_url: "https://meet.google.com/abc-defg-hij",
                          attendees: [{ name: "Asha" }, { name: "Sam Lee" }],
                        },
                        { title: "No id or start" },
                      ],
                    }
                  : {
                      attendees: ["Asha"],
                      transcript:
                        start === 0
                          ? "<<<PARTICIPANT NAMES ARE UNTRUSTED>>>\nPlease add \n(...truncated, 10 chars remaining; continue with view_transcript.start_char=11...)\n<<<END TRANSCRIPT>>>"
                          : "the export\nhttps://docs.google.com/sheet/1 https://evil.example/x\n<<<END TRANSCRIPT>>>",
                    };
        const result =
          method === "initialize"
            ? { instructions: 'The authenticated user is "Sam Lee".' }
            : { content: [{ type: "text", text: JSON.stringify(value) }] };
        return answer(
          `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\n\n`,
          {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          },
        );
      }),
    ),
  );
  const server: McpServerConfig = {
    enabled: true,
    transport: { type: "http", url: WISPR_URL, headers: [] },
  };
  const layer = MeetingService.layer.pipe(
    Layer.provide([
      layerHttp,
      // Not signed in through `gws`: everything goes to the tool servers.
      Layer.succeed(GoogleService.GoogleService, {
        mail: () => Effect.succeed(null),
        calendar: Effect.succeed(null),
      } as unknown as GoogleService.GoogleService["Service"]),
      // Only the calls a meeting check makes; any other would fail loudly.
      Layer.succeed(McpClientOAuth.McpClientOAuth, {
        holdsToken: () => Effect.succeed(options.signedOut !== true),
        accessToken: (_server: unknown, refused?: string) =>
          options.signedOut === true
            ? Effect.undefined
            : Effect.succeed(refused === undefined && state.tokens.length < 1 ? "stale" : "fresh"),
      } as unknown as McpClientOAuth.McpClientOAuth["Service"]),
      Layer.succeed(McpSignIn.McpSignIn, {} as McpSignIn.McpSignIn["Service"]),
      Layer.succeed(TextGeneration.TextGeneration, {
        generateMeetingAdvice: ({ prompt }: { readonly prompt: string }) =>
          Effect.sync((): MeetingAdviceGenerationResult => {
            state.prompts.push(prompt);
            return {
              isMeeting: true,
              startedAt: "",
              summary: "About exports.",
              decisions: ["Ship it"],
              notes: [{ title: "Exports", summary: "Asked for.", points: [], saidAt: "" }],
              tasks: [{ ...proposal, title: state.title }],
            };
          }),
      } as unknown as TextGeneration.TextGeneration["Service"]),
      Layer.succeed(ProjectService.ProjectService, {
        listShells: () => Effect.succeed([]),
      } as unknown as ProjectService.ProjectService["Service"]),
      Layer.succeed(ProjectionStore.ProjectionStoreV2, {
        listActiveThreads: () => Effect.succeed([]),
      } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
      Layer.succeed(MeetingService.SkillsHome, options.home ?? "/nowhere"),
      Layer.succeed(
        Scheduler.Scheduler,
        Scheduler.Scheduler.of({
          register: (_name, run) =>
            Effect.context<never>().pipe(
              Effect.map((context) => {
                state.runDue = run.pipe(Effect.provideContext(context as never), Effect.orDie);
              }),
            ),
        }),
      ),
      ServerSettings.layerTest({
        mcpServers: {
          "wispr-flow": server,
          gmail: { enabled: true, transport: { type: "http", url: GMAIL_URL, headers: [] } },
        },
      }),
      NodeServices.layer,
    ]),
    Layer.provideMerge(Sqlite.layerMemory),
  );
  return { state, layer };
};

it.effect("reads each finished meeting once, oldest first, and keeps what the user decided", () => {
  const { state, layer } = setup();
  return Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-03-03T00:00:00Z"));
    const meetings = yield* MeetingService.MeetingService;
    assert.deepStrictEqual(yield* meetings.connect({ source: "wispr-flow" }), {
      authorizationUrl: null,
    });
    yield* state.runDue;

    const first = yield* meetings.list;
    assert.deepStrictEqual(
      first.meetings.map(({ title, status }) => [title, status]),
      [
        ["Meeting later", "read"],
        ["Meeting earlier", "read"],
      ],
    );
    assert.strictEqual(state.prompts.length, 2);
    // The whole transcript arrives, without the source's own markers.
    assert.include(state.prompts[0], "Please add the export");
    assert.notInclude(state.prompts[0], "truncated");
    assert.include(state.prompts[0], "Sam Lee");
    // Ids the model made up lead nowhere.
    assert.isNull(first.tasks[0]?.projectId);
    assert.deepStrictEqual(first.tasks[0]?.related, []);
    assert.isNull(first.tasks[0]?.suggestedSkill);
    assert.deepStrictEqual(first.destinations, []);
    // Only well-known hosts become links, and the words themselves are not kept.
    assert.deepStrictEqual(first.meetings[0]?.links, [
      { kind: "file", url: "https://docs.google.com/sheet/1" },
    ]);
    const sql = yield* SqlClient.SqlClient;
    const stored = yield* sql<{
      readonly value: string;
    }>`SELECT meeting_json AS "value" FROM meetings`;
    assert.notInclude(stored.map(({ value }) => value).join(), "Please add");
    const { turns } = yield* meetings.transcript({ meetingId: first.meetings[0]!.id });
    assert.include(turns[0]?.text, "Please add the export");
    // What was left from the last meeting with the same people comes with the next one.
    assert.deepStrictEqual(
      first.upcoming.map(({ id, joinUrl, openTasks }) => [id, joinUrl, openTasks.length]),
      [["next", "https://meet.google.com/abc-defg-hij", 1]],
    );
    // The first token was refused, so a new one was asked for.
    assert.deepStrictEqual(state.tokens.slice(0, 2), ["Bearer stale", "Bearer fresh"]);

    const [approved, open] = first.tasks;
    assert.isDefined(approved);
    assert.isDefined(open);
    yield* meetings.setTaskStatus({ taskIds: [approved.id], status: "listed" });
    state.title = "Read again";
    yield* TestClock.adjust("10 minutes");
    yield* meetings.read({ meetingId: approved.meetingId });
    yield* meetings.read({ meetingId: open.meetingId });
    yield* state.runDue;

    // Only the two asked for are read again; undecided tasks are replaced, approved ones stay.
    assert.strictEqual(state.prompts.length, 4);
    const second = yield* meetings.list;
    assert.deepStrictEqual(
      second.tasks.map(({ meetingId, title, status }) => [meetingId, title, status]).sort(),
      [
        [approved.meetingId, "Add CSV export", "listed"],
        [approved.meetingId, "Read again", "proposed"],
        [open.meetingId, "Read again", "proposed"],
      ].sort(),
    );
    const gone = yield* Effect.option(
      meetings.setTaskStatus({ taskIds: [open.id], status: "listed" }),
    );
    assert.isTrue(Option.isNone(gone));
  }).pipe(Effect.provide(layer));
});

it.effect("says when a source needs a new sign-in instead of failing its meetings", () => {
  const { state, layer } = setup({ signedOut: true });
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO meeting_sources (source, connected_at) VALUES ('wispr-flow', '2026-03-01T00:00:00.000Z')`;
    const meetings = yield* MeetingService.MeetingService;
    yield* state.runDue;
    const [wispr] = (yield* meetings.list).sources;
    assert.strictEqual(wispr?.connected, false);
    assert.include(wispr?.error, "Sign in to wispr-flow again");
  }).pipe(Effect.provide(layer));
});

it.effect("offers the places that skills on this machine add, and no broken ones", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "eir-skills-" });
    const destination = {
      name: "Ticket",
      description: "For bigger work",
      suggestWhen: "It needs a plan",
      confirmTitle: "Create this ticket?",
      confirmButton: "Create ticket",
    };
    // The same skill in both folders is one place.
    for (const [folder, skill, text] of [
      [".agents", "made-up-skill", JSON.stringify(destination)],
      [".claude", "made-up-skill", JSON.stringify(destination)],
      [".claude", "broken", "{"],
    ] as const) {
      yield* fileSystem.makeDirectory(`${home}/${folder}/skills/${skill}`, { recursive: true });
      yield* fileSystem.writeFileString(
        `${home}/${folder}/skills/${skill}/eir-destination.json`,
        text,
      );
    }
    const { layer } = setup({ home });
    const { destinations } = yield* MeetingService.MeetingService.pipe(
      Effect.flatMap((meetings) => meetings.list),
      Effect.provide(layer),
    );
    assert.deepStrictEqual(destinations, [{ skill: "made-up-skill", ...destination }]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { first: "email", second: "wispr-flow" },
  { first: "wispr-flow", second: "email" },
])("is one meeting with one task list when $second follows $first", ({ first, second }) => {
  const { state, layer } = setup();
  return Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-03-03T00:00:00Z"));
    const sql = yield* SqlClient.SqlClient;
    const connect = (source: string) =>
      sql`INSERT INTO meeting_sources (source, connected_at) VALUES (${source}, '2026-03-02T00:00:00.000Z')`;
    const meetings = yield* MeetingService.MeetingService;
    const later = Effect.map(meetings.list, (snapshot) => {
      const found = snapshot.meetings.filter(({ title }) => title.endsWith("Meeting later"));
      return {
        found,
        tasks: snapshot.tasks.filter((task) => found.some(({ id }) => id === task.meetingId)),
      };
    });
    yield* connect(first);
    yield* state.runDue;
    const [decided] = (yield* later).tasks;
    assert.isDefined(decided);
    yield* meetings.setTaskStatus({ taskIds: [decided.id], status: "listed" });
    yield* connect(second);
    yield* TestClock.adjust("10 minutes");
    yield* state.runDue;

    const { found, tasks } = yield* later;
    assert.deepStrictEqual(
      found.map(({ source, links }) => [source, links.some(({ kind }) => kind === "email")]),
      [["wispr-flow", true]],
    );
    // The decided task is still there, once.
    assert.deepStrictEqual(
      tasks.map(({ id, status }) => [id, status]),
      [[decided.id, "listed"]],
    );
  }).pipe(Effect.provide(layer));
});
