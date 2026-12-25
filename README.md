<div align="center">

<img src="assets/icon.svg" alt="" width="96"/>

<h1>Reel Agent</h1>

<p><strong>Share a reel to it. It works out what the reel shows, texts you a plan, and sets it up on your Mac when you say yes.</strong></p>

<p>
<a href="https://reel-agent.lukaadzic.dev">Website</a>
&nbsp;&middot;&nbsp;
<a href="#set-it-up">Set it up</a>
&nbsp;&middot;&nbsp;
<a href="#what-keeps-you-safe">Safety</a>
&nbsp;&middot;&nbsp;
<a href="docs/setup.md">Reference</a>
&nbsp;&middot;&nbsp;
<a href="CONTRIBUTING.md">Contribute</a>
</p>

<p>
<a href="https://github.com/lukaadzic/reel-agent/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/lukaadzic/reel-agent/actions/workflows/ci.yml/badge.svg"/></a>
<a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-free%20to%20use%2C%20not%20to%20sell-3b0a20"/></a>
<a href="SECURITY.md#what-is-proved"><img alt="Safety rules proved with Kani" src="https://img.shields.io/badge/safety%20rules-proved%20with%20Kani-3b0a20"/></a>
<img alt="Platform" src="https://img.shields.io/badge/platform-macOS-3b0a20"/>
<a href="CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-3b0a20"/></a>
</p>

<a href="https://reel-agent.lukaadzic.dev/#film"><img src="docs/images/launch.webp" alt="A 30-second film. A wall of saved dev reels goes by. One about making your terminal look good is shared from a phone to Reel Agent, which watches it and texts back a plan in three steps. The owner types yes, and the plain terminal on the Mac turns into the colorful one from the reel. For another reel it says to skip it." width="100%"/></a>

<sub><a href="https://reel-agent.lukaadzic.dev/#film">Watch it with sound</a></sub>

</div>

Dev tools get shown off in short videos, and most of them end up in a saved folder. Reel Agent is a chat you share them to instead. It works with Instagram, TikTok and YouTube Shorts, runs on your own Mac, and does nothing until you say yes.

<picture>
<source media="(max-width: 600px)" srcset="docs/images/run-phone.svg"/>
<img src="docs/images/run.svg" alt="You share a reel about security tools. 20 seconds later the agent answers: I'd add just TruffleHog. It scans your repos for leaked keys and checks which ones still work, which nothing you have does. brew install trufflehog. Want me to do it? You say yes. 30 seconds after that: TruffleHog's installed and working. It caught a test key on the first try." width="100%"/>
</picture>

A real run, shortened. The plan came 20 seconds after the share, and the tool was installed 30 seconds after the yes.

## Set it up

