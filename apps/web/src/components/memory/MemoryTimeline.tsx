import { gigabytes, memoryTimeline, type TimelineTask } from "@t3tools/client-runtime/memory";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { JobTask } from "@t3tools/contracts/jobs";
import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { formatShortTimestamp } from "../../timestampFormat";

const GiB = 1024 ** 3;
const PAST_MS = 32 * 60_000;
const AHEAD_MS = 28 * 60_000;
const TICK_MS = 15 * 60_000;
const LABEL_MS = 5 * 60_000;

const kindOf = (task: JobTask): TimelineTask["kind"] | null => {
  switch (task.state) {
    case "allocated":
    case "running":
    case "waiting_for_user":
      return "running";
    case "checking":
      return "checking";
    case "queued":
    case "retrying":
      return "waiting";
    case "done":
      return "done";
    default:
      return null;
  }
};

/** Open tasks and those of jobs that settled a short while ago. */
export function useMemoryTasks(environmentId: EnvironmentId): ReadonlyArray<TimelineTask> {
  const { data } = useEnvironmentQuery(serverEnvironment.jobsLive({ environmentId, input: {} }));
  const { data: settled } = useEnvironmentQuery(
    (data?.settledCount ?? 0) === 0
      ? null
      : serverEnvironment.jobsSettled({ environmentId, input: { limit: 10 } }),
  );
  const tasks = new Map(
    [...(settled?.tasks ?? []), ...(data?.tasks ?? [])].map((task) => [task.id, task]),
  );
  return [...tasks.values()].flatMap((task): ReadonlyArray<TimelineTask> => {
    const kind = kindOf(task);
    if (kind === null) return [];
    return [
      {
        id: task.id,
        title: task.title,
        bytes: task.peakBytes ?? task.weightBytes,
        kind,
        start: Date.parse(task.startedAt ?? task.createdAt),
        end: kind === "done" ? Date.parse(task.finishedAt ?? task.stateSince) : null,
      },
    ];
  });
}

const BLOCK = {
  done: "bg-muted text-muted-foreground",
  running: "bg-success/30",
  checking: "bg-info/35",
  waiting: "border border-dashed border-muted-foreground/60",
} as const;
const SIZE_TEXT = {
  done: "text-muted-foreground",
  running: "text-success-foreground",
  checking: "text-info-foreground",
  waiting: "text-muted-foreground",
} as const;

export function MemoryTimeline({
  tasks,
  budgetBytes,
  banner,
}: {
  readonly tasks: ReadonlyArray<TimelineTask>;
  /** The memory tasks may use. */
  readonly budgetBytes: number;
  readonly banner: ReactNode;
}) {
  const gt = useGT();
  const minute = useNowMinute();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  // The minute clock gives UTC without the zone.
  const now = Date.parse(`${minute}Z`);
  const from = now - PAST_MS;
  const to = now + AHEAD_MS;
  const blocks = memoryTimeline(tasks, { from, now, to });
  const budgetGb = budgetBytes / GiB;
  const highest = Math.max(budgetGb, ...blocks.map((block) => (block.base + block.bytes) / GiB), 2);
  const step = highest <= 12 ? 2 : highest <= 32 ? 4 : 16;
  const top = Math.ceil(highest / step) * step;
  const x = (time: number) => `${((time - from) / (to - from)) * 100}%`;
  const time = (value: number) =>
    formatShortTimestamp(new Date(value).toISOString(), timestampFormat);
  const ticks: Array<number> = [];
  for (let tick = Math.ceil(from / TICK_MS) * TICK_MS; tick <= to - 5 * 60_000; tick += TICK_MS) {
    // The "Now" label covers its neighbours.
    if (Math.abs(tick - now) > 6 * 60_000) ticks.push(tick);
  }

  return (
    <div className="relative h-[440px] shrink-0 border-b">
      <div className="absolute top-[109px] right-9 bottom-[31px] left-[74px]">
        {Array.from({ length: top / step + 1 }, (_, index) => index * step).map((gb) => (
          <div
            key={gb}
            className={cn(
              "absolute inset-x-0 border-t border-border/70",
              gb === top && "border-muted-foreground/60",
            )}
            style={{ bottom: `${(gb / top) * 100}%` }}
          >
            <span className="absolute -left-[50px] -translate-y-1/2 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
              {gt`${{ size: String(gb) }} GB`}
            </span>
          </div>
        ))}
        {blocks.map((block) => {
          const faded = block.kind === "running" || block.kind === "checking";
          const gb = gigabytes(block.bytes);
          return (
            <div
              key={block.id}
              className="absolute p-px"
              style={{
                left: x(block.left),
                width: `calc(${x(block.right)} - ${x(block.left)})`,
                bottom: `${(block.base / GiB / top) * 100}%`,
                height: `${(block.bytes / GiB / top) * 100}%`,
              }}
            >
              <div
                className={cn("relative size-full overflow-hidden rounded-md", BLOCK[block.kind])}
              >
                {faded && block.right > now ? (
                  <div
                    className="absolute inset-y-0 right-0 bg-background/45"
                    style={{ left: `${((now - block.left) / (block.right - block.left)) * 100}%` }}
                  />
                ) : null}
                {/* A block of a few minutes is too narrow to name. */}
                <div
                  className={cn(
                    "relative px-2.5 py-1.5 leading-4",
                    block.right - block.left < LABEL_MS && "sr-only",
                  )}
                >
                  <p className="truncate text-sm font-semibold">{block.title}</p>
                  <p className={cn("truncate text-xs tabular-nums", SIZE_TEXT[block.kind])}>
                    {gt`${{ size: gb }} GB`}
                  </p>
                </div>
              </div>
            </div>
          );
        })}
        {blocks.length === 0 ? (
          <p className="absolute inset-0 grid place-content-center text-sm text-muted-foreground">
            <T>No tasks in the last half hour. They appear here as they run.</T>
          </p>
        ) : null}
        <div
          className="absolute -top-[93px] bottom-0 w-0.5 -translate-x-1/2 bg-foreground"
          style={{ left: x(now) }}
        />
        {ticks.map((tick) => (
          <span
            key={tick}
            className="absolute -bottom-[26px] text-xs whitespace-nowrap text-muted-foreground tabular-nums"
            style={{ left: x(tick) }}
          >
            {time(tick)}
          </span>
        ))}
        <span
          className="absolute -bottom-[28px] -translate-x-1/2 rounded-md bg-foreground px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-background tabular-nums"
          style={{ left: x(now) }}
        >
          {gt`Now ${{ time: time(now) }}`}
        </span>
        {banner === null ? null : (
          <div className="absolute -top-[93px] right-0" style={{ left: x(now) }}>
            {banner}
          </div>
        )}
      </div>
    </div>
  );
}
