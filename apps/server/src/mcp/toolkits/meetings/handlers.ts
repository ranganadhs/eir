import type { MeetingsError } from "@t3tools/contracts/meetings";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as MeetingService from "../../../meetings/MeetingService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { MeetingsToolkit } from "./tools.ts";

const toFailure = (error: MeetingsError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

export const layer = McpToolAccess.toLayer(MeetingsToolkit, {
  t3_meeting_task_list: McpToolAccess.reads(({ includeClosed }) =>
    Effect.gen(function* () {
      const meetings = yield* MeetingService.MeetingService;
      const snapshot = yield* meetings.list.pipe(Effect.mapError(toFailure));
      const tasks = snapshot.tasks.filter(
        ({ status }) => includeClosed === true || (status !== "done" && status !== "dismissed"),
      );
      const listed = new Set(tasks.map(({ meetingId }) => meetingId));
      return {
        meetings: snapshot.meetings
          .filter(({ id }) => listed.has(id))
          .map(({ id, title, startedAt, summary, decisions }) => ({
            id,
            title,
            startedAt,
            summary,
            decisions,
          })),
        tasks,
      };
    }),
  ),
  t3_meeting_task_move: McpToolAccess.writes(
    (input) =>
      MeetingService.MeetingService.pipe(
        Effect.flatMap((meetings) => meetings.setTaskStatus(input)),
        Effect.mapError(toFailure),
        Effect.as(input),
      ),
    { linkedCallers: { refused: "change this environment's meeting tasks" } },
  ),
});
