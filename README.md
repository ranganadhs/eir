<p align="center">
  <img src="./assets/prod/logo.svg" width="88" height="88" alt="Talos logo: a bronze Corinthian helmet" />
</p>

<h1 align="center">Talos</h1>

<p align="center">One desktop app for all my coding agents.</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> ·
  <a href="#build-from-source">Build</a> ·
  <a href="./docs/README.md">Docs</a> ·
  <a href="./docs/user/keybindings.md">Shortcuts</a> ·
  <a href="./docs/user/faq.md">FAQ</a>
</p>

Talos runs the coding agents on your machine and gives them one fast interface. Start several threads, let each work in its own copy of the code, then review and ship the result.

It works with Claude Code, Codex, Cursor, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, and any [ACP](./docs/user/providers-acp.md) agent.

## What you get

- **Your subscriptions.** Talos drives the agents you are already signed in to. It does not sell tokens.
- **Every agent in one place.** Change models in the middle of a thread, or let one agent [hand a task to another](./docs/user/subagents.md).
- **Git built in.** Give each thread its own worktree, [review the diff](./docs/user/diffs.md), then [commit, push and open a pull request](./docs/user/source-control.md).
- **Tools beside the chat.** A [browser](./docs/user/browser.md), [terminal](./docs/user/terminal.md), [device previews](./docs/user/devices.md) and [voice input](./docs/user/voice-input.md).
- **Automation.** [Workflows](./docs/user/workflows.md), scheduled tasks, and [MCP servers and skills](./docs/user/tools.md).
- **Remote ready.** Run agents on another machine and connect over your local network, Tailscale or [T3 Connect](./docs/user/remote-access.md).

## Install

There are no published downloads yet. [Build the app](#build-from-source), open the `.dmg` from `release/`, and drag Talos to Applications.

The build is not notarized by Apple. If macOS blocks it on another Mac, allow it in **System Settings → Privacy & Security**.

### Sign in to an agent

Talos needs at least one agent that is installed and signed in. For example:

| Agent                                                 | Sign in with        |
| ----------------------------------------------------- | ------------------- |
| [Claude Code](https://claude.com/product/claude-code) | `claude auth login` |
| [Codex CLI](https://developers.openai.com/codex/cli)  | `codex login`       |

[Provider setup](./docs/user/install.md#providers) has the steps for the others.

## Build from source

You need macOS on Apple silicon, Xcode, [Rust](https://rustup.rs), Node 26.15.1 and pnpm 12.26.0.

```sh
git clone https://github.com/ranganadhs/talos.git
cd talos
pnpm install --frozen-lockfile
cp .env.example .env        # turns on T3 Connect
pnpm run dist:desktop:dmg:arm64
```

The finished app is in `release/`. If linking fails with `tapi error: malformed file`, point the build at Xcode's own SDK and run it again:

```sh
export SDKROOT="$(xcode-select -p)/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk"
```

The [development runbook](./docs/operations/00_development.md) covers Windows, Linux and running from source.

## Good to know

- **Your data** is in `~/.talos`. Back up that folder to keep your threads and settings.
- **Updates are manual.** Pull the latest code, build again, and replace the app.
- **Command line.** On macOS and Linux the app installs a `talos` command. The [CLI reference](./docs/user/cli.md) writes it as `t3`; the options are the same.
- **Usage data** can be turned off in Settings. See [what is collected](./docs/user/telemetry.md).

## Working on Talos

```sh
pnpm run dev:desktop      # run the desktop app from source
pnpm run check            # format, lint and type checks
pnpm run check:changed    # checks and tests for what you changed
```

| Folder                    | What is in it                                 |
| ------------------------- | --------------------------------------------- |
| `apps/desktop`            | Electron app                                  |
| `apps/web`                | The interface, in React                       |
| `apps/server`             | Local server that runs the agents             |
| `apps/mobile`             | Phone app, in React Native                    |
| `packages/contracts`      | Messages shared by the server and the clients |
| `packages/client-runtime` | Client logic shared by web and mobile         |
| `docs`                    | User guides, design notes and runbooks        |

Read [AGENTS.md](./AGENTS.md) before changing code, whether you are a person or an agent. The [architecture overview](./docs/internals/01_architecture.md) explains how the parts fit together.

## License

[MIT](./LICENSE). The licence file lists the copyright holders.
