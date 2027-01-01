import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { LearningKind } from "@t3tools/contracts/learning";
import { useGT } from "gt-react";

import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";

export function useLearning() {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const environmentId = primaryEnvironmentId ?? connectedIds[0] ?? null;
  const query = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.learningLive({ environmentId, input: {} }),
  );
  return { environmentId, snapshot: query.data, error: query.error };
}

/** One permission covers every change on these pages. */
export function useCanChangeLearning(environmentId: EnvironmentId) {
  return useAtomValue(serverEnvironment.decideLearning.permissionAtom(environmentId));
}

export function useKindLabel() {
  const gt = useGT();
  return (kind: LearningKind) =>
    kind === "behaviour"
      ? gt({ context: "a learned rule for all agents" })`Behaviour`
      : kind === "skill"
        ? gt`Skill`
        : gt`Project rule`;
}
