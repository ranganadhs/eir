import { createFileRoute } from "@tanstack/react-router";

import { JobsPage } from "../components/jobs/JobsPage";

export interface JobsSearch {
  readonly job?: string | undefined;
}

export const Route = createFileRoute("/_chat/jobs")({
  validateSearch: (search: Record<string, unknown>): JobsSearch =>
    typeof search.job === "string" ? { job: search.job } : {},
  component: JobsPage,
});
