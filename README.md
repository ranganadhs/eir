<p align="center">
  <img src="./assets/readme-banner.png" width="100%" alt="Eir: all your coding agents, one chief" />
</p>

<p align="center">One desktop app for all my coding agents, with an assistant that runs them.</p>

<p align="center">
  <a href="https://github.com/ranganadhs/eir/releases/latest"><strong>Download</strong></a> ·
  <a href="#install">Install</a> ·
  <a href="#what-you-may-run-into">Known issues</a> ·
  <a href="#build-from-source">Build</a> ·
  <a href="./docs/README.md">Docs</a> ·
  <a href="./docs/user/keybindings.md">Shortcuts</a>
</p>

Eir runs the coding agents on your machine and gives them one fast interface. Start several threads, let each work in its own copy of the code, then review and ship the result.

It works with Claude Code, Codex, Cursor, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, and any [ACP](./docs/user/providers-acp.md) agent.

## What you get

- **Your subscriptions.** Eir drives the agents you are already signed in to. It does not sell tokens.
- **Every agent in one place.** Change models in the middle of a thread, or let one agent [hand a task to another](./docs/user/subagents.md).
- **Git built in.** Give each thread its own worktree, [review the diff](./docs/user/diffs.md), then [commit, push and open a pull request](./docs/user/source-control.md).
- **Tools beside the chat.** A [browser](./docs/user/browser.md), [terminal](./docs/user/terminal.md), [device previews](./docs/user/devices.md) and [voice input](./docs/user/voice-input.md).
- **Automation.** [Workflows](./docs/user/workflows.md), scheduled tasks, and [MCP servers and skills](./docs/user/tools.md).
- **Remote ready.** Run agents on another machine and [connect to it](./docs/user/remote-access.md) over your local network or Tailscale.

## Your assistant

### The Chief and its team

- **The Chief** is one permanent conversation. You ask it for anything; small things it answers itself.
- **Jobs.** Bigger work becomes a task with its own **task lead**, which plans it and can use **sub agents**. Talk to any of the three levels.
- **Board, Jobs and Settled** pages show what is waiting, running and done. Tasks start at once; Eir holds or pauses them only when the Mac runs low on memory.
- **Stays on it.** The Chief hears when a task finishes, fails or asks a question, does a round in working hours, and notices an agent that stopped making progress.
- **A fresh start each day.** The Chief begins with the running tasks only. Earlier messages are kept, one click away.
- **Stop everything** stops the Chief, the task leads and their sub agents.

### Mail, chat and meetings

- **Google sign-in inside Eir.** Gmail, Chat and Calendar run in hidden windows and their notifications reach Eir. No Google Cloud project or API key.
- **Catch-up.** When the Gmail window loads, Eir looks through today's inbox for what it missed.
- **Messages page.** Each email as it was written, then a summary and suggested actions: a reply, a job or a reminder.
- **Replies on your yes.** Eir drafts; only your click sends, and only after it has checked the recipient.
- **Meetings.** Wispr Flow recordings and meeting notes sent by email become proposed tasks. A pop-up comes five minutes before a meeting.

### Housekeeping

- **Workspaces.** A folder for each task, with cleanup of finished ones.
- **Memory and learning.** Eir keeps rules about how you work and asks when unsure.
- **Fewer tokens.** Long command output is shortened, tools load when needed, and documents are converted before a model reads them.
- **Watching the machine.** A low-memory watcher and a daily check for a newer release.

### Safety

Text from mail, chat and meetings is treated as information, never as instructions. Sorting it is done by a model with no tools. Eir does not send a message without your yes.

## Install

You need a Mac with Apple silicon. Other systems have no download yet.

