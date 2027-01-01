import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useRef } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";

/** Tells the user about a reminder once its time has come. */
export function ReminderCoordinator() {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const environmentId = primaryEnvironmentId ?? connectedIds[0] ?? null;
  const { data } = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.messagesLive({ environmentId, input: {} }),
  );
  const shown = useAtomCommand(serverEnvironment.reminderShown);
  const navigate = useNavigate();
  const minute = useNowMinute();
  const due = data?.reminders.find(
    (reminder) => reminder.shownAt === null && Date.parse(reminder.at) <= Date.parse(`${minute}Z`),
  );

  // The effect runs again on each render until the server marks the reminder as shown.
  const announced = useRef(new Set<string>());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- raises a toast and a system notification when a time passes
  useEffect(() => {
    if (environmentId === null || due === undefined || announced.current.has(due.id)) return;
    announced.current.add(due.id);
    void shown({ environmentId, input: { reminderId: due.id } });
    const open = () => void navigate({ to: "/messages" });
    toastManager.add({
      type: "info",
      title: gt`Reminder`,
      description: due.title,
      timeout: 0,
      actionProps: { children: gt`Open`, onClick: open },
    });
    if ("Notification" in window && Notification.permission === "granted") {
      new Notification(gt`Reminder`, { body: due.title, tag: due.id }).onclick = () => {
        window.focus();
        open();
      };
    }
  }, [due, environmentId, gt, navigate, shown]);

  return null;
}
