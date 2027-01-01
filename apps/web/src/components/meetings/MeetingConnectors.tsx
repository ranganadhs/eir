import { useEffect, useState } from "react";

import { observeResize } from "~/lib/observeResize";

interface Connector {
  readonly d: string;
  readonly state: string;
}

/** Each part's right edge to the number of the card it led to; nothing when the columns stack. */
function measure(container: HTMLElement): ReadonlyArray<Connector> {
  const origin = container.getBoundingClientRect();
  const cards = new Map(
    [...container.querySelectorAll<HTMLElement>("[data-card]")].map((card) => [
      card.dataset.card,
      card,
    ]),
  );
  return [...container.querySelectorAll<HTMLElement>("[data-part]")].flatMap((part) =>
    (part.dataset.part ?? "").split(" ").flatMap((id): ReadonlyArray<Connector> => {
      const card = cards.get(id);
      if (card === undefined) return [];
      const from = part.getBoundingClientRect();
      const to = card.getBoundingClientRect();
      if (to.left <= from.right) return [];
      const x1 = from.right - origin.left;
      const y1 = from.top + from.height / 2 - origin.top;
      const x2 = to.left - origin.left;
      const y2 = to.top + Math.min(28, to.height / 2) - origin.top;
      const mid = (x1 + x2) / 2;
      return [
        {
          d: `M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`,
          state: card.dataset.state ?? "",
        },
      ];
    }),
  );
}

const STROKES: Record<string, string> = {
  selected: "stroke-primary",
  open: "stroke-border",
  dismissed: "stroke-border",
};

export function MeetingConnectors({ container }: { readonly container: HTMLElement | null }) {
  const [connectors, setConnectors] = useState<ReadonlyArray<Connector>>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the lines follow laid-out DOM, which only observers report
  useEffect(() => {
    if (container === null) return;
    // Kept when nothing moved, so drawing the lines can't start another round.
    const update = () => {
      const next = measure(container);
      setConnectors((previous) =>
        JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
      );
    };
    let unobserve = () => {};
    const watch = () => {
      unobserve();
      unobserve = observeResize(
        [container, ...container.querySelectorAll("[data-card], [data-part]")],
        update,
      );
      update();
    };
    const changes = new MutationObserver(watch);
    changes.observe(container, {
      subtree: true,
      childList: true,
      attributeFilter: ["data-part", "data-state"],
    });
    watch();
    return () => {
      changes.disconnect();
      unobserve();
    };
  }, [container]);
  return (
    <svg
      aria-hidden
      fill="none"
      className="pointer-events-none absolute inset-0 hidden size-full lg:block"
    >
      {connectors.map(({ d, state }) => (
        <path key={d} d={d} className={STROKES[state] ?? "stroke-success"} />
      ))}
    </svg>
  );
}
