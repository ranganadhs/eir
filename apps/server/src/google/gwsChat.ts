import type { MailTurn } from "@t3tools/contracts/messages";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { decodeAnswer, type GwsJson, params } from "./gwsGmail.ts";

const SPACES_PER_CHECK = 20;
const MESSAGES_PER_SPACE = 50;
const TURNS_KEPT = 8;
const TURN_CHARS = 4_000;

const Spaces = Schema.Struct({
  spaces: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        displayName: Schema.optionalKey(Schema.String),
        spaceType: Schema.optionalKey(Schema.String),
        lastActiveTime: Schema.optionalKey(Schema.String),
        spaceUri: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});
type Space = NonNullable<(typeof Spaces.Type)["spaces"]>[number];

const ChatMessage = Schema.Struct({
  name: Schema.String,
  createTime: Schema.String,
  text: Schema.optionalKey(Schema.String),
  attachment: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  thread: Schema.optionalKey(Schema.Struct({ name: Schema.String })),
  sender: Schema.optionalKey(
    Schema.Struct({
      name: Schema.optionalKey(Schema.String),
      displayName: Schema.optionalKey(Schema.String),
    }),
  ),
});
type ChatMessage = typeof ChatMessage.Type;
const Messages = Schema.Struct({ messages: Schema.optionalKey(Schema.Array(ChatMessage)) });
const Membership = Schema.Struct({ member: Schema.Struct({ name: Schema.String }) });

/** A direct message, a group chat, or one thread of a named space. */
export interface ChatConversation {
  readonly id: string;
  readonly title: string;
  /** Who last wrote, other than the user. */
  readonly from: string;
  readonly lastMessageId: string;
  readonly lastAt: string;
  readonly url: string | null;
  readonly turns: ReadonlyArray<MailTurn>;
}

export function chatConversations(
  space: Space,
  /** Oldest first. */
  messages: ReadonlyArray<ChatMessage>,
  userId: string,
): ReadonlyArray<ChatConversation> {
  const groups = new Map<string, Array<ChatMessage>>();
  for (const message of messages) {
    const id = space.spaceType === "SPACE" ? (message.thread?.name ?? space.name) : space.name;
    const group = groups.get(id);
    if (group === undefined) groups.set(id, [message]);
    else group.push(message);
  }
  return [...groups].map(([id, group]) => {
    const turns: ReadonlyArray<MailTurn> = group.slice(-TURNS_KEPT).map((message) => ({
      from: message.sender?.displayName ?? "Someone",
      mine: message.sender?.name === userId,
      at: message.createTime,
      text: (message.text ?? (message.attachment === undefined ? "" : "[attachment]")).slice(
        0,
        TURN_CHARS,
      ),
    }));
    const theirs = turns.findLast((turn) => !turn.mine)?.from ?? "";
    const last = group.at(-1)!;
    return {
      id,
      title: space.displayName ?? "",
      from: theirs || space.displayName || "Someone",
      lastMessageId: last.name,
      lastAt: last.createTime,
      url: space.spaceUri ?? null,
      turns,
    };
  });
}

export function chatClient(input: {
  readonly json: GwsJson;
  readonly account: string;
  readonly userId: string | null;
  /** Called once the user's Chat id is known, so it is looked up only once. */
  readonly foundUserId: (userId: string) => Effect.Effect<void>;
}) {
  const { json } = input;
  let userId = input.userId;

  const ownId = Effect.fnUntraced(function* (space: string) {
    if (userId !== null) return userId;
    // Chat names people by number; the membership of one's own email says which number is ours.
    const { member } = yield* json([
      "chat",
      "spaces",
      "members",
      "get",
      ...params({ name: `${space}/members/${input.account}` }),
    ]).pipe(Effect.flatMap(decodeAnswer(Membership)));
    userId = member.name;
    yield* input.foundUserId(userId);
    return userId;
  });

  return {
    /** Conversations with a message after `since`, newest first. */
    conversations: Effect.fn("GoogleChat.conversations")(function* (since: string) {
      const { spaces } = yield* json([
        "chat",
        "spaces",
        "list",
        ...params({ pageSize: 1000 }),
      ]).pipe(Effect.flatMap(decodeAnswer(Spaces)));
      const active = (spaces ?? [])
        .filter((space) => (space.lastActiveTime ?? "") > since)
        .toSorted((left, right) => right.lastActiveTime!.localeCompare(left.lastActiveTime!))
        .slice(0, SPACES_PER_CHECK);
      const found = yield* Effect.forEach(active, (space) =>
        Effect.gen(function* () {
          const me = yield* ownId(space.name);
          const { messages } = yield* json([
            "chat",
            "spaces",
            "messages",
            "list",
            ...params({
              parent: space.name,
              pageSize: MESSAGES_PER_SPACE,
              orderBy: "createTime desc",
              filter: `createTime > "${since}"`,
            }),
          ]).pipe(Effect.flatMap(decodeAnswer(Messages)));
          return chatConversations(space, (messages ?? []).toReversed(), me);
        }),
      );
      return found.flat().toSorted((left, right) => right.lastAt.localeCompare(left.lastAt));
    }),
    /** `id` is a conversation's; a thread's reply stays in its thread. */
    send: Effect.fn("GoogleChat.send")(function* (id: string, text: string) {
      const [spaces, space, threads] = id.split("/");
      const inThread = threads === "threads";
      return yield* json([
        "chat",
        "spaces",
        "messages",
        "create",
        ...params({
          parent: `${spaces}/${space}`,
          ...(inThread ? { messageReplyOption: "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD" } : {}),
        }),
        "--json",
        encodeBody({ text, ...(inThread ? { thread: { name: id } } : {}) }),
      ]);
    }),
  };
}
const encodeBody = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export type ChatClient = ReturnType<typeof chatClient>;
