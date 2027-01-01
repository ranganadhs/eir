import type { ColorValue } from "react-native";
import Svg, { Defs, LinearGradient, Path, Stop } from "react-native-svg";
import { useUniwind, withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

const SILVER_OFFSETS = [0, 0.28, 0.46, 0.68, 1];
const SILVER_ON_DARK = ["#F7F8FA", "#AEB3BB", "#FFFFFF", "#9AA0A9", "#DDE0E4"];
const SILVER_ON_LIGHT = ["#9AA0A9", "#5F656E", "#B8BDC5", "#4B515A", "#7C828C"];

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
  /** Polished silver for brand placements, instead of a flat colour. */
  readonly silver?: boolean;
}) {
  const { theme } = useUniwind();
  const silver = theme.includes("dark") ? SILVER_ON_DARK : SILVER_ON_LIGHT;
  const aspectRatio = 46 / 56;
  return (
    <Svg
      accessibilityLabel="Eir"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="39.334 37 46.789 56.96"
    >
      {props.silver ? (
        <Defs>
          <LinearGradient id="silver" x1="0" y1="0" x2="1" y2="1">
            {SILVER_OFFSETS.map((offset, index) => (
              <Stop key={offset} offset={offset} stopColor={silver[index]} />
            ))}
          </LinearGradient>
        </Defs>
      ) : null}
      <ThemedPath
        d="M39.334 42.371H69.889C76.571 42.371 82.298 41.303 86.122 37C85.166 48.819 79.44 55.268 69.889 55.268H39.334ZM39.334 61.717H64.162C69.889 61.717 74.659 60.649 78.484 56.346C77.527 68.165 72.757 74.614 64.162 74.614H39.334ZM39.334 81.063H57.48C62.25 81.063 67.02 79.984 69.889 75.692C68.933 87.511 65.118 93.96 57.48 93.96H50.797C44.104 93.96 39.334 88.589 39.334 81.063Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill={props.silver ? "url(#silver)" : "currentColor"}
      />
    </Svg>
  );
}
