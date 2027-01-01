import { DesktopBrowserCommand, DesktopBrowserEvent } from "@t3tools/contracts/desktopBrowser";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { GoogleSnapshot } from "@t3tools/contracts/google";
import { MailId, type MessagesSnapshot } from "@t3tools/contracts/messages";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import * as BrowserNotifications from "../messages/browserNotifications.ts";
import { mailWake } from "../jobs/LeadWake.ts";
import * as DesktopBrowserChannel from "../preview/DesktopBrowserChannel.ts";
import * as MessageService from "../messages/MessageService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GoogleService from "./GoogleService.ts";

/** A `gws` that keeps its state in one folder and records what it was asked. */
const encodeDesktopEvent = Schema.encodeSync(Schema.fromJsonString(DesktopBrowserEvent));
const decodeDesktopCommand = Schema.decodeSync(Schema.fromJsonString(DesktopBrowserCommand));

const FAKE_GWS = `
const fs = require("node:fs");
const path = require("node:path");
const dir = __dirname;
const has = (name) => fs.existsSync(path.join(dir, name));
const put = (name, value = "") => fs.writeFileSync(path.join(dir, name), value);
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, "calls"), JSON.stringify(args) + "\\n");
const print = (value) => process.stdout.write(JSON.stringify(value, null, 2) + "\\n");
const fail = (message) => { print({ error: { code: 401, message, reason: "authError" } }); process.exit(2); };
const flag = args.indexOf("--params");
const params = flag === -1 ? {} : JSON.parse(args[flag + 1]);
const command = args.filter((arg, index) => !arg.startsWith("--") && args[index - 1] !== "--params" && args[index - 1] !== "--json").join(" ");
const now = new Date().toISOString();
const base64 = (text) => Buffer.from(text).toString("base64url");
const mail = {
  id: "m1", internalDate: String(Date.now()), labelIds: ["INBOX"],
  payload: {
    mimeType: "multipart/alternative",
    headers: [{ name: "From", value: "Priya <priya@example.com>" }, { name: "Subject", value: "Invoice" }],
    parts: [{ mimeType: "text/html", body: { data: base64("<p>Can you approve it?</p>") } }],
  },
};

if (args[0] === "--version") process.stdout.write("gws 9.9.9\\n");
else if (command === "auth status") {
  const signedIn = has("signed-in");
  print({
    auth_method: signedIn ? "oauth2" : "none",
    client_config: path.join(dir, "client_secret.json"),
    client_config_exists: has("client_secret.json"),
    ...(signedIn ? {
      token_valid: !has("expired"),
      ...(has("expired") ? { token_error: "Token has been expired or revoked." } : { user: "sam@example.com" }),
      scopes: fs.readFileSync(path.join(dir, "signed-in"), "utf8").split(","),
    } : {}),
  });
} else if (args[1] === "login") {
  const server = require("node:http").createServer((request, response) => {
    put("signed-in", args[3]);
    fs.rmSync(path.join(dir, "expired"), { force: true });
    response.end("ok", () => { print({ status: "success", account: "sam@example.com" }); process.exit(0); });
  });
  server.listen(0, "127.0.0.1", () => {
    process.stderr.write("Open this URL in your browser to authenticate:\\n\\n  https://accounts.google.com/o/oauth2/auth?redirect_uri=http%3A%2F%2Flocalhost%3A" + server.address().port + "\\n\\n");
  });
} else if (command === "auth logout") {
  fs.rmSync(path.join(dir, "signed-in"), { force: true });
  print({ status: "success" });
} else if (has("expired")) fail("Token refresh failed: invalid_grant");
else if (command === "gmail users messages list") print({ messages: [{ id: "m1", threadId: "t1" }] });
else if (command === "gmail users threads get") print({ messages: [mail] });
else if (command === "gmail users settings sendAs list") print({ sendAs: [{ isDefault: true, signature: "<div>Sam</div>" }] });
else if (command === "gmail +reply") print({ id: "sent" });
else if (command === "calendar events list") print({ items: [] });
else if (command === "chat spaces list") print({ spaces: [{ name: "spaces/A", spaceType: "SPACE", displayName: "Orders", lastActiveTime: now }] });
else if (command === "chat spaces members get") print({ member: { name: "users/1" } });
else if (command === "chat spaces messages list") print({ messages: [
  { name: "spaces/A/messages/2", createTime: now, text: "Can you check the export?", thread: { name: "spaces/A/threads/T" }, sender: { name: "users/2", displayName: "Asha" } },
  { name: "spaces/A/messages/1", createTime: now, text: "Done.", thread: { name: "spaces/A/threads/mine" }, sender: { name: "users/1", displayName: "Sam" } },
] });
else if (command === "chat spaces messages create") print({ name: "spaces/A/messages/3" });
else { print({ error: { code: 400, message: "unknown " + command } }); process.exit(3); }
`;

const noDesktop = Layer.effect(
  DesktopBrowserChannel.DesktopBrowserChannel,
  DesktopBrowserChannel.makeFromInput(Stream.never, () => Effect.void),
);

