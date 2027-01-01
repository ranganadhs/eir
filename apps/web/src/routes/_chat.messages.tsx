import { createFileRoute } from "@tanstack/react-router";

import { MessagesPage } from "../components/messages/MessagesPage";

export const Route = createFileRoute("/_chat/messages")({ component: MessagesPage });
