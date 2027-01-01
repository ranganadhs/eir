import { type MeetingDestination } from "@t3tools/contracts/meetings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const line = (max: number) => Schema.Trim.check(Schema.isNonEmpty(), Schema.isMaxLength(max));

const DestinationFile = Schema.fromJsonString(
  Schema.Struct({
    name: line(40),
    description: line(120),
    suggestWhen: line(300),
    confirmTitle: line(80),
    confirmButton: line(40),
  }),
);
const decodeDestination = Schema.decodeUnknownEffect(DestinationFile);

/**
 * The places skills on this machine add for sending a task, from each skill's
 * `eir-destination.json`. A skill linked into both folders is listed once.
 */
export const readDestinations = Effect.fn("meetings.readDestinations")(function* (home: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const found = new Map<string, MeetingDestination>();
  for (const root of [".agents", ".claude"].map((dir) => path.join(home, dir, "skills"))) {
    const skills = yield* fileSystem.readDirectory(root).pipe(Effect.orElseSucceed(() => []));
    for (const skill of skills.toSorted()) {
      const file = path.join(root, skill, "eir-destination.json");
      if (
        found.has(skill) ||
        !(yield* fileSystem.exists(file).pipe(Effect.orElseSucceed(() => false)))
      )
        continue;
      yield* fileSystem.readFileString(file).pipe(
        Effect.flatMap(decodeDestination),
        Effect.map((destination) => found.set(skill, { skill, ...destination })),
        Effect.catch((cause) => Effect.logWarning("Skipped a task destination", { file, cause })),
      );
    }
  }
  return [...found.values()];
});
