import { createFileRoute } from "@tanstack/react-router";

import { SettledPage } from "../components/jobs/SettledPage";

export const Route = createFileRoute("/_chat/settled")({
  validateSearch: (search: Record<string, unknown>): { readonly job?: string | undefined } =>
    typeof search.job === "string" ? { job: search.job } : {},
  component: SettledPage,
});
