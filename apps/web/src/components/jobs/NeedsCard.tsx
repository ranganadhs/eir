import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

/** A card that waits for the user: orange edge, the question, and its answers. */
export function NeedsCard(props: {
  readonly title: string;
  readonly body: ReactNode;
  readonly eyebrow?: string;
  /** The body is what gets approved, so none of it is cut. */
  readonly full?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex shrink-0 flex-col gap-2 rounded-xl border border-warning bg-card p-4">
      {props.eyebrow ? (
        <p className="text-xs font-semibold text-muted-foreground">{props.eyebrow}</p>
      ) : null}
      <h3 className="text-sm font-semibold">{props.title}</h3>
      <div
        className={cn(
          "text-sm text-muted-foreground",
          props.full ? "max-h-40 overflow-y-auto whitespace-pre-wrap" : "line-clamp-3",
        )}
      >
        {props.body}
      </div>
      <div className="mt-auto flex flex-wrap gap-2 pt-1">{props.children}</div>
    </section>
  );
}
