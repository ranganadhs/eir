// oxlint-disable effecttsgo/node-builtin-import -- a fake uv and Python are written as real executables
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { extractedTextPath } from "../attachmentPaths.ts";
import * as ServerConfig from "../config.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as Markitdown from "./Markitdown.ts";

/** Logs its arguments, and `venv` creates a Python that prints the file it was given. */
const FAKE_UV = `#!/bin/sh
here="$(dirname "$0")"
echo "$*" >> "$here/uv.log"
[ -f "$here/offline" ] && exit 2
if [ "$1" = venv ]; then
  for last; do :; done
  mkdir -p "$last/bin"
  cat > "$last/bin/python" <<'PYTHON'
#!/bin/sh
for extension; do file="$previous"; previous="$extension"; done
echo run >> "$FAKE_LOG"
[ "$(cat "$file")" = broken ] && exit 1
echo "# $extension from $(basename "$file")"
ls "$(dirname "$file")"
cat "$file"
PYTHON
  sed -i.bak "s|\\$FAKE_LOG|$here/python.log|" "$last/bin/python"
  chmod +x "$last/bin/python"
fi
`;

const lines = (file: string) =>
  NodeFS.existsSync(file) ? NodeFS.readFileSync(file, "utf8").trim().split("\n") : [];

const withFakes = <A, E>(
  test: (bin: string) => Effect.Effect<A, E, Markitdown.Markitdown | ServerConfig.ServerConfig>,
) =>
  Effect.gen(function* () {
    const bin = yield* Effect.acquireRelease(
      Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "eir-uv-"))),
      (folder) => Effect.sync(() => NodeFS.rmSync(folder, { recursive: true, force: true })),
    );
    NodeFS.writeFileSync(NodePath.join(bin, "uv"), FAKE_UV, { mode: 0o755 });
    return yield* test(bin).pipe(
      Effect.provide(
        Layer.effect(Markitdown.Markitdown, Markitdown.make).pipe(
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-markitdown-" }).pipe(
              Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layerDigest)),
            ),
          ),
        ),
      ),
      Effect.provideService(HostProcess.Environment, { PATH: `${bin}:/usr/bin:/bin` }),
      Effect.provideService(HostProcess.HomeDirectory, bin),
    );
  }).pipe(Effect.scoped);

// The fakes are shell scripts.
describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("Markitdown", () => {
  it.effect("installs the locked packages once and converts a copy of one file", () =>
    withFakes((bin) =>
      Effect.gen(function* () {
        const { attachmentsDir, stateDir } = yield* ServerConfig.ServerConfig;
        const markitdown = yield* Markitdown.Markitdown;
        const pdf = NodePath.join(attachmentsDir, "plan.pdf");
        NodeFS.writeFileSync(pdf, "The plan");
        NodeFS.writeFileSync(NodePath.join(attachmentsDir, "private.txt"), "Not for the converter");

        expect(yield* markitdown.convert(pdf)).toBeUndefined();
        yield* markitdown.setUp;
        yield* markitdown.setUp;
        const [venv, install, ...more] = lines(NodePath.join(bin, "uv.log"));
        expect(more).toEqual([]);
        expect(venv).toContain("--managed-python");
        expect(venv).toContain(stateDir);
        expect(install).toContain("--require-hashes --only-binary :all:");

        const expected = "# .pdf from document.pdf\ndocument.pdf\nThe plan";
        expect(yield* markitdown.convert(pdf)).toBe(expected);
        const copy = NodePath.join(attachmentsDir, "copy.pdf");
        NodeFS.copyFileSync(pdf, copy);
        expect(yield* markitdown.convert(copy)).toBe(expected);
        expect(lines(NodePath.join(bin, "python.log"))).toHaveLength(1);

        const broken = NodePath.join(attachmentsDir, "broken.pdf");
        NodeFS.writeFileSync(broken, "broken");
        expect(yield* markitdown.convert(broken)).toBeUndefined();
        expect(yield* markitdown.convert(broken)).toBeUndefined();
        expect(lines(NodePath.join(bin, "python.log"))).toHaveLength(2);
      }),
    ),
  );

  it.effect("reads documents as before when the setup fails, and tries again later", () =>
    withFakes((bin) =>
      Effect.gen(function* () {
        const { attachmentsDir } = yield* ServerConfig.ServerConfig;
        const markitdown = yield* Markitdown.Markitdown;
        const pdf = NodePath.join(attachmentsDir, "offer.pdf");
        NodeFS.writeFileSync(pdf, "The offer");
        yield* Effect.gen(function* () {
          const documents = yield* DocumentText.DocumentText;
          NodeFS.writeFileSync(NodePath.join(bin, "offline"), "");
          yield* markitdown.setUp;
          expect(yield* documents.ensure(pdf)).toBeUndefined();

          NodeFS.rmSync(NodePath.join(bin, "offline"));
          yield* markitdown.setUp;
          expect(yield* documents.ensure(pdf)).toBe(extractedTextPath(pdf));
          expect(NodeFS.readFileSync(extractedTextPath(pdf), "utf8")).toContain("The offer");
        }).pipe(Effect.provide(DocumentText.layer.pipe(Layer.provide(NodeServices.layer))));
      }),
    ),
  );
});
