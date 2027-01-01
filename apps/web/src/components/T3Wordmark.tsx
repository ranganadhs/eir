import { type SVGProps, useId } from "react";

import { T3_WORDMARK_PATH } from "./t3WordmarkPath";

/** Offset, themed colour, and the colour on a surface that is always dark. */
const SILVER_STOPS = [
  ["0", "[stop-color:#9AA0A9] dark:[stop-color:#F7F8FA]", "[stop-color:#F7F8FA]"],
  [".28", "[stop-color:#5F656E] dark:[stop-color:#AEB3BB]", "[stop-color:#AEB3BB]"],
  [".46", "[stop-color:#B8BDC5] dark:[stop-color:#FFFFFF]", "[stop-color:#FFFFFF]"],
  [".68", "[stop-color:#4B515A] dark:[stop-color:#9AA0A9]", "[stop-color:#9AA0A9]"],
  ["1", "[stop-color:#7C828C] dark:[stop-color:#DDE0E4]", "[stop-color:#DDE0E4]"],
] as const;

export function T3Wordmark({
  finish,
  ...props
}: SVGProps<SVGSVGElement> & {
  /** Polished silver for brand placements; without it the mark takes the text colour. */
  readonly finish?: "silver" | "silver-on-dark";
}) {
  const gradientId = useId();
  return (
    <svg {...props} viewBox="9 4 46 56" xmlns="http://www.w3.org/2000/svg">
      {finish ? (
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          {SILVER_STOPS.map(([offset, themed, onDark]) => (
            <stop key={offset} offset={offset} className={finish === "silver" ? themed : onDark} />
          ))}
        </linearGradient>
      ) : null}
      <path d={T3_WORDMARK_PATH} fill={finish ? `url(#${gradientId})` : "currentColor"} />
    </svg>
  );
}
