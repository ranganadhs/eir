/**
 * Whether a silent command waits on purpose, does work that ends by itself, or neither is clear.
 * Only `works` may ever be stopped, so everything unknown has to end up as `unclear`.
 */
export type CommandPurpose = "waits" | "works" | "unclear";

const RUNNER = String.raw`(?:npm|pnpm|yarn|bun|vp|npx|deno|turbo|nx|make|just|task)`;

const WAITS: ReadonlyArray<RegExp> = [
  // Watch modes, `watch`, `gh run watch`.
  /(?:^|[\s;&|('":])(?:watch|--watch(?:-?all)?(?:=(?!false)\S*)?)(?=[\s'");&|]|$)/i,
  /\b(?:tsc|vite|rollup|esbuild|tsup)\b[^;&|]*\s-w\b/,
  /\bgh\s+(?:run|pr|workflow)\s+(?:view|checks|list|status)\b/,
  /\bglab\s+(?:ci|mr)\b/,
  /\btail\b[^;|]*\s(?:-\w*f\w*|--follow\S*)/i,
  /\blogs?\b[^;|]*\s(?:-\w*f\w*|--follow\S*)/,
  /\b(?:sleep|wait|wait-on|inotifywait|fswatch|nodemon|logcat|caffeinate)\b/,
  /\b(?:while|until)\b[\s\S]*\bdo\b/,
  new RegExp(
    String.raw`\b${RUNNER}\s(?:[^;&|]*\s)?(?:dev|serve|server|start|preview|storybook)(?=[:\s'";&|)]|$)`,
  ),
  /\b(?:next|astro|nuxt|remix|expo|wrangler|vercel|netlify|gatsby|ng|hugo|jekyll)\s+(?:dev|start|serve|server|preview)\b/,
  /\bvite(?=\s*(?:$|['";&|]|--(?:host|port)|dev\b|serve\b|preview\b))/,
  /\b(?:http\.server|http-server|live-server|webpack-dev-server|runserver|uvicorn|gunicorn|flask\s+run|rails\s+s(?:erver)?|php\s+-S)\b/,
  /\bdocker(?:-|\s+)compose\b[^;&|]*\bup\b/,
  /\bkubectl\s+(?:wait|rollout\s+status|port-forward)\b/,
  /\b(?:ngrok|cloudflared)\b/,
  /\bnc\b[^;&|]*\s-\w*l/,
  /(?:^|\s)(?:--ui|--debug|--headed|show-report|--inspect(?:-brk|-wait)?)(?=[\s='"]|$)/,
  /\bnohup\b/,
  // Put in the background; `&&`, `>&` and `&>` are something else.
  /(?<![&>])&(?![&>\d])/,
];

const SCRIPT = String.raw`(?:test|build|lint|typecheck|type-check|check|format|fmt)(?::(?:unit|fix|ci|all|check))?`;
const PACKAGE_SCRIPT = new RegExp(
  String.raw`^(?:npm|pnpm|yarn|bun|vp|vpr)\s+(?:(?:-r|run)\s+)*(?:${SCRIPT}|ci|install|i|add)(?=\s|$)`,
);
const WORKS: ReadonlyArray<RegExp> = [
  PACKAGE_SCRIPT,
  /^(?:vitest\s+(?:run\b|.*--run\b)|jest|mocha|pytest|tsc|eslint|oxlint|prettier|biome|ruff|mypy|swiftlint)(?=\s|$)/,
  /^vite\s+build\b/,
  /^(?:go\s+(?:test|build|vet)|cargo\s+(?:test|build|check|clippy|fmt)|swift\s+(?:test|build))\b/,
  /^python3?\s+-m\s+(?:pytest|mypy|ruff)\b/,
  /^git(?=\s)/,
  /^(?:cd|ls|cat|head|tail|grep|rg|find|sed|awk|wc|sort|uniq|cut|tr|jq|echo|printf|cp|mv|rm|mkdir|touch|tee|diff|du|export|set|true)(?=\s|$)/,
];

const MAX_CHARS = 4_000;
const SHELL = /^(?:\/\S+\/)?(?:ba|z)?sh\s+-l?i?c\s+(['"])([\s\S]*)\1$/;
const PREFIX =
  /^(?:(?:\w+=\S*|env|time|command|npx|bunx|pnpm\s+(?:exec|dlx)|vp\s+exec|yarn\s+exec|timeout\s+\S+)\s+)+/;

/** Quotes are not understood, so a separator inside them gives a part nobody knows: `unclear`. */
export function commandPurpose(command: string): CommandPurpose {
  const trimmed = command.trim();
  if (trimmed.length > MAX_CHARS) return "unclear";
  const inner = SHELL.exec(trimmed)?.[2] ?? trimmed;
  if (WAITS.some((pattern) => pattern.test(inner))) return "waits";
  const parts = inner
    .split(/&&|\|\|?|;|\n/)
    .map((part) =>
      part
        .replace(/\d?>&\d|&>/g, " ")
        .trim()
        .replace(PREFIX, "")
        .replace(/^\.?\/?(?:\S+\/)?node_modules\/\.bin\//, ""),
    )
    .filter((part) => part !== "");
  return parts.length > 0 && parts.every((part) => WORKS.some((pattern) => pattern.test(part)))
    ? "works"
    : "unclear";
}
