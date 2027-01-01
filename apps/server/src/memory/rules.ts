import type {
  MemoryGroup,
  MemoryLevel,
  MemoryProcess,
  MemoryStatus,
} from "@t3tools/contracts/memory";

export interface ProcessRow {
  readonly pid: number;
  readonly ppid: number;
  readonly uid: number;
  readonly startedAt: number;
  readonly bytes: number;
  readonly cpuSeconds: number;
  /** The controlling terminal, or null without one. */
  readonly tty: string | null;
  /** Path or name of the executable. */
  readonly executable: string;
  readonly command: string;
}

const MiB = 1024 ** 2;
export const MIN_STALE_AGE_SECONDS = 60 * 60;
export const MIN_IDLE_SECONDS = 10 * 60;
export const MIN_STALE_BYTES = 150 * MiB;
// An idle runtime still wakes for timers; above this share of one core it is doing work.
const BUSY_CPU_SHARE = 0.005;

export const processKey = (ref: { readonly pid: number; readonly startedAt: number }) =>
  `${ref.pid}:${ref.startedAt}`;

const SYSTEM_PATH = /^\/(System|usr|bin|sbin|Library)\//;
const USER_PREFIX = /^\/usr\/local\/|^\/opt\//;
const AGENT_NAMES = new Set([
  "agy",
  "aider",
  "amp",
  "claude",
  "codex",
  "copilot",
  "cursor-agent",
  "droid",
  "fx",
  "gemini",
  "goose",
  "kiro",
  "kiro-cli",
  "muse",
  "opencode",
  "pi",
]);
const AGENT_COMMAND =
  /\/claude\/versions\/|@anthropic-ai\/|claude-agent-sdk|@openai\/codex|opencode-ai|@github\/copilot|pi-coding-agent|cursor-agent/;
// Services and sessions that are meant to stay, even with nothing attached.
const KEPT_NAMES =
  /^(postgres|redis-server|mysqld|mariadbd|mongod|ollama|dockerd|containerd|colima|limactl|qemu.*|tmux.*|screen|zellij|ssh|sshd|ssh-agent|gpg-agent|tailscaled|syncthing|caffeinate)(:.*)?$/i;
const EIR_COMMAND = /t3code|t3-resource-monitor|\/\.(t3|eir|talos)\/(?!worktrees\/)/i;
const TEST_BROWSER =
  /ms-playwright|\/puppeteer\/|chrome-headless-shell|--headless|--enable-automation/;
const DEV_SERVER =
  /(^|[\s/])(vite|nodemon|webpack-dev-server|react-scripts start|webpack serve|next (dev|start)|next-server|astro dev|nuxt dev|expo start|ng serve|turbo (run )?dev|rails (s|server)|manage\.py runserver|http\.server|metro)(\s|$|\.js)|(npm|pnpm|yarn|bun|vp)( run)? (dev|start|serve)(\s|$|:)|uvicorn .*--reload/;

export function baseName(executable: string) {
  return executable.slice(executable.lastIndexOf("/") + 1).replace(/^-/, "");
}

/** The outermost `.app` an executable lives in. */
export function appName(executable: string): string | null {
  return /^\/(?:[^/]+\/)*?([^/]+)\.app\/Contents\//.exec(executable)?.[1] ?? null;
}

const isTestBrowser = (row: ProcessRow) =>
  TEST_BROWSER.test(row.command) && /chrom|firefox|webkit|headless/i.test(row.executable);

const isSystem = (row: ProcessRow) =>
  SYSTEM_PATH.test(row.executable) && !USER_PREFIX.test(row.executable);

const isAgent = (row: ProcessRow) => {
  const argv0 = row.command.split(" ", 1)[0] ?? "";
  return (
    AGENT_NAMES.has(baseName(row.executable)) ||
    AGENT_NAMES.has(baseName(argv0)) ||
    AGENT_COMMAND.test(row.command)
  );
};

