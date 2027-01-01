import type { ComponentProps } from "react";

import { cn } from "../../lib/utils";

export function SettingsGroup({
  variant = "grouped",
  divided = true,
  className,
  ...props
}: ComponentProps<"div"> & {
  variant?: "grouped" | "plain";
  divided?: boolean;
}) {
  return (
    <div
      data-slot="settings-group"
      {...props}
      className={cn(
        "relative overflow-visible text-foreground",
        variant === "grouped" ? "rounded-xl border border-border bg-card" : "space-y-1",
        variant === "grouped" &&
          divided &&
          "*:not-first:relative *:not-first:before:pointer-events-none *:not-first:before:absolute *:not-first:before:inset-x-4 *:not-first:before:top-0 *:not-first:before:h-px *:not-first:before:bg-border [&>[data-slot=settings-row]]:rounded-none",
        className,
      )}
    />
  );
}
