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
<a href="https://github.com/lukaadzic/instagram-reel-agent/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/lukaadzic/instagram-reel-agent/actions/workflows/ci.yml/badge.svg"/></a>
<a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache%202.0-blue"/></a>
<img alt="Platform" src="https://img.shields.io/badge/platform-macOS-lightgrey"/>
<a href="CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-blueviolet"/></a>
</p>

</div>

I save a lot of reels about dev tools and then never do anything with them. So I made an agent I can share them to, like I would to a friend, and it does the part I kept skipping. It works from Instagram, TikTok and YouTube Shorts.

It goes something like this:

> **You** share a reel about a Claude Code skill
>
> **Agent** Having a look now.
>
> **Agent** This one's worth it. It gives your agent a checklist for cleaning up a page, and nothing you've got does that.
>
> Install it<br/>
> `npx skills add example/page-cleanup`
>
> Want me to do it?
>
> **You** yes
>
> **Agent** Done. Say "clean up this page" in any project and it kicks in.

## What it does

- **Watches the whole reel.** Speech, what's on screen, and the caption. Instagram photo posts too, every slide.
- **Checks before it suggests.** It looks up the real repo or docs and compares them with the tools and rules you already have, so you don't end up with the same thing twice.
- **Gets the gated stuff.** When a creator says "comment X and I'll send it", it first looks for a public copy. Give the agent [its own Instagram account](docs/setup.md#an-instagram-account-of-its-own) and it does most of the rest: you leave the comment, it reads their DM, answers their bot and opens the link. With `pnpm reels setup mail` it also reads guides that only come by email.
- **Remembers.** Text `review my reels` and it goes back through everything you sent and lists what you never got to.
- **Takes other work too.** Text it "fix the typo on my bakery site" and it hands that to Claude Code on your Mac, after your yes, and texts you when it's done. Start with `codex:` to use Codex.
- **Works with your coding agent.** Claude Code and Codex can look up your reels through a small MCP server.

## Set it up

You need a Mac with [Homebrew](https://brew.sh), a Claude account that works with Claude Code, and [Telegram](https://telegram.org). About 10 minutes, and most of that is a download.

```bash
git clone https://github.com/lukaadzic/instagram-reel-agent.git && cd instagram-reel-agent && ./setup
```

It installs what's missing (Node, pnpm, yt-dlp, ffmpeg, whisper.cpp and Claude Code) and downloads the speech models, about 600 MB. Then you do one thing: send `/newbot` to @BotFather in Telegram (that's Telegram's own account for making bots), paste the token it gives you, and tap Start on the link in your terminal. Setup gives the bot its picture, description and menu. That bot is your agent. Share a reel to it and you're going.

You don't need a second Instagram account, a developer account or a server. These are extras, for when you want them:

| Extra | What it's for | Time |
|---|---|---|
| `pnpm reels setup instagram` | Lets it read the DMs creators send when you comment for a guide | 15 min |
| `pnpm reels setup sharing` | Share reels to that account in Instagram DMs instead of Telegram | 5 min |
| `pnpm reels setup mail` | Lets it read guides that only come by email | 3 min |
| `pnpm reels setup agents` | Your reels in Claude Code and Codex | 10 sec |

If something goes wrong, fix it and run `./setup` again. It skips what's done and picks up where it stopped. `pnpm reels status` shows where you are, and `pnpm reels off` stops everything and deletes the keys. Leave the folder where it is, the agent runs from there.

## How it works

```mermaid
flowchart LR
    R["reel or post"] --> W["watch<br/>yt-dlp, whisper, frames"]
    W --> P["planner<br/>web only"]
    G["creator's DM or email"] --> C["checker<br/>no tools"]
    C --> Q["planner<br/>web off"]
    Q --> V["checker<br/>steps only"]
    P --> V
    V --> Y{"your yes"}
    Y --> B["builder<br/>your Mac"]
```

Everything runs on your Mac. It asks Telegram for your messages, so nothing on your Mac is open to the internet, unless you add sharing in Instagram DMs. Speech is transcribed locally, and Claude does the reading and planning. There's no server of mine in the middle.

## What keeps you safe

Reels, DMs, emails and web pages are written by strangers, and some of them will try things. So the agent that reads them can't touch your Mac, and the agent that can touch your Mac never reads them.

- **Only you give orders.** It listens to one Telegram account, the one that sent the code from your terminal, and to your own Instagram account if you set that up. Text you forward from someone else doesn't count as yours. It reads a creator's DM only if you sent it their reel, and only for a day.
- **Nothing runs without your yes.** You see every step first, and the builder gets exactly what you saw. The same goes for work you ask for yourself.
- **Steps are checked before you see them**, by a model that does nothing else and can only say pass or fail. What a creator sends the agent is checked once more, when it comes in. What fails is thrown away.
- **Some commands are refused**, even if you say yes. That covers downloads piped into a shell, admin rights, and anything near your keys, in the steps you see and in what the builder types. These rules, and the ones for which links may be opened, are written in Rust and [proved with Kani](SECURITY.md#what-is-proved).
- **Your details stay yours.** It never sends a phone number or money, and the only email address it gives out is your spam one.

No agent that reads the internet is unhackable, so read the steps before you say yes. The details and what I know is weak are in [SECURITY.md](SECURITY.md).

## Limits

- Mac only. It uses launchd to stay on.
- The Mac has to be awake and online. There's a [small helper](docs/setup.md#keep-it-running-with-the-lid-closed) that keeps it awake with the lid closed.
- It can only open public posts. A reel from a private account won't work.
- It can't comment on a creator's post, follow, unfollow or delete a chat, because Meta's API doesn't offer that. It asks you to do those and tells you what to undo after.
- Setup through Telegram is new and I use the agent through Instagram DMs myself. If something trips you up, [open an issue](https://github.com/lukaadzic/instagram-reel-agent/issues).
- Work you text it is only as careful as the coding agent doing it, and that one can open web pages. Codex gets no internet and can only change files in one project, so anything with a commit or an install goes to Claude.
- Some pages want proof that a person is looking. It doesn't try to get around that, it sends you the link.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). `pnpm install`, `pnpm test`, and you're in. The tests don't need any accounts or keys.

## Author

Built by Luka Adzic. More work on [GitHub](https://github.com/lukaadzic). Licensed under [Apache-2.0](LICENSE). Not affiliated with Instagram, Meta, Telegram, TikTok or YouTube.
