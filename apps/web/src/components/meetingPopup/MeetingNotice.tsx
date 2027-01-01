import type { FoundTasks } from "@t3tools/client-runtime/meeting-reminders";
import { T, useGT } from "gt-react";

import { useClientSettings } from "../../hooks/useSettings";
import { formatShortTimestamp } from "../../timestampFormat";
import { T3AppIcon } from "../T3AppIcon";
import { Button } from "../ui/button";

export function MeetingNotice({
  notice,
  onSeeTasks,
  onLater,
}: {
  readonly notice: FoundTasks;
  readonly onSeeTasks: () => void;
  readonly onLater: () => void;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const name = notice.title || gt`Meeting without a title`;
  return (
    <div
      role="status"
      className="fixed end-4 top-4 z-50 flex w-96 max-w-[calc(100vw-2rem)] gap-3 rounded-xl border bg-popover p-4 text-popover-foreground shadow-xl"
    >
      <T3AppIcon className="size-9 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <p dir="auto" className="min-w-0 text-sm font-semibold wrap-anywhere">
            {notice.count === 1
              ? gt`${{ name }}: 1 task found`
              : gt`${{ name }}: ${{ count: String(notice.count) }} tasks found`}
          </p>
          {notice.readAt === null ? null : (
            <time className="shrink-0 text-xs text-muted-foreground">
              {formatShortTimestamp(notice.readAt, timestampFormat)}
            </time>
          )}
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          <T>Summary, notes and transcript are ready. Pick where each task goes.</T>
        </p>
        <div className="mt-3 flex gap-2">
          <Button variant="warning" size="sm" onClick={onSeeTasks}>
            <T>See tasks</T>
          </Button>
          <Button variant="secondary" size="sm" onClick={onLater}>
            <T>Later</T>
          </Button>
        </div>
      </div>
    </div>
  );
}
