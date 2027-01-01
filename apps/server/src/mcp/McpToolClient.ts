import { type ResolvedMcpServer, mcpServerVariableRecord } from "@t3tools/contracts/agentTools";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as McpClientOAuth from "./McpClientOAuth.ts";
import { parseCredentialDestination } from "./mcpUpstreamDestination.ts";

const PROTOCOL_VERSION = "2025-06-18";
const REQUEST_TIMEOUT = "60 seconds";

export class McpToolClientError extends Schema.TaggedError<McpToolClientError>()(
  "McpToolClientError",
  {
    server: Schema.String,
    /** `sign-in`: Eir holds no usable sign-in, so asking again needs the user. */
    reason: Schema.Literals(["sign-in", "failed"]),
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export interface McpToolSession {
  /** What the server says about itself when a session opens. */
  readonly instructions: string;
  /** The tool's answer as JSON. */
  readonly call: (tool: string, input: object) => Effect.Effect<unknown, McpToolClientError>;
}

/**
 * Calls a signed-in server's tools from the server itself, with no agent in between. Agents reach
 * the same servers through `McpGateway`.
 */
export class McpToolClient extends Context.Service<
  McpToolClient,
  {
    readonly open: (server: ResolvedMcpServer) => Effect.Effect<McpToolSession, McpToolClientError>;
  }
>()("t3/mcp/McpToolClient") {}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const isError = Schema.is(McpToolClientError);

const answerTo = (id: number, text: string): Option.Option<Record<string, unknown>> =>
  decodeJson(text).pipe(
    Option.filter(
      (message): message is Record<string, unknown> =>
        Predicate.isObject(message) && "id" in message && message.id === id,
    ),
  );

const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const oauth = yield* McpClientOAuth.McpClientOAuth;

  const open: McpToolClient["Service"]["open"] = Effect.fn("McpToolClient.open")(
    function* (server) {
      const fail = (detail: string, cause?: unknown) =>
        new McpToolClientError({
          server: server.name,
          reason: "failed",
          detail,
          ...(cause === undefined ? {} : { cause }),
        });
      const url =
        server.transport.type === "http"
          ? parseCredentialDestination(server.transport.url)?.toString()
          : undefined;
      if (url === undefined || server.transport.type !== "http") {
        return yield* fail(`${server.name} has no address Eir can reach.`);
      }
      const headers = mcpServerVariableRecord(server.transport.headers);
      let sessionId: string | undefined;
      let nextId = 0;

      // A refresh it starts must finish and save, or a rotated token could be lost.
      const tokenFor = (refused?: string) =>
        oauth.accessToken(server, refused).pipe(
          Effect.uninterruptible,
          Effect.filterOrFail(
            (token) => token !== undefined,
            () =>
              new McpToolClientError({
                server: server.name,
                reason: "sign-in",
                detail: `Sign in to ${server.name} again.`,
              }),
          ),
        );
      const post = (message: object, token: string) =>
        http
          .execute(
            HttpClientRequest.post(url).pipe(
              HttpClientRequest.setHeaders({
                ...headers,
                accept: "application/json, text/event-stream",
                authorization: `Bearer ${token}`,
                "mcp-protocol-version": PROTOCOL_VERSION,
                ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId }),
              }),
              HttpClientRequest.bodyJsonUnsafe({ jsonrpc: "2.0", ...message }),
            ),
          )
          .pipe(
            // A followed redirect would carry the token to another address.
            Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
            Effect.provideService(HttpClient.TracerPropagationEnabled, false),
            Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
          );
      const send = Effect.fnUntraced(function* (message: object) {
        const token = yield* tokenFor();
        const response = yield* post(message, token);
        if (response.status !== 401) return response;
        return yield* post(message, yield* tokenFor(token));
      });
      const readAnswer = (id: number, response: HttpClientResponse.HttpClientResponse) =>
        (response.headers["content-type"] ?? "").includes("text/event-stream")
          ? response.stream.pipe(
              Stream.decodeText(),
              Stream.splitLines,
              Stream.filter((line) => line.startsWith("data:")),
              Stream.map((line) => answerTo(id, line.slice("data:".length))),
              Stream.filter(Option.isSome),
              Stream.map((answer) => answer.value),
              Stream.runHead,
            )
          : response.text.pipe(Effect.map((text) => answerTo(id, text)));

      const request = Effect.fnUntraced(
        function* (method: string, params: object) {
          const id = ++nextId;
          const response = yield* send({ id, method, params });
          if (response.status < 200 || response.status >= 300) {
            return yield* fail(`${server.name} answered with an error (${response.status}).`);
          }
          sessionId = response.headers["mcp-session-id"] ?? sessionId;
          const answer = yield* readAnswer(id, response);
          if (Option.isNone(answer)) return yield* fail(`${server.name} sent no answer.`);
          if (Predicate.isObject(answer.value.result)) return answer.value.result;
          const error = answer.value.error;
          return yield* fail(
            Predicate.isObject(error) && typeof error.message === "string"
              ? `${server.name}: ${error.message.slice(0, 300)}`
              : `${server.name} answered with an error.`,
          );
        },
        (effect) =>
          effect.pipe(
            Effect.timeout(REQUEST_TIMEOUT),
            Effect.mapError((cause) =>
              isError(cause) ? cause : fail(`Couldn't reach ${server.name}.`, cause),
            ),
          ),
      );

      const opened = yield* request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "Eir", version: "1" },
      });
      yield* send({ method: "notifications/initialized" }).pipe(
        Effect.timeout(REQUEST_TIMEOUT),
        Effect.mapError((cause) =>
          isError(cause) ? cause : fail(`Couldn't reach ${server.name}.`, cause),
        ),
      );

      const call: McpToolSession["call"] = Effect.fn("McpToolClient.call")(function* (tool, input) {
        const result = yield* request("tools/call", { name: tool, arguments: input });
        const text = Array.isArray(result.content)
          ? result.content
              .flatMap((block: unknown) =>
                Predicate.isObject(block) && block.type === "text" && typeof block.text === "string"
                  ? [block.text]
                  : [],
              )
              .join("\n")
          : "";
        if (result.isError === true) {
          return yield* fail(`${server.name}: ${text.slice(0, 300) || "the request failed."}`);
        }
        if (Predicate.isObject(result.structuredContent)) return result.structuredContent;
        const json = decodeJson(text);
        if (Option.isNone(json)) return yield* fail(`${server.name} sent an unreadable answer.`);
        return json.value;
      });
      return {
        instructions: typeof opened.instructions === "string" ? opened.instructions : "",
        call,
      };
    },
  );

  return McpToolClient.of({ open });
});

export const layer = Layer.effect(McpToolClient, make);