const setup = Effect.fnUntraced(function* (
  channel: Layer.Layer<DesktopBrowserChannel.DesktopBrowserChannel> = noDesktop,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "eir-gws-" });
  const gws = path.join(dir, "gws");
  yield* fileSystem.writeFileString(gws, `#!${process.execPath}\n${FAKE_GWS}`, { mode: 0o755 });
  const state = { runDue: Effect.void as Effect.Effect<void>, prompts: [] as Array<string> };

  const google = GoogleService.layer.pipe(
    Layer.provide(ProcessRunner.layer),
    Layer.provide(
      Layer.succeed(GoogleService.GoogleCommands, {
        gws: [gws],
        brew: path.join(dir, "none"),
        npm: path.join(dir, "none"),
        gcloud: path.join(dir, "none"),
      }),
    ),
  );
  const layer = MessageService.layer.pipe(
    Layer.provideMerge(google),
    Layer.provideMerge(channel),
    Layer.provide([
      Layer.succeed(McpClientOAuth.McpClientOAuth, {
        holdsToken: () => Effect.succeed(false),
      } as unknown as McpClientOAuth.McpClientOAuth["Service"]),
      Layer.succeed(ProviderRegistry.ProviderRegistry, {
        getProviders: Effect.succeed([]),
      } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
      Layer.succeed(TextGeneration.TextGeneration, {
        generateMailTriage: ({ prompt }: { readonly prompt: string }) =>
          Effect.sync(() => {
            state.prompts.push(prompt);
            return {
              bucket: "reply" as const,
              line: "Asks for a yes",
              summary: "",
              facts: [],
              task: "",
              taskWhy: "",
              remindOn: "",
              reply: "Yes.",
              wake: true,
            };
          }),
      } as unknown as TextGeneration.TextGeneration["Service"]),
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
      ServerSettings.layerTest({}),
      NodeHttpClient.layerUndici,
    ]),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provide(ServerConfig.layerTest(dir, { prefix: "eir-google-" })),
  );
  const calls = fileSystem
    .readFileString(path.join(dir, "calls"))
    .pipe(Effect.map((text) => text.trim().split("\n")));
  return { dir, state, layer, calls };
});

