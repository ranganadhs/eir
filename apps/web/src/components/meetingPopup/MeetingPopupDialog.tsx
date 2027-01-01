import {
  meetingCallService,
  meetingCountdown,
  meetingPeople,
} from "@t3tools/client-runtime/meeting-reminders";
import type { UpcomingMeeting } from "@t3tools/contracts/meetings";
import { T, useGT, useLocale } from "gt-react";
import { CheckIcon, CircleIcon, VideoIcon } from "lucide-react";

import { useClientSettings } from "../../hooks/useSettings";
import { formatShortTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";

export function MeetingPopupDialog({
  meeting,
  nowMs,
  onJoin,
  onClose,
}: {
  readonly meeting: UpcomingMeeting;
  readonly nowMs: number;
  readonly onJoin: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const time = (iso: string) => formatShortTimestamp(iso, timestampFormat);
  const range = gt`${{ start: time(meeting.startsAt) }} to ${{ end: time(meeting.endsAt) }}`;
  const service = meetingCallService(meeting.joinUrl);
  const { phase, minutes, fraction } = meetingCountdown(meeting, nowMs);
  const { shown, others } = meetingPeople(meeting.people);
  const named = others === 0 ? shown : [...shown, gt`${{ count: String(others) }} others`];

  return (
    // Controlled and never closed from here: only Join and Close answer it.
    <Dialog open disablePointerDismissal>
      {/* Focus stays put: an Enter meant for something else must not join a call. */}
      <DialogPopup
        initialFocus={false}
        showCloseButton={false}
        className="max-w-150"
        bottomStickOnMobile={false}
      >
        <div className="flex items-center gap-5 border-b p-6 pb-5">
          <div
            className="grid size-26 shrink-0 place-items-center rounded-full"
            style={{
              background: `conic-gradient(var(--color-warning) ${Math.round(fraction * 360)}deg, var(--color-border) 0)`,
            }}
          >
            <div className="grid size-23.5 place-content-center rounded-full bg-popover text-center">
              <span className="text-3xl font-bold">{minutes}</span>
              <span className="text-xs text-muted-foreground">
                {phase === "over" ? (
                  <T>Ended</T>
                ) : phase === "running" ? (
                  <T>minutes left</T>
                ) : minutes === 1 ? (
                  <T>minute</T>
                ) : (
                  <T>minutes</T>
                )}
              </span>
            </div>
          </div>
          <div className="min-w-0 wrap-anywhere">
            <DialogTitle>
              <span className="line-clamp-3 text-2xl">
                {meeting.title || gt`Meeting without a title`}
              </span>
            </DialogTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {service === null ? range : `${range}, ${service}`}
            </p>
            {named.length === 0 ? null : (
              <div className="mt-2 flex items-center gap-2 text-sm">
                {shown.map((name) => (
                  <span
                    key={name}
                    aria-hidden
                    className="grid size-6 shrink-0 place-items-center rounded-full bg-info/32 text-xs font-semibold even:bg-success/32"
                  >
                    {[...name][0]?.toUpperCase()}
                  </span>
                ))}
                <span dir="auto" className="min-w-0">
                  {new Intl.ListFormat(locale).format(named)}
                </span>
              </div>
            )}
          </div>
        </div>
        <div className="grid gap-4 px-6 pt-4 pb-6">
          {meeting.openTasks.length === 0 ? null : (
            <section className="grid gap-2 text-sm">
              <h3 className="font-semibold">
                <T>Still open from last time</T>
              </h3>
              <ul className="grid gap-2.5">
                {meeting.openTasks.slice(0, 5).map((task) => (
                  <li key={`${task.owner} ${task.title}`} className="flex items-center gap-2.5">
                    {task.done ? (
                      <CheckIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-success-foreground"
                      />
                    ) : (
                      <CircleIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
                    )}
                    <span className="min-w-0 flex-1 wrap-anywhere text-muted-foreground">
                      {task.owner ?? gt`You`}: {task.title}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {task.done ? <T>Done</T> : <T>Not done</T>}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="flex gap-2.5">
            <div className="grid flex-1">
              <Button variant="warning" size="xl" onClick={onJoin}>
                <VideoIcon aria-hidden />
                <T>Join</T>
              </Button>
            </div>
            <Button variant="secondary" size="xl" onClick={onClose}>
              <T>Close</T>
            </Button>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
