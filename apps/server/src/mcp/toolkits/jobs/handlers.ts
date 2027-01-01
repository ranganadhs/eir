import type { JobsError } from "@t3tools/contracts/jobs";
import { isLeadThreadId } from "@t3tools/contracts/lead";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as JobService from "../../../jobs/JobService.ts";
import * as MessageService from "../../../messages/MessageService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { JobsToolkit } from "./tools.ts";

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const toFailure = (error: JobsError) => refuse(error.message);

export const layer = McpToolAccess.toLayer(JobsToolkit, {
  t3_job_list: McpToolAccess.reads(({ jobId }) =>
    Effect.gen(function* () {
      const jobs = yield* JobService.JobService;
      if (jobId !== undefined) {
        const detail = yield* jobs.read({ jobId }).pipe(Effect.mapError(toFailure));
        return { jobs: [], tasks: [], detail };
      }
      const { held, jobs: open, tasks } = yield* jobs.list.pipe(Effect.mapError(toFailure));
      return { held, jobs: open.map(({ id, title }) => ({ id, title })), tasks };
    }),
  ),
  t3_task_workspace: McpToolAccess.writesOwnerWork("make a task's workspace", ({ repositories }) =>
    Effect.gen(function* () {
      const threadId = (yield* McpInvocationContext.McpInvocationContext).thread?.threadId;
      if (threadId === undefined) return yield* refuse("Only a task's own agent can do this.");
      const jobs = yield* JobService.JobService;
      const { path, status, error } = yield* jobs
        .workspaceFor({ threadId, repositories })
        .pipe(Effect.mapError(toFailure));
      return { path, status, error };
    }),
  ),
  t3_mail_draft: McpToolAccess.writesOwnerWork("draft an email", (input) =>
    Effect.gen(function* () {
      const threadId = (yield* McpInvocationContext.McpInvocationContext).thread?.threadId;
      if (!isLeadThreadId(threadId ?? "")) return yield* refuse("Only the Chief drafts mail.");
      const messages = yield* MessageService.MessageService;
      yield* messages.compose(input).pipe(Effect.mapError((error) => refuse(error.message)));
      return {
        status: "Drafted. It is not sent: it waits on a card for the user, who alone can send it.",
      };
    }),
  ),
  // A queued task starts an agent with the project's own access, like a workflow does.
  t3_job_add: McpToolAccess.writesOwnerWork("add tasks to the job queue", (input) =>
    JobService.JobService.pipe(
      Effect.flatMap((jobs) => jobs.add(input, "agent")),
      Effect.mapError(toFailure),
    ),
  ),
  t3_job_update: McpToolAccess.writesOwnerWork("change queued tasks", (input) =>
    Effect.gen(function* () {
      const jobs = yield* JobService.JobService;
      const { taskIds, action, reason, priority, beforeTaskId } = input;
      if (action !== "move") {
        yield* jobs
          .control({ taskIds, action, ...(reason === undefined ? {} : { reason }) }, "agent")
          .pipe(Effect.mapError(toFailure));
        return { taskIds };
      }
      const [taskId] = taskIds;
      if (taskId === undefined || taskIds.length > 1) {
        return yield* refuse("Move one task at a time.");
      }
      if (priority === undefined && beforeTaskId === undefined) {
        return yield* refuse("Say where to: `priority` or `beforeTaskId`.");
      }
      yield* jobs
        .reorder({
          taskId,
          ...(priority === undefined ? {} : { priority }),
          ...(beforeTaskId === undefined ? {} : { beforeTaskId }),
        })
        .pipe(Effect.mapError(toFailure));
      return { taskIds };
    }),
  ),
});