it.live(
  "signs in through gws, reads mail and chat, sends only when asked, and notices an expired sign-in",
  () =>
    Effect.gen(function* () {
      const { dir, state, layer, calls } = yield* setup();
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      yield* Effect.gen(function* () {
        const google = yield* GoogleService.GoogleService;
        const messages = yield* MessageService.MessageService;
        const googleNow = google
          .subscribe()
          .pipe(Stream.runHead, Effect.map(Option.getOrThrow<GoogleSnapshot>));
        const mailNow = messages.subscribe().pipe(Stream.runHead, Effect.map(Option.getOrThrow));

        // Without the user's own Cloud app there is nothing to sign in to.
        const early = yield* google.act({ action: "sign-in" }).pipe(Effect.flip);
        assert.include(early.message, "Cloud app");
        const wrong = yield* google
          .act({ action: "save-client", json: '{"web":{}}' })
          .pipe(Effect.flip);
        assert.include(wrong.message, "Desktop app");
        yield* google.act({
          action: "save-client",
          json: '{"installed":{"client_id":"made-up","client_secret":"made-up","project_id":"made-up"}}',
        });

        const { authorizationUrl } = yield* google.act({ action: "sign-in" });
        assert.isFalse((yield* googleNow).connected);
        const redirect = new URL(authorizationUrl!).searchParams.get("redirect_uri")!;
        const stray = yield* google
          .act({ action: "finish-sign-in", callbackUrl: "http://example.com/?code=x" })
          .pipe(Effect.flip);
        assert.include(stray.message, "Paste the address");
        yield* google.act({ action: "finish-sign-in", callbackUrl: `${redirect}/?code=made-up` });
        const signedIn = yield* googleNow;
        assert.deepStrictEqual(
          [signedIn.connected, signedIn.account, signedIn.expired, signedIn.authorizationUrl],
          [true, "sam@example.com", false, null],
        );
        assert.deepStrictEqual(signedIn.services, ["gmail", "chat", "calendar", "drive"]);

        yield* state.runDue;
        const read = yield* mailNow;
        assert.isTrue(read.connected);
        assert.isNull(read.error);
        // The user wrote last in the other thread, so no model was asked about it.
        assert.strictEqual(state.prompts.length, 2);
        const mail = read.messages.find((message) => message.channel === undefined)!;
        const chat = read.messages.find((message) => message.channel === "chat")!;
        assert.strictEqual(mail.turns[0]!.text, "Can you approve it?");
        assert.deepStrictEqual(
          [chat.id, chat.from, chat.needsUser, chat.state],
          ["spaces/A/threads/T", "Asha", true, "open"],
        );
        assert.isFalse((yield* calls).some((line) => /\+reply|"create"/.test(line)));

        // Meeting notes are listed by subject and date, which only this use asks for.
        const notes = yield* google.mail({ headers: true });
        const listed = yield* notes!.session.call("search_threads", { query: "", pageSize: 5 });
        assert.match(JSON.stringify(listed), /"subject":"Invoice","date":"\d{4}-/);
        assert.deepStrictEqual(yield* google.calendar, []);

        yield* messages.send({ id: MailId.make(mail.id), text: "-- approved" });
        yield* messages.send({ id: chat.id, text: "Checking." });
        const sent = yield* calls;
        assert.isTrue(sent.some((line) => line.includes('"--body=-- approved\\n\\nSam"')));
        assert.isTrue(
          sent.some((line) => line.includes('"create"') && line.includes("spaces/A/threads/T")),
        );

        yield* fileSystem.writeFileString(path.join(dir, "expired"), "");
        yield* messages.checkNow;
        yield* state.runDue;
        assert.include((yield* mailNow).error, "expired");
        assert.isTrue((yield* googleNow).expired);
        yield* google.act({ action: "check" });
        assert.isTrue((yield* googleNow).expired);

        const again = yield* google.act({ action: "sign-in" });
        const port = new URL(again.authorizationUrl!).searchParams.get("redirect_uri")!;
        yield* google.act({ action: "finish-sign-in", callbackUrl: `${port}/?code=made-up` });
        assert.isFalse((yield* googleNow).expired);
        yield* state.runDue;
        assert.isNull((yield* mailNow).error);

        yield* google.act({ action: "disconnect" });
        assert.isFalse((yield* googleNow).connected);
        assert.isFalse((yield* mailNow).connected);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("drafts from the whole thread a notification was about, and never sends", () =>
  Effect.gen(function* () {
    const notify = (title: string, body: string) =>
      new TextEncoder().encode(
        `${encodeDesktopEvent({ type: "googleNotification", app: "gmail", title, body })}\n`,
      );
    const input = yield* Queue.unbounded<Uint8Array>();
    const commands: Array<string> = [];
    // Stands in for the desktop: answers each read with a made-up thread.
    const desktop = (line: string) =>
      Effect.suspend(() => {
        const command = decodeDesktopCommand(line.trim());
        commands.push(command.type);
        if (command.type !== "googleRead") return Effect.void;
        const result = {
          ok: true as const,
          thread: {
            threadId: `t-${command.from}`,
            messageId: "m1",
            subject: command.preview.split("\n")[0]!,
            address: `${command.from.toLowerCase()}@example.com`,
            name: command.from,
            others: [],
            messages: [{ from: command.from, mine: false, text: "The whole message." }],
          },
        };
        return Queue.offer(
          input,
          new TextEncoder().encode(
            `${encodeDesktopEvent({ type: "googleThread", requestId: command.requestId, result })}\n`,
          ),
        );
      });
    const { state, layer } = yield* setup(
      Layer.effect(
        DesktopBrowserChannel.DesktopBrowserChannel,
        DesktopBrowserChannel.makeFromInput(Stream.fromQueue(input), desktop),
      ),
    );

    yield* Effect.gen(function* () {
      const messages = yield* MessageService.MessageService;
      const until = (done: (snapshot: MessagesSnapshot) => boolean) =>
        messages
          .subscribe()
          .pipe(Stream.filter(done), Stream.runHead, Effect.map(Option.getOrThrow));

      // The same message again, as a second window would notify it.
      const first = notify("Priya", "Need your yes\nCan we ship on Friday?");
      yield* Queue.offerAll(input, [first, first]);
      const drafted = yield* until(({ messages }) => messages[0]?.reply === "Yes.");
      const mail = drafted.messages[0]!;
      assert.strictEqual(drafted.messages.length, 1);
      assert.strictEqual(mail.replyTo?.address, "priya@example.com");
      assert.strictEqual(mail.needsUser, true);
      assert.include(state.prompts[0], 'reply: always "".');
      assert.include(state.prompts[1], "The whole message.");
      assert.include(mailWake(new Set(), drafted)!.text, "you cannot send it");
      const refused = yield* messages.send({ id: mail.id, text: "Yes." }).pipe(Effect.flip);
      assert.include(refused.message, "Open it in Google");

      const bad = yield* messages
        .compose({ to: "Asha", subject: "Lunch", text: "Please confirm." })
        .pipe(Effect.flip);
      assert.include(bad.message, "one email address");
      const id = yield* messages.compose({
        to: "asha@example.com",
        subject: "Lunch",
        text: "Please confirm.",
      });
      yield* messages.setState({ id, state: "sent", reply: "Please confirm." });
      yield* Queue.offer(input, notify("Asha", "Re: Lunch\nConfirmed."));
      const answered = yield* until(({ messages }) =>
        messages.some((item) => item.id === id && item.answeredAt !== undefined),
      );
      assert.isDefined(answered);
      const reply = yield* until(({ messages }) =>
        messages.some((item) => item.line.startsWith('Answered your mail "Lunch"')),
      );
      assert.isDefined(reply);
      assert.include(commands, "googleAlert");
    }).pipe(Effect.provide(BrowserNotifications.layer.pipe(Layer.provideMerge(layer))));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