You need a Mac with [Homebrew](https://brew.sh), a Claude account that works with Claude Code, and [Telegram](https://telegram.org). About 10 minutes, and most of that is a download.

```bash
git clone https://github.com/lukaadzic/reel-agent.git && cd reel-agent && ./setup
```

It installs what's missing (Node, pnpm, yt-dlp, ffmpeg, whisper.cpp and Claude Code) and downloads the speech models, about 600 MB. Then it shows you a code to scan with your phone:

1. Tap **Start**, then **Make my bot**, then **Create**. Call it whatever you like. It belongs to your Telegram account.
2. Scan the second code and tap **Start**, so your bot knows you.

Share a reel to it and you're going. There's no token to copy and nothing to fill in, and its picture, description and menu are already set. Prefer to make the bot yourself? [That works too](docs/setup.md#the-bot).

You don't need a second Instagram account, a developer account or a server. These are extras, for when you want them:

| Extra | What it's for | Time |
|---|---|---|
| `pnpm reels setup instagram` | Lets it read the DMs creators send when you comment for a guide | 15 min |
| `pnpm reels setup sharing` | Share reels to that account in Instagram DMs instead of Telegram | 5 min |
| `pnpm reels setup mail` | Lets it read guides that only come by email | 3 min |
| `pnpm reels setup agents` | Your reels in Claude Code and Codex | 10 sec |

If something goes wrong, fix it and run `./setup` again. It skips what's done and picks up where it stopped. `pnpm reels status` shows where you are, and `pnpm reels off` stops everything and deletes the keys. Leave the folder where it is, the agent runs from there.

## What it does

- **Watches the whole reel.** Speech, what's on screen, and the caption. Instagram photo posts too, every slide.
- **Checks before it suggests.** It looks up the real repo or docs and compares them with the tools and rules you already have, so you don't end up with the same thing twice.
- **Gets the gated stuff.** When a creator says "comment X and I'll send it", it first looks for a public copy. Give the agent [its own Instagram account](docs/setup.md#an-instagram-account-of-its-own) and it does most of the rest: you leave the comment, it reads their DM, answers their bot and opens the link. With `pnpm reels setup mail` it also reads guides that only come by email.
- **Takes a whole pile.** Send ten reels in a row and you get one numbered list back, with every one of them on it. Answer `1 and 3`, or `yes` for all.
- **Shows you if it was worth it.** After it sets something up, it can try it on a copy of one of your projects and send you before and after. You keep it as a new branch or throw it away.
- **Clears out what you don't need.** Models get better, and old rules and skills start getting in the way. Once a month it asks if it should look for ones you never use, and tests your rules by doing the same small tasks with and without them. Nothing gets deleted, and `/undo` brings it all back.
- **Remembers.** Text `review my reels` and it goes back through everything you sent and lists what you never got to.
- **Takes other work too.** Text it "fix the typo on my bakery site" and it hands that to Claude Code on your Mac, after your yes, and texts you when it's done. Start with `codex:` to use Codex.
- **Works with your coding agent.** Claude Code and Codex can look up your reels through a small MCP server.

## How it works

One agent reads the reel and has no way to touch your Mac. Another can touch your Mac and gets only the steps you saw. Your yes is the only way from one to the other.

```mermaid
flowchart LR
    subgraph read["Reads strangers' words. No files, no shell."]
        direction TB
        R["reel or post"] --> W["watch<br/>yt-dlp, whisper, frames"]
        W --> P["planner<br/>web only"]
        G["creator's DM or email"] --> C["checker<br/>no tools"]
        C --> Q["planner<br/>web off"]
        P --> V["checker<br/>steps only"]
        Q --> V
    end
    V --> Y{"your yes"}
    Y --> B
    subgraph build["Works on your Mac. Gets only the steps."]
        B["builder<br/>refused commands stay refused"]
    end
```

Everything runs on your Mac. My website helps once, to make your Telegram bot, and your messages never go through it. The Mac asks Telegram for your messages, so nothing on your Mac is open to the internet, unless you add sharing in Instagram DMs. Speech is transcribed locally, and Claude does the reading and planning.

The first three steps happen on your Mac, the last one is Claude. Timed on an M4 Pro:

<picture>
<source media="(max-width: 600px)" srcset="docs/images/time-phone.svg"/>
<img src="docs/images/time.svg" alt="Download the reel 3.0 s, turn speech into text 3.2 s, pick 26 pictures 1.2 s, look it up and plan 17.8 s. The first three happen on your Mac, the last one is Claude." width="100%"/>
</picture>

## What keeps you safe

Reels, DMs, emails and web pages are written by strangers, and some of them will try things. That's why reading and building are kept apart.

- **Only you give orders.** It listens to one Telegram account, the one that sent the code from your terminal, and to your own Instagram account if you set that up. Text you forward from someone else doesn't count as yours. It reads a creator's DM only if you sent it their reel, and only for a day.
- **Nothing runs without your yes.** You see every step first, and the builder gets exactly what you saw. The same goes for work you ask for yourself.
- **Steps are checked before you see them**, by a model that does nothing else and can only say pass or fail. What a creator sends the agent is checked once more, when it comes in. What fails is thrown away.
- **Some commands are refused**, even if you say yes. That covers downloads piped into a shell, admin rights, and anything near your keys, in the steps you see and in what the builder types. These rules, and the ones for which links may be opened, are written in Rust and [proved with Kani](SECURITY.md#what-is-proved).
- **Your details stay yours.** It never sends a phone number or money, and the only email address it gives out is your spam one.

No agent that reads the internet is unhackable, so read the steps before you say yes. [SECURITY.md](SECURITY.md) has the details, the known weak spots and what is proved.

## Limits

- Mac only. It uses launchd to stay on.
- The Mac has to be awake and online. There's a [small helper](docs/setup.md#keep-it-running-with-the-lid-closed) that keeps it awake with the lid closed.
- It can only open public posts. A reel from a private account won't work.
- It can't comment on a creator's post, follow, unfollow or delete a chat, because Meta's API doesn't offer that. It asks you to do those and tells you what to undo after.
- Work you text it is only as careful as the coding agent doing it, and that one can open web pages. Codex gets no internet and can only change files in one project, so anything with a commit or an install goes to Claude.
- Some pages want proof that a person is looking. It doesn't try to get around that, it sends you the link.

## Contributing

It's new, and there's a lot left to build. Pick one of the [good first issues](https://github.com/lukaadzic/reel-agent/contribute), or tell me [what broke or what's missing](https://github.com/lukaadzic/reel-agent/issues/new/choose). You don't need a Mac, any accounts, keys or models to start:

```bash
pnpm install && pnpm test
```

[CONTRIBUTING.md](CONTRIBUTING.md) has a map of the code and the rules that keep the agent safe. Found a way past the safety checks? Please [report it privately](SECURITY.md#reporting).

If it saved you a reel from the saved folder, a star helps other people find it.

## License

Use it, change it and share it, for free, at work too. You can't sell it, or a service that's mostly it. That's [Apache 2.0 with the Commons Clause](LICENSE), copyright Luka Adzic.

Not affiliated with Instagram, Meta, Telegram, TikTok or YouTube.
