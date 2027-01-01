import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { TextGenerationError } from "@t3tools/contracts/git";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { formatGeneratedBranchName, sanitizeFeatureBranchName } from "@t3tools/shared/git";
import { extractJsonObject } from "@t3tools/shared/schemaJson";

import type { ProviderTextGeneration } from "./textGeneration.ts";
import {
  buildBranchNamePrompt,
  buildCommitMessagePrompt,
  buildPrContentPrompt,
  buildReviewGuidePrompt,
  buildThreadTitlePrompt,
} from "./textGenerationPrompts.ts";
import {
  sanitizeCommitSubject,
  sanitizePrTitle,
  sanitizeThreadTitle,
} from "./textGenerationUtils.ts";

export const TranscriptionPostProcessingOutput = Schema.Struct({ transcription: Schema.String });

export const MailTriageOutput = Schema.Struct({
  bucket: Schema.Literals(["reply", "read", "nothing"]),
  line: Schema.String,
  summary: Schema.String,
  facts: Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String })),
  task: Schema.String,
  taskWhy: Schema.String,
  remindOn: Schema.String,
  reply: Schema.String,
  wake: Schema.Boolean,
});

export const MeetingAdviceOutput = Schema.Struct({
  isMeeting: Schema.Boolean,
  startedAt: Schema.String,
  summary: Schema.String,
  decisions: Schema.Array(Schema.String),
  notes: Schema.Array(
    Schema.Struct({
      title: Schema.String,
      summary: Schema.String,
      points: Schema.Array(Schema.String),
      saidAt: Schema.String,
    }),
  ),
  tasks: Schema.Array(
    Schema.Struct({
      mine: Schema.Boolean,
      owner: Schema.String,
      title: Schema.String,
      what: Schema.String,
      why: Schema.String,
      askedBy: Schema.String,
      quote: Schema.String,
      due: Schema.String,
      projectId: Schema.String,
      unclear: Schema.Array(Schema.String),
      advice: Schema.String,
      relatedIds: Schema.Array(Schema.String),
      topic: Schema.String,
      saidAt: Schema.String,
      development: Schema.Boolean,
      destination: Schema.String,
    }),
  ),
});

export const LearningOutput = Schema.Struct({
  proposals: Schema.Array(
    Schema.Struct({
      kind: Schema.String,
      title: Schema.String,
      body: Schema.String,
      reason: Schema.String,
      quotes: Schema.Array(Schema.String),
      project: Schema.String,
      contradicts: Schema.String,
    }),
  ),
});

export const LEARNING_TIMEOUT_MS = 10 * 60_000;

const LEARNING_JSON_REPLY_INSTRUCTION =
  'Return only one JSON object, without Markdown fences: {"proposals": [{"kind": string, "title": string, "body": string, "reason": string, "quotes": string[], "project": string, "contradicts": string}]}. Use "" for anything unknown.';

/** A long transcript and a strong model can need far more than a commit message does. */
export const MEETING_ADVICE_TIMEOUT_MS = 30 * 60_000;

// Only for runners that decode JSON from plain text: with an enforced schema, also asking for
// a JSON object makes some models put a JSON string inside the "transcription" field.
const MEETING_ADVICE_JSON_REPLY_INSTRUCTION =
  'Return only one JSON object, without Markdown fences: {"isMeeting": boolean, "startedAt": string, "summary": string, "decisions": string[], "notes": [{"title": string, "summary": string, "points": string[], "saidAt": string}], "tasks": [{"mine": boolean, "owner": string, "title": string, "what": string, "why": string, "askedBy": string, "quote": string, "due": string, "projectId": string, "unclear": string[], "advice": string, "relatedIds": string[], "topic": string, "saidAt": string, "development": boolean, "destination": string}]}. Use "" for anything unknown.';

const MAIL_TRIAGE_JSON_REPLY_INSTRUCTION =
  'Reply with only a JSON object with the keys "bucket", "line", "summary", "facts" (a list of {"label","value"}), "task", "taskWhy", "remindOn", "reply" and "wake".';
const TRANSCRIPTION_JSON_REPLY_INSTRUCTION =
  'Return only a JSON object with a single "transcription" string containing the cleaned transcript. This response format overrides any output-format instructions above. Do not include Markdown fences or commentary.';

export type Operation = keyof ProviderTextGeneration;

