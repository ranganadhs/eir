import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Navigate } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentShellStatus } from "../../state/shell";
import { buildThreadRouteParams, isThreadRouteSnapshotAuthoritative } from "../../threadRoutes";
import { PageShell } from "../shell/PageShell";
import { Composer } from "./Composer";
import { LeadModelPicker } from "./LeadModelPicker";
import { useTellLead } from "./useLead";

/** Shown until the Chief has a conversation: the first words make it. */
function FirstWords({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { leadRef, modelSelection, setModelSelection, tell } = useTellLead(environmentId);
  // The Chief's page is its thread's, so every way to that thread shows the same one.
  if (leadRef !== null) {
    return (
      <Navigate to="/$environmentId/$threadId" params={buildThreadRouteParams(leadRef)} replace />
    );
  }
  return (
    <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col justify-end px-6 pb-5">
      <p className="m-auto text-center text-sm text-muted-foreground">
        {gt`This is your Chief. Give it a job: it plans it, runs it and reports back.`}
      </p>
      <Composer
        environmentId={environmentId}
        placeholder={gt`Tell the Chief anything`}
        onSend={tell}
      />
      <div className="mt-2">
        <LeadModelPicker
          environmentId={environmentId}
          value={modelSelection}
          onChange={setModelSelection}
        />
      </div>
    </div>
  );
}

export function LeadPage() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  // Before the threads are listed, a Chief that exists would be made a second time.
  const listed = isThreadRouteSnapshotAuthoritative(useEnvironmentShellStatus(environmentId));
  return (
    <PageShell area="lead" title={gt`Chief`}>
      {environmentId !== null && listed ? (
        <FirstWords environmentId={environmentId} />
      ) : (
        <p className="p-8 text-center text-sm text-muted-foreground">
          {gt`Waiting for this computer to connect…`}
        </p>
      )}
    </PageShell>
  );
}
