import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { JobTask } from "@t3tools/contracts/jobs";
import { useGT } from "gt-react";
import { type ReactNode, useState } from "react";

import { useThreadProjection } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { Composer } from "./Composer";
import { NeedsCard } from "./NeedsCard";

const AGREES = /^(yes|ok|approve|go ahead)\b|\(recommended\)/i;

/**
 * A task lead's question, answered where it is shown. What the card cannot show in full, such as
 * several questions, is left to the task's own page.
 */
export function TaskQuestionCard(props: {
  readonly environmentId: EnvironmentId;
  readonly task: JobTask;
  readonly context: string;
  /** The way to the task's page, or nothing on that page. */
  readonly open: ReactNode;
}) {
  const gt = useGT();
  const { environmentId, task } = props;
  const threadId = task.threadId!;
  const thread = useThreadProjection(scopeThreadRef(environmentId, threadId));
  const respondUserInput = useOrchestrationCommand(threadEnvironment.respondToUserInput);
  const respondApproval = useOrchestrationCommand(threadEnvironment.respondToApproval);
  const [changing, setChanging] = useState(false);
  const [sent, setSent] = useState(false);
  const pending = thread === null ? null : derivePendingThreadRequests(thread.projection);
  const title = gt`${{ task: task.title }} asks`;

  const input = pending?.userInputs[0];
  const question = input?.questions.length === 1 ? input.questions[0]! : null;
  if (input && question && !question.multiSelect && input.responseCapability !== "not_resumable") {
    const answer = async (value: string) => {
      setSent(true);
      const result = await respondUserInput({
        environmentId,
        input: { threadId, requestId: input.requestId, answers: { [question.id]: value } },
      });
      if (result._tag !== "Success") setSent(false);
      return result._tag === "Success";
    };
    const first = question.options[0];
    const agreeing = first === undefined || AGREES.test(first.label);
    const option = (label: string, value: string, primary: boolean) => (
      <Button
        key={value}
        size="sm"
        variant={primary ? "warning" : "secondary"}
        disabled={sent}
        onClick={() => void answer(value)}
      >
        {label}
      </Button>
    );
    return (
      <NeedsCard title={title} body={question.question} full>
        {agreeing
          ? option(gt`Yes`, first ? (first.value ?? first.label) : gt`Yes`, true)
          : question.options.map((entry, index) =>
              option(entry.label, entry.value ?? entry.label, index === 0),
            )}
        {question.allowCustomAnswer === false ? null : (
          <Button size="sm" variant="secondary" onClick={() => setChanging(!changing)}>
            {gt`Change`}
          </Button>
        )}
        {props.open}
        {changing ? (
          <div className="w-full">
            <Composer
              environmentId={environmentId}
              placeholder={gt`What should it do instead?`}
              onSend={answer}
            />
          </div>
        ) : null}
      </NeedsCard>
    );
  }

  const approval = pending?.approvals[0];
  // Only what can be read here in full is approved from here.
  if (
    approval?.detail &&
    approval.responseCapability === "live" &&
    !approval.options &&
    !approval.pushHooks &&
    !approval.fullAccessOverride
  ) {
    return (
      <NeedsCard title={title} body={approval.detail} full>
        <Button
          size="sm"
          variant="warning"
          disabled={sent}
          onClick={async () => {
            setSent(true);
            const result = await respondApproval({
              environmentId,
              input: { threadId, requestId: approval.requestId, decision: "accept" },
            });
            if (result._tag !== "Success") setSent(false);
          }}
        >
          {gt`Yes`}
        </Button>
        {props.open}
      </NeedsCard>
    );
  }

  return (
    <NeedsCard title={gt`${{ task: task.title }} has a question`} body={props.context}>
      {props.open}
    </NeedsCard>
  );
}
