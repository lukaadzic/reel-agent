# Contributing

Bug fixes, better plans, more kinds of pages it can read: all welcome. By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Setup

You need Node 26, pnpm and ffmpeg. A Mac is only for running the agent itself, the tests pass on Linux too.

```bash
git clone https://github.com/lukaadzic/reel-agent.git
cd reel-agent
pnpm install
pnpm typecheck
pnpm test
```

You don't need any accounts, keys or models for this. Tests use a temporary folder and never touch your real `~/ReelBriefs`. There is no build step, Node runs the TypeScript as it is.

To try the video part on a real reel, run `node scripts/try-reel.ts <reel url>`. That one needs the tools and models from `./setup`.

## Good places to start

Each of these is a real gap and has [an issue](https://github.com/lukaadzic/reel-agent/issues?q=is%3Aopen+label%3A%22help+wanted%22). Say there that you're on it, so two people don't do the same.

| What | Where | You'll need |
|---|---|---|
| Catch `\| "bash"` and `\| env bash`, which get past the list of refused commands today | `rust/rules` | Rust, Kani |
| Watch every video in a post that has several, not only the first | `src/media.ts` | TypeScript, yt-dlp |
| Run on Linux, with systemd where launchd is now | `src/service.ts`, `setup` | TypeScript, a Linux machine |
| Write down the share menu steps for Android | `docs/setup.md` | an Android phone |

## Where things are

```mermaid
flowchart LR
    T["telegram.ts<br/>instagram.ts"] -->|"a reel"| C["chat.ts<br/>plan, yes, build"]
    T -->|"other work"| C
    C --> I["ingest.ts<br/>one reel at a time"]
    I --> M["media.ts<br/>video, speech, frames"]
    I --> B["brief.ts<br/>what the reel says"]
    C --> D["guide.ts, mail.ts<br/>what creators send"]
    C --> K["task.ts<br/>Codex and its sandbox"]
    F["fence.ts, rules.ts<br/>rust/rules"] -.->|"can refuse"| C
```

| File | What it does |
|---|---|
| `src/telegram.ts`, `src/instagram.ts`, `src/webhook.ts` | messages in and out, `src/channel.ts` is what they share |
| `src/media.ts`, `src/ingest.ts`, `src/brief.ts` | from a link to a written brief |
| `src/chat.ts` | the conversation, the planner and the builder |
| `src/task.ts` | work you ask for by text, and the sandbox around Codex |
| `src/guide.ts`, `src/mail.ts`, `src/page.ts` | what creators send, and the check on it |
| `src/fence.ts` | the hooks on the planner's web tools and the builder's shell |
| `rust/rules`, `src/rules.ts` | commands that never run, addresses that may be opened, and the proofs |
| `src/setup.ts`, `src/service.ts` | `./setup` and the background jobs |
| `src/mcp.ts` | the server for coding agents |
| `site` | the website, and `site/api/bot.ts`, which makes people's Telegram bots during setup |

## Rules for every PR

- A model that reads something from a stranger gets no files and no shell. If your change needs that, open an issue first.
- Nothing reaches the builder that the owner didn't see in the message they said yes to.
- A check that breaks counts as failed.
- New behavior comes with a test that fails without it. For anything a stranger can send, add a hostile case too.
- A change in `rust/rules` needs Rust: run `pnpm rules` to rebuild `rules.wasm` and commit it too, then `cargo kani` in that folder, about 2 minutes on an M4. A new rule comes with a proof. Nobody needs Rust to use the agent.
- No new dependency if a few lines do the job.
- Never commit keys, account names, message contents or anything from your `~/ReelBriefs`.

Commit messages are short, lowercase summaries, for example `photo posts work now`.

## Who owns what

Reel Agent is [free to use, but not to sell](README.md#license). What you write stays yours. By opening a pull request you let me, Luka Adzic, use it in Reel Agent and license it to others on any terms, for good and at no cost.
