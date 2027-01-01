import { createFileRoute } from "@tanstack/react-router";

import { WorkspacesPage } from "../components/workspaces/WorkspacesPage";

export const Route = createFileRoute("/_chat/workspaces")({ component: WorkspacesPage });
