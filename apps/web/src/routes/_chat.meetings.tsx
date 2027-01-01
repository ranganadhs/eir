import { createFileRoute, redirect } from "@tanstack/react-router";

// Meetings live inside Messages; old links and notifications still land on their meeting.
export const Route = createFileRoute("/_chat/meetings")({
  beforeLoad: ({ location }) => {
    throw redirect({ to: "/messages", hash: location.hash, replace: true });
  },
});
