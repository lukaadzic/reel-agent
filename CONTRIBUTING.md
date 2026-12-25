# Contributing

Bug fixes, better plans, more kinds of pages it can read: all welcome. By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Setup

You need a Mac with Node 26, pnpm and ffmpeg.

```bash
git clone https://github.com/lukaadzic/instagram-reel-agent.git
cd instagram-reel-agent
pnpm install
pnpm typecheck
pnpm test
```

You don't need any accounts, keys or models for this. Tests use a temporary folder and never touch your real `~/ReelBriefs`. There is no build step, Node runs the TypeScript as it is.

To try the video part on a real reel, run `node scripts/try-reel.ts <reel url>`. That one needs the tools and models from `./setup`.

## Where things are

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

## Rules for every PR

- A model that reads something from a stranger gets no files and no shell. If your change needs that, open an issue first.
- Nothing reaches the builder that the owner didn't see in the message they said yes to.
- A check that breaks counts as failed.
- New behavior comes with a test that fails without it. For anything a stranger can send, add a hostile case too.
- A change in `rust/rules` needs Rust: run `pnpm rules` to rebuild `rules.wasm` and commit it too, then `cargo kani` in that folder, about 2 minutes on an M4. A new rule comes with a proof. Nobody needs Rust to use the agent.
- No new dependency if a few lines do the job.
- Never commit keys, account names, message contents or anything from your `~/ReelBriefs`.

Commit messages are short, lowercase summaries, for example `photo posts work now`.