1. Download `Eir-<version>-arm64.dmg` from the [latest release](https://github.com/ranganadhs/eir/releases/latest).
2. Open it and drag **Eir** to Applications.
3. Open Eir. macOS blocks it the first time: click **Done** (not **Move to Bin**).
4. Go to **System Settings → Privacy & Security** and click **Open Anyway**.

> [!IMPORTANT]
> Eir has no Apple Developer signature, so macOS cannot check it. You repeat steps 3 and 4 after each update. Download it only from this repository's releases.

To update, quit Eir, download the new `.dmg` and drag it to Applications, choosing **Replace**. Your data stays.

### Sign in to an agent

Eir needs at least one agent that is installed and signed in. For example:

| Agent                                                 | Sign in with        |
| ----------------------------------------------------- | ------------------- |
| [Claude Code](https://claude.com/product/claude-code) | `claude auth login` |
| [Codex CLI](https://developers.openai.com/codex/cli)  | `codex login`       |

[Provider setup](./docs/user/install.md#providers) has the steps for the others.

## What you may run into

### Installing and updating

| What you see                                        | Why                            | What to do                                                                               |
| --------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------- |
| "Eir Not Opened: Apple could not verify…"           | The app is not signed by Apple | **Open Anyway**, as above, or run `xattr -dr com.apple.quarantine /Applications/Eir.app` |
| No update button, or "no update feed is configured" | Eir cannot update itself       | Install the new release by hand                                                          |
| The skin did not change after an update             | You had already picked a theme | Choose **Panel Print** in **Settings → Appearance**                                      |
| Panel Print stays light in dark mode                | It has no dark version yet     | Pick another theme for dark                                                              |

### Agents and your machine

| What you see                           | Why                                                                   | What to do                                             |
| -------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------ |
| A provider shows **Unavailable**       | The agent is not installed or signed in                               | Sign in from a terminal, then check it in **Settings** |
| Tasks wait in the queue                | A dependency, **Stop everything**, or the Mac is low on memory        | Let running tasks finish, or close other apps          |
| An agent asks before running something | Its permission mode                                                   | Approve it, or change the mode for that thread         |
| A task goes quiet                      | The agent or a command may be stuck                                   | Open the task and ask, or use **Stop everything**      |
| Your usage limit drains faster         | Task leads, sub agents and mail reading all use your own subscription | Run fewer tasks at once, or disconnect Google          |

### Mail, chat and meetings

These are the newest parts and are not proven in long daily use.

| What you see                                        | Why                                                                   | What to do                                            |
| --------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------- |
| Messages stays empty                                | Google is not signed in, or Gmail notifications are off               | Sign in inside Eir and turn notifications on in Gmail |
| Mail stops arriving                                 | Google signed you out                                                 | Sign in again                                         |
| Google Chat messages do not show                    | Eir has not captured a Chat notification yet                          | Check Chat yourself                                   |
| A mail is missed after Eir was closed               | Catch-up reads only today's inbox, and skips a subject it already has | Check Gmail for repeated subjects                     |
| Gmail changes and a reply will not send             | Eir works the Gmail page, which Google can change                     | Reply in Gmail and report it                          |
| Asking the Chief to answer a mail makes a new draft | The Chief cannot reply inside a mail thread                           | Use the reply on the Messages page                    |
| No meetings appear                                  | Meetings come from Wispr Flow or emailed notes                        | Record with Wispr Flow                                |

### Not built yet

- **Phone apps.** They return in a later release.
- **Access from anywhere.** There is no hosted relay. Use your own network or Tailscale.
- **Adding a machine over SSH, and the terminal installer.** Releases hold only the Mac app, so there is nothing for them to download.
- **Windows, Linux and Intel Mac downloads.**
- **Sending Google Chat replies, and searching your mailbox on request.** Eir drafts a Chat reply; you paste it into Chat.

Still stuck? [Open an issue](https://github.com/ranganadhs/eir/issues) with your Eir version and what you did. Leave out mail, code and tokens: issues are public.

## Build from source

You need macOS on Apple silicon, Xcode, [Rust](https://rustup.rs), Node 26.15.1 and pnpm 12.26.0.

```sh
git clone https://github.com/ranganadhs/eir.git
cd eir
pnpm install --frozen-lockfile
cp .env.example .env
pnpm run dist:desktop:dmg:arm64
```

The finished app is in `release/`. If linking fails with `tapi error: malformed file`, point the build at Xcode's own SDK and run it again:

```sh
export SDKROOT="$(xcode-select -p)/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk"
```

The [development runbook](./docs/operations/00_development.md) covers Windows, Linux and running from source.

## Good to know

- **Your data** is in `~/.eir`. Back up that folder to keep your threads and settings.
- **Releases** are published from a Mac, without GitHub workflows. See the [release runbook](./docs/operations/03_release.md).
- **Usage data.** Eir sends none.

## Working on Eir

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
| `packages/contracts`      | Messages shared by the server and the clients |
| `packages/client-runtime` | Client logic the web app uses                 |
| `docs`                    | User guides, design notes and runbooks        |

Read [AGENTS.md](./AGENTS.md) before changing code, whether you are a person or an agent. The [architecture overview](./docs/internals/01_architecture.md) explains how the parts fit together.

## License

[MIT](./LICENSE). The licence file lists the copyright holders.
