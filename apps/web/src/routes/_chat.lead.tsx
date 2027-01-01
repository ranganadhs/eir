import { createFileRoute } from "@tanstack/react-router";

import { LeadPage } from "../components/jobs/LeadPage";

export const Route = createFileRoute("/_chat/lead")({ component: LeadPage });
