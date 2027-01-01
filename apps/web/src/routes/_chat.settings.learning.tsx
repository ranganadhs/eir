import { createFileRoute } from "@tanstack/react-router";

import { LearningSettingsPanel } from "../components/learning/LearningSettingsPanel";

export const Route = createFileRoute("/_chat/settings/learning")({
  component: LearningSettingsPanel,
});
