import { createFileRoute } from "@tanstack/react-router";
import { LeadSettingsPanel } from "../components/settings/LeadSettingsPanel";

export const Route = createFileRoute("/_chat/settings/lead")({ component: LeadSettingsPanel });
