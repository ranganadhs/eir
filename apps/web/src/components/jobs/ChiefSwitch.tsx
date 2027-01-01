import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { type Ref, useImperativeHandle, useState } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { useTellLead } from "./useLead";

/** Set while a new thread's first message goes to the Chief. */
export interface ChiefHandle {
  readonly send: (text: string) => Promise<boolean>;
}

interface Props {
  readonly environmentId: EnvironmentId;
  /** The new thread's project, passed on so the Chief knows where the request came from. */
  readonly projectName: string | undefined;
  readonly ref: Ref<ChiefHandle>;
}

function Switch({ environmentId, projectName, ref }: Props) {
  const gt = useGT();
  const { tell } = useTellLead(environmentId);
  const [direct, setDirect] = useState(false);
  useImperativeHandle(
    ref,
    () =>
      (direct
        ? null
        : {
            send: (text: string) =>
              tell(projectName ? `${text}\n\n(Project: ${projectName})` : text),
          }) as ChiefHandle,
  );
  return (
    <div
      role="group"
      aria-label={gt`Who gets this`}
      className="mb-2 flex items-center justify-center gap-1 text-xs text-muted-foreground"
    >
      <Button
        size="xs"
        variant={direct ? "ghost-muted" : "secondary"}
        aria-pressed={!direct}
        onClick={() => setDirect(false)}
      >
        {gt`To the Chief`}
      </Button>
      <Button
        size="xs"
        variant={direct ? "secondary" : "ghost-muted"}
        aria-pressed={direct}
        onClick={() => setDirect(true)}
      >
        {gt`Talk directly`}
      </Button>
    </div>
  );
}

/** Only where the computer the new thread is for runs the Chief. */
export function ChiefSwitch(props: Props) {
  const primary = usePrimaryEnvironmentId();
  const jobs = useEnvironmentQuery(
    primary === null ? null : serverEnvironment.jobsLive({ environmentId: primary, input: {} }),
  );
  return props.environmentId === primary && jobs.data !== null ? <Switch {...props} /> : null;
}
