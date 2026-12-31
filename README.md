# Talos

My personal desktop app for coding agents (Claude Code, Codex, Cursor, OpenCode and others).

## Build

Needs Node 26.15.1 and pnpm 12.26.0.

```sh
pnpm install --frozen-lockfile
cp .env.example .env
pnpm run dist:desktop:dmg:arm64
```

Talos keeps its data in `~/.talos`.

See [LICENSE](LICENSE) for licence and copyright.
