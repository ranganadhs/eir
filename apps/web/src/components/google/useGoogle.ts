import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { GoogleActInput } from "@t3tools/contracts/google";
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react";
import { useState } from "react";

import { ensureLocalApi } from "../../localApi";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

export const openPage = (url: string) => void ensureLocalApi().shell.openExternal(url);

/** One machine's Google sign-in, and the steps that change it. */
export function useGoogle(environmentId: EnvironmentId | null) {
  const m = useMessages();
  const { data, error } = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.googleLive({ environmentId, input: {} }),
  );
  const run = useAtomCommand(serverEnvironment.googleAct, { reportFailure: false });
  const allowed = useAtomValue(serverEnvironment.googleAct.permissionAtom(environmentId));
  const [busy, setBusy] = useState<GoogleActInput["action"] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const act = async (input: GoogleActInput) => {
    if (environmentId === null) return;
    setBusy(input.action);
    setFailure(null);
    const result = await run({ environmentId, input });
    setBusy(null);
    if (result._tag === "Failure") return setFailure(formatEnvironmentQueryError(result.cause, m));
    if (result.value.authorizationUrl !== null) openPage(result.value.authorizationUrl);
  };

  return { google: data, error: failure ?? data?.error ?? error, busy, allowed, act };
}
