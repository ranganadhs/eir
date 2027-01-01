import { createFileRoute } from "@tanstack/react-router";

import { GoogleSettingsPanel } from "../components/settings/GoogleSettings";

export const Route = createFileRoute("/_chat/settings/google")({
  component: GoogleSettingsPanel,
});