export interface Request<S extends Schema.Top> {
  readonly operation: Operation;
  readonly cwd: string;
  readonly prompt: string;
  readonly outputSchema: S;
  readonly modelSelection: ModelSelection;
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
  /** Bounds the model's answer; a runner that times it itself excludes its provider's startup. */
  readonly responseTimeout?: `${number} ${Duration.Unit}` | undefined;
  /** Replaces the runner's own limit for work that takes longer than a title or a message. */
  readonly timeoutMs?: number | undefined;
  /** Investigate cwd with read-only tools across turns; fail if the runner cannot guarantee read-only access. */
  readonly investigate?:
    | {
        readonly timeoutMs: number;
        /** cwd holds the content under review; paths the user configured resolve here instead. */
        readonly projectCwd: string;
      }
    | undefined;
}

const INVESTIGATION_TIMEOUT_MS = 15 * 60_000;

export const investigationUnsupported = (operation: Operation, provider: string) =>
  new TextGenerationError({
    operation,
    detail: `${provider} cannot investigate a checkout read-only. Choose another review guide model, or source control writer model when none is set.`,
  });

export type Runner = <S extends Schema.Top>(
  request: Request<S>,
) => Effect.Effect<S["Type"], TextGenerationError, S["DecodingServices"]>;

export const withoutInvestigation =
  (provider: string, run: Runner): Runner =>
  (request) =>
    request.investigate
      ? Effect.fail(investigationUnsupported(request.operation, provider))
      : run(request);

export const timeoutResponse =
  (request: Pick<Request<Schema.Top>, "operation" | "responseTimeout">) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | TextGenerationError, R> => {
    const duration = request.responseTimeout;
    return duration === undefined
      ? effect
      : effect.pipe(
          Effect.timeoutOrElse({
            duration,
            orElse: () =>
              Effect.fail(
                new TextGenerationError({
                  operation: request.operation,
                  detail: `Timed out after ${duration}.`,
                }),
              ),
          }),
        );
  };

export const decodeJsonReply = <S extends Schema.Top>(
  request: Pick<Request<S>, "operation" | "outputSchema">,
  provider: string,
  text: string,
) => {
  const decodeOutput = Schema.decodeEffect(Schema.fromJsonString(request.outputSchema));
  return decodeOutput(extractJsonObject(text)).pipe(
    Effect.mapError(
      (cause) =>
        new TextGenerationError({
          operation: request.operation,
          detail: `${provider} returned invalid structured output.`,
          cause,
        }),
    ),
  );
};

export const generatedThreadTitle = (raw: string) => {
  const title = sanitizeThreadTitle(raw);
  // Some models echo the output schema's key instead of a title.
  return title.toLowerCase() === "title"
    ? Effect.fail(
        new TextGenerationError({
          operation: "generateThreadTitle",
          detail: 'The model returned the placeholder title "title".',
        }),
      )
    : Effect.succeed(title);
};