export interface ClassifyInput {
  readonly rows: ReadonlyArray<ProcessRow>;
  readonly ownUid: number;
  readonly selfPid: number;
  /** Jobs the system's service manager runs on purpose, apps included. */
  readonly servicePids: ReadonlySet<number>;
  readonly listeningPids: ReadonlySet<number>;
  readonly agentRootPids: ReadonlySet<number>;
  /** Keys of processes once seen under Eir. */
  readonly seenUnderEir: ReadonlySet<string>;
  /** Since when a process tree has used no CPU, by root key. */
  readonly idleSince: ReadonlyMap<string, number>;
  /** Already asked to close: they stay listed even if that woke them. */
  readonly askedKeys?: ReadonlySet<string>;
  readonly now: number;
}

interface Tree {
  readonly childrenOf: ReadonlyMap<number, ReadonlyArray<ProcessRow>>;
  readonly subtree: (root: ProcessRow) => ReadonlyArray<ProcessRow>;
}

function processTree(rows: ReadonlyArray<ProcessRow>): Tree {
  const childrenOf = new Map<number, ProcessRow[]>();
  for (const row of rows) {
    const siblings = childrenOf.get(row.ppid);
    if (siblings) siblings.push(row);
    else childrenOf.set(row.ppid, [row]);
  }
  return {
    childrenOf,
    subtree: (root) => {
      const members = [root];
      const seen = new Set([root.pid]);
      for (const member of members) {
        for (const child of childrenOf.get(member.pid) ?? []) {
          if (seen.has(child.pid)) continue;
          seen.add(child.pid);
          members.push(child);
        }
      }
      return members;
    },
  };
}

/** Eir itself and everything it started, up to whatever started Eir. */
export function eirProcesses(
  rows: ReadonlyArray<ProcessRow>,
  selfPid: number,
): { readonly all: ReadonlySet<number>; readonly started: ReadonlyArray<ProcessRow> } {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const ancestors = new Set([selfPid]);
  let top = byPid.get(selfPid);
  while (top && top.ppid > 1 && !ancestors.has(top.ppid)) {
    const parent = byPid.get(top.ppid);
    if (!parent) break;
    ancestors.add(parent.pid);
    top = parent;
  }
  const { subtree } = processTree(rows);
  const self = byPid.get(selfPid);
  const all = new Set(ancestors);
  if (top) for (const row of subtree(top)) all.add(row.pid);
  return { all, started: self ? subtree(self).slice(1) : [] };
}

export interface Classified {
  readonly stale: ReadonlyArray<Omit<MemoryProcess, "folder" | "asked">>;
  readonly devServers: ReadonlyArray<Omit<MemoryProcess, "folder" | "asked">>;
  readonly groups: ReadonlyArray<MemoryGroup>;
  /** Keys that may never be signalled. */
  readonly protectedKeys: ReadonlySet<string>;
  /** Roots that could be listed, for tracking how long each has been idle. */
  readonly trees: ReadonlyMap<string, number>;
}

