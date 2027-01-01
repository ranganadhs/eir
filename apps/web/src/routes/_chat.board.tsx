import { createFileRoute } from "@tanstack/react-router";

import { BoardPage } from "../components/jobs/BoardPage";

export const Route = createFileRoute("/_chat/board")({ component: BoardPage });