export function fromRunner(
  name: string,
  runner: Runner,
  options?: {
    readonly timesResponse?: boolean;
    /** The runner makes the model reply in `outputSchema`, so prompts need not ask for JSON. */
    readonly enforcesOutputSchema?: boolean;
  },
): ProviderTextGeneration {
  const run: Runner = options?.timesResponse
    ? runner
    : (request) => runner(request).pipe(timeoutResponse(request));

  const generateCommitMessage: ProviderTextGeneration["generateCommitMessage"] = Effect.fn(
    `${name}.generateCommitMessage`,
  )(function* (input) {
    const generated = yield* run({
      operation: "generateCommitMessage",
      cwd: input.cwd,
      modelSelection: input.modelSelection,
      ...buildCommitMessagePrompt({
        branch: input.branch,
        stagedSummary: input.stagedSummary,
        stagedPatch: input.stagedPatch,
        includeBranch: input.includeBranch === true,
        policy: input.policy,
      }),
    });
    return {
      subject: sanitizeCommitSubject(generated.subject),
      body: generated.body.trim(),
      ...("branch" in generated && typeof generated.branch === "string"
        ? { branch: sanitizeFeatureBranchName(generated.branch) }
        : {}),
    };
  });

  const generatePrContent: ProviderTextGeneration["generatePrContent"] = Effect.fn(
    `${name}.generatePrContent`,
  )(function* (input) {
    const generated = yield* run({
      operation: "generatePrContent",
      cwd: input.cwd,
      modelSelection: input.modelSelection,
      ...buildPrContentPrompt({
        baseBranch: input.baseBranch,
        headBranch: input.headBranch,
        commitSummary: input.commitSummary,
        diffSummary: input.diffSummary,
        diffPatch: input.diffPatch,
        policy: input.policy,
        changeRequestTemplate: input.changeRequestTemplate,
        threadContext: input.threadContext,
        producedBy: input.producedBy,
      }),
    });
    return { title: sanitizePrTitle(generated.title), body: generated.body.trim() };
  });

  const generateBranchName: ProviderTextGeneration["generateBranchName"] = Effect.fn(
    `${name}.generateBranchName`,
  )(function* (input) {
    const generated = yield* run({
      operation: "generateBranchName",
      cwd: input.cwd,
      modelSelection: input.modelSelection,
      attachments: input.attachments,
      responseTimeout: input.responseTimeout,
      ...buildBranchNamePrompt({
        message: input.message,
        attachments: input.attachments,
        naming: input.naming,
      }),
    });
    return { branch: formatGeneratedBranchName(generated.branch, input.naming) };
  });

  const generateThreadTitle: ProviderTextGeneration["generateThreadTitle"] = Effect.fn(
    `${name}.generateThreadTitle`,
  )(function* (input) {
    const generated = yield* run({
      operation: "generateThreadTitle",
      cwd: input.cwd,
      modelSelection: input.modelSelection,
      attachments: input.attachments,
      ...buildThreadTitlePrompt({
        message: input.message,
        projectTitle: input.projectTitle,
        previousTitle: input.previousTitle,
        forkSource: input.forkSource,
        linkedContext: input.linkedContext,
        attachments: input.attachments,
        instructions: input.instructions,
      }),
    });
    return {
      title: yield* generatedThreadTitle(generated.title),
      ...(generated.needsRefinement ? { needsRefinement: true } : {}),
      ...("declined" in generated && generated.declined ? { declined: true } : {}),
    };
  });

  const generateTranscriptionPostProcessing: ProviderTextGeneration["generateTranscriptionPostProcessing"] =
    Effect.fn(`${name}.generateTranscriptionPostProcessing`)(function* (input) {
      return yield* run({
        operation: "generateTranscriptionPostProcessing",
        cwd: input.cwd,
        prompt: options?.enforcesOutputSchema
          ? input.prompt
          : `${input.prompt}\n\n${TRANSCRIPTION_JSON_REPLY_INSTRUCTION}`,
        outputSchema: TranscriptionPostProcessingOutput,
        modelSelection: input.modelSelection,
      });
    });

  const generateMeetingAdvice: ProviderTextGeneration["generateMeetingAdvice"] = Effect.fn(
    `${name}.generateMeetingAdvice`,
  )(function* (input) {
    return yield* run({
      operation: "generateMeetingAdvice",
      cwd: input.cwd,
      prompt: options?.enforcesOutputSchema
        ? input.prompt
        : `${input.prompt}\n\n${MEETING_ADVICE_JSON_REPLY_INSTRUCTION}`,
      outputSchema: MeetingAdviceOutput,
      modelSelection: input.modelSelection,
      timeoutMs: MEETING_ADVICE_TIMEOUT_MS,
    });
  });

  const generateMailTriage: ProviderTextGeneration["generateMailTriage"] = Effect.fn(
    `${name}.generateMailTriage`,
  )(function* (input) {
    return yield* run({
      operation: "generateMailTriage",
      cwd: input.cwd,
      prompt: options?.enforcesOutputSchema
        ? input.prompt
        : `${input.prompt}\n\n${MAIL_TRIAGE_JSON_REPLY_INSTRUCTION}`,
      outputSchema: MailTriageOutput,
      modelSelection: input.modelSelection,
      timeoutMs: MEETING_ADVICE_TIMEOUT_MS,
    });
  });

  const generateLearning: ProviderTextGeneration["generateLearning"] = Effect.fn(
    `${name}.generateLearning`,
  )(function* (input) {
    return yield* run({
      operation: "generateLearning",
      cwd: input.cwd,
      prompt: options?.enforcesOutputSchema
        ? input.prompt
        : `${input.prompt}\n\n${LEARNING_JSON_REPLY_INSTRUCTION}`,
      outputSchema: LearningOutput,
      modelSelection: input.modelSelection,
      timeoutMs: LEARNING_TIMEOUT_MS,
    });
  });

  const generateReviewGuide: ProviderTextGeneration["generateReviewGuide"] = Effect.fn(
    `${name}.generateReviewGuide`,
  )(function* (input) {
    return yield* run({
      operation: "generateReviewGuide",
      cwd: input.cwd,
      modelSelection: input.modelSelection,
      investigate: { timeoutMs: INVESTIGATION_TIMEOUT_MS, projectCwd: input.projectCwd },
      ...buildReviewGuidePrompt(input),
    });
  });

  return {
    generateCommitMessage,
    generatePrContent,
    generateBranchName,
    generateThreadTitle,
    generateReviewGuide,
    generateTranscriptionPostProcessing,
    generateLearning,
    generateMeetingAdvice,
    generateMailTriage,
  } satisfies ProviderTextGeneration;
}