export function classify(input: ClassifyInput): Classified {
  const { rows, ownUid, now } = input;
  const { subtree } = processTree(rows);
  const eir = eirProcesses(rows, input.selfPid).all;
  const agents = new Set<number>();
  for (const row of rows) {
    if (input.agentRootPids.has(row.pid) || isAgent(row)) {
      for (const member of subtree(row)) agents.add(member.pid);
    }
  }

  const isProtected = (row: ProcessRow) =>
    row.pid <= 1 ||
    row.uid !== ownUid ||
    eir.has(row.pid) ||
    agents.has(row.pid) ||
    row.tty !== null ||
    input.servicePids.has(row.pid) ||
    KEPT_NAMES.test(baseName(row.executable)) ||
    EIR_COMMAND.test(row.command) ||
    (!isTestBrowser(row) && (isSystem(row) || appName(row.executable) !== null));

  const protectedKeys = new Set(rows.filter(isProtected).map(processKey));
  const trees = new Map<string, number>();
  const stale: Array<Classified["stale"][number]> = [];
  const devServers: Array<Classified["stale"][number]> = [];
  const listed = new Map<number, "old" | "dev-servers">();

  for (const root of rows) {
    if (root.ppid !== 1) continue;
    const members = subtree(root);
    if (members.some((member) => protectedKeys.has(processKey(member)))) continue;
    const key = processKey(root);
    trees.set(
      key,
      members.reduce((sum, member) => sum + member.cpuSeconds, 0),
    );
    const devServer = members.some(
      (member) =>
        !isTestBrowser(member) &&
        (DEV_SERVER.test(member.command) || input.listeningPids.has(member.pid)),
    );
    const bytes = members.reduce((sum, member) => sum + member.bytes, 0);
    const idleSince = input.idleSince.get(key);
    const idleSeconds = idleSince === undefined ? 0 : Math.max(0, Math.floor(now - idleSince));
    if (bytes < MIN_STALE_BYTES || now - root.startedAt < MIN_STALE_AGE_SECONDS) continue;
    if (!devServer && idleSeconds < MIN_IDLE_SECONDS && !input.askedKeys?.has(key)) continue;
    (devServer ? devServers : stale).push({
      pid: root.pid,
      startedAt: root.startedAt,
      name: baseName(root.executable),
      reason: members.some((member) => input.seenUnderEir.has(processKey(member)))
        ? "left-by-eir"
        : "parent-ended",
      idleSeconds,
      bytes,
    });
    for (const member of members) listed.set(member.pid, devServer ? "dev-servers" : "old");
  }

  const groups = new Map<string, MemoryGroup>();
  for (const row of rows) {
    const app = appName(row.executable);
    const kind =
      listed.get(row.pid) ??
      (agents.has(row.pid)
        ? "agents"
        : eir.has(row.pid) && (app === null || /^(Eir|Talos)/.test(app))
          ? "eir"
          : app !== null
            ? "app"
            : row.uid !== ownUid || isSystem(row)
              ? "system"
              : "other");
    const name = kind === "app" ? app : kind === "other" ? baseName(row.executable) : null;
    const id = `${kind}:${name ?? ""}`;
    const group = groups.get(id);
    groups.set(id, {
      kind,
      name,
      bytes: (group?.bytes ?? 0) + row.bytes,
      processes: (group?.processes ?? 0) + 1,
    });
  }

  const bySize = <A extends { readonly bytes: number }>(items: ReadonlyArray<A>) =>
    items.toSorted((left, right) => right.bytes - left.bytes);
  return {
    stale: bySize(stale),
    devServers: bySize(devServers),
    groups: bySize([...groups.values()]),
    protectedKeys,
    trees,
  };
}

export interface IdleEntry {
  readonly cpuSeconds: number;
  readonly at: number;
  readonly idleSince: number;
}

/** CPU time only grows, so two readings far apart still show whether it was idle between them. */
export function nextIdle(
  previous: ReadonlyMap<string, IdleEntry>,
  trees: ReadonlyMap<string, number>,
  now: number,
): ReadonlyMap<string, IdleEntry> {
  return new Map(
    [...trees].map(([key, cpuSeconds]) => {
      const last = previous.get(key);
      // A short interval keeps its older reading, or slow steady work would never add up.
      if (last && now - last.at < 30) return [key, last] as const;
      const idle =
        last && Math.abs(cpuSeconds - last.cpuSeconds) <= (now - last.at) * BUSY_CPU_SHARE;
      return [key, { cpuSeconds, at: now, idleSince: idle ? last.idleSince : now }] as const;
    }),
  );
}

// Seconds a new level must hold. Falling takes longer, so one episode is not counted twice.
const RAISE_HOLD_SECONDS = 10;
const LOWER_HOLD_SECONDS = 30;
const RANK: Record<MemoryLevel, number> = { normal: 0, warning: 1, critical: 2 };

export interface LevelState extends MemoryStatus {
  readonly raw: MemoryLevel;
  readonly pendingSince: number | null;
}

export const INITIAL_LEVEL: LevelState = {
  level: "normal",
  raw: "normal",
  episode: null,
  pendingSince: null,
};

export function nextLevel(state: LevelState, raw: MemoryLevel, now: number): LevelState {
  if (raw === state.level) return { ...state, raw, pendingSince: null };
  const rising = RANK[raw] > RANK[state.level];
  const sameDirection =
    state.pendingSince !== null && RANK[state.raw] > RANK[state.level] === rising;
  const since = sameDirection ? (state.pendingSince ?? now) : now;
  if (now - since < (rising ? RAISE_HOLD_SECONDS : LOWER_HOLD_SECONDS)) {
    return { ...state, raw, pendingSince: since };
  }
  return {
    level: raw,
    raw,
    pendingSince: null,
    episode: raw === "normal" ? null : (state.episode ?? Math.floor(now)),
  };
}
