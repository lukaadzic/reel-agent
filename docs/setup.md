# Reference

`./setup` does the setup, see the [README](../README.md#set-it-up). This is everything around it: how to use the agent, how it's put together, and what to do when something doesn't work.

Commands are run from the project folder. `pnpm reels` lists them.

## Using it

In Instagram, TikTok or YouTube Shorts, tap share, pick Telegram, and send the reel to your bot. Pasting a link works too. It answers with a plan. Reply `yes` and it does it, `skip` to drop it, or say what to change.

- **Instagram photo posts** work the same way, with every slide. The exception is sharing one in an Instagram DM: that only gives the agent the first slide, because it's all Instagram sends, so copy the post's link and paste it. In a post that mixes photos and videos it sees only the cover of each video, and in a post of only videos it watches the first.
- **`review my reels`** goes back through everything you sent, finds what never got done, and sends a short numbered list. Reply `yes` for all of it or `1 and 3` for some. What you said no to stays out.
- **A pile of reels**: send as many as you like in a row. From three on you get one numbered list instead of a text for each, and it says what came of every reel. Sent more than it can do in an hour? It says so and goes on by itself. If your Mac restarts halfway, it picks up where it was.
- **Try it on a project**: after it sets something up, it may ask if it should try it on one of your projects. Say `yes`, name another project, or `no`. It works in a copy of what's committed, without your `.env` files and without a way to push, and takes up to 40 minutes. In Telegram you get pictures before and after when there's something to see. Then `yes` puts the change on a new `try/` branch, and what you have open stays as it is. `no` throws the copy away. It only does this for projects under git.
- **`/clean`** looks for what you no longer need. Skills and plugins count as unused after 90 days without being opened, and it leaves out anything newer than two weeks and plugins that also work by themselves, like ones with hooks. For rules it takes up to five each time, does up to three small tasks with and without each one on the model you work with, and has another model that doesn't know which is which pick the better answer. A rule only goes on the list when it never helped. That's a small test, so read the list before you say yes. What you clear out is moved to `~/ReelBriefs/attic`, plugins are switched off, and `/undo` brings back the last cleanup. It asks once a month, never at night, and uses some of your Claude plan.
- **"Comment X and I'll send it"**: the agent first looks for the creator's own public copy. If there is none, it tells you what to comment, and you paste what comes back. If it has [its own Instagram account](#an-instagram-account-of-its-own), it does more: it asks you to comment, and follow if needed, from the agent's account on your phone. Then it reads the creator's DM, also when it sits in message requests, answers their bot, opens the link, and texts you a plan. After that it tells you what to undo: the comment, the follow, the chat. It sees the unfollow and confirms it.
- **Other work**: text what you want done, like "fix the typo on my bakery site and push it". It writes the task down, and after your `yes` Claude Code does it on your Mac and texts you the result. It only commits, pushes, deploys or deletes when the task says so. In the middle of a talk about a reel, start with `task:` or `claude:` if it takes your message the wrong way.
  - `codex:` in front gives it to Codex, if you have it installed and signed in. Codex has no internet there and only changes files in one project, so commits, pushes and installs go to Claude.
  - Up to three tasks run next to each other, one per project and an hour each at most. You can keep sending reels. Ask "how's it going?" to see what's running, and `stop` ends it. What it had already changed stays.
  - It uses the project names in `projectsDir`. It won't work on its own folder while it runs from there.
- **Quick to find when you share**: pin the bot's chat in Telegram. On an iPhone, open the share menu, swipe the row of apps to the end, tap More, then Edit, add Telegram to the favorites and drag it to the top. You do that once per phone. Telegram doesn't let bots into the row of suggested people, so the bot can't show up there. With [its own Instagram account](#an-instagram-account-of-its-own) you skip Telegram in Instagram and send reels to it like to a friend.
- **The menu** in Telegram has `/review`, `/clean`, `/undo`, `/status`, `/stop` and `/help`. They work in Instagram DMs too, typed out.

Plans expire after 24 hours. Agent runs are capped at 30 an hour. A cleanup counts as one, though it's a few dozen short questions.

## The bot

Setup makes your Telegram bot through [@ReelAgentSetupBot](https://t.me/ReelAgentSetupBot), using [a feature Telegram has for this](https://core.telegram.org/bots/features#managed-bots). You say hello to it, it sends you a button, and you tap Create. The bot belongs to your account, and only you can open it. Your Mac then picks up the bot's token from the website, with a secret only your Mac knows. The website stores nothing, and the code for it is [one short file](../site/api/bot.ts).

The catch is that Telegram lets a bot like that ask for the tokens of the bots it made, also later. [SECURITY.md](../SECURITY.md#known-weak-spots) says what someone could do with one. If you'd rather not rely on me for that, make the bot yourself:

1. In Telegram, open @BotFather and send `/newbot`.
2. Give it any name, and a username that ends in `bot`.
3. Run `pnpm reels setup telegram` and paste the token when it asks.

To change over later, do the same and delete the old bot in @BotFather.

## How it's put together

- Your Mac asks Telegram for new messages and Telegram holds the answer until there is one, so nothing has to reach your Mac from outside. It reads private messages from your account only, by its number and not its name.
- While the Mac sleeps, nothing runs. Telegram keeps what you send for 24 hours and the agent picks it up when the Mac wakes.
- Links are opened without any login, on Instagram, TikTok and YouTube Shorts only.
- The planner reads the reel and the web. It can only open addresses from the reel, from you, from search results or on a few known sites such as GitHub, so a page can't make it send your details anywhere.
- The planner also gets your own rules and a line on what each installed skill does, from `~/.claude`, your plugins and each project. What you already have isn't planned again.
- What a creator sends goes through a chain. A checker with no tools looks for hidden instructions, stolen keys and fake packages, and what fails is thrown away. Then the planner reads it with web access off and writes the steps. Then the steps alone are checked again. Only then do you see them.
- The builder runs only after a plain yes, in a fresh session that sees only the plan you were sent, with your own Claude deny rules. It leaves uncommitted work alone. If it has to stop, you get the reason and a new plan that works around it.

[SECURITY.md](../SECURITY.md) has the full list of who can do what.

## Files

Everything it keeps is in `~/ReelBriefs`.

| File | What |
|---|---|
| `config.json` | your settings, below |
| `reels/<id>/` | brief, transcript and frames of each reel, as plain files |
| `reports/` | what the builder found out |
| `telegram.json`, `instagram.json`, `webhook.json`, `mail.json` | keys, readable only by you |
| `chat.log`, `tunnel.log`, `ingest.log` | logs |

Settings you can put in `config.json`:

| Name | What | Default |
|---|---|---|
| `projectsDir` | the folder your projects are in | `~/Projects` |
| `briefModel` | the Claude model that reads and plans | `sonnet` |
| `maxFrames` | how many pictures of a reel it looks at | 32 |
| `spamEmail` | the only address it may give a creator | none |
| `inboxPath` | a text file of reel links to read, for example one an iPhone Shortcut writes to. Run `pnpm reels inbox` after setting it | none |

## An Instagram account of its own

This is for creators who only send their guide to people who comment. `pnpm reels setup instagram` walks you through it, about 15 minutes: you make a second Instagram account for the agent and get a key for it from Meta. You keep talking to the agent in Telegram, and it reads the creator's DM by itself. The comment and the follow stay with you, because Meta's API can't do those on someone else's post.

`pnpm reels setup sharing` adds sharing in Instagram DMs, so you can send reels to that account like to a friend. Meta only pushes shared reels to a public address, so this opens an ngrok tunnel to a small server on your Mac. It accepts only deliveries signed with your app secret, and only shares from you.

- Instagram lets the agent write to you there only within 24 hours of your last message.
- After an hour of failed deliveries Meta stops pushing reels, so the agent signs up again as soon as the Mac wakes. If a reel got lost in between, it asks you to send it again.

## Guides sent by email

`pnpm reels setup mail` sets it up. Every creator who asks for an email then gets an address of their own, like `you+spam-1a2b3c4d5e@gmail.com`. Mail to it lands in your normal inbox, and the agent reads links, PDFs and "confirm your email" mails that come to it.

The reading is done by [a small script](../scripts/gmail.gs) in your own Google account. It can only view mail and only answers for those addresses, so your Mac never holds a key to your mailbox. To take it away again, delete the project at [script.google.com](https://script.google.com).

If Gmail filters matter to you, filter on `you+spam-*`, not only on `you+spam`.

## Keep it running with the lid closed

This one is optional and needs your Mac password, because only an admin can change sleep. [The helper](../scripts/com.reelbriefs.awake.plist) checks the power once a minute. Plugged in or above 20% battery, the Mac stays awake with the lid closed. At 20% or less on battery it goes back to normal sleep, so it doesn't run flat in a bag.

```bash
sudo install -o root -g wheel -m 644 scripts/com.reelbriefs.awake.plist /Library/LaunchDaemons/
sudo launchctl bootstrap system /Library/LaunchDaemons/com.reelbriefs.awake.plist
```

Undo:

```bash
sudo launchctl bootout system/com.reelbriefs.awake
sudo rm /Library/LaunchDaemons/com.reelbriefs.awake.plist
sudo pmset -a disablesleep 0
```

After a restart, log in once. The agent starts at login.

## Your reels in other coding agents

`pnpm reels setup agents` does this for Claude Code and Codex. Anything else that speaks MCP over stdio works too: the command is `node`, the arguments are the full path to `src/cli.ts` and `mcp`. Desktop apps often start with an empty `PATH`, so give them one that has `node`, `yt-dlp`, `whisper-cli` and `claude`.

The agent then has four tools, `add_reel`, `list_reels`, `get_reel` and `mark_done`, and a prompt called `work-through-new-reels`.

## When something doesn't work

| What you see | What to do |
|---|---|
| No answer to a text | `pnpm reels status`, then the last lines of `~/ReelBriefs/chat.log` |
| "the code never arrived" | Open the link from setup and tap Start, or send the code to the bot you just made, not to @BotFather. Then run setup again for a new one |
| "no new bot showed up" | It waits 10 minutes, and the code only works for that one run. Run `pnpm reels setup telegram` again, or [make the bot yourself](#the-bot) |
| Telegram says you have too many bots | Delete one with `/deletebot` in @BotFather, then run setup again |
| The token leaked | Send `/revoke` to @BotFather, then `pnpm reels setup telegram` with the new one |
| In Instagram DMs it answers texts but not reels | The Meta app isn't published, or the tunnel is down. Check `~/ReelBriefs/tunnel.log`, then `pnpm reels setup sharing` |
| "that key must open exactly one Instagram account" | Generate the key again and share only the agent's account |
| "that key opens your own account" | Same, you shared your own account and not the agent's |
| "I can't get this one yet" | Nothing, it tries again by itself for about a day |
| It can't read the spam mail | `pnpm reels setup mail` |
| "I never run that kind of command" | That's on purpose. Set that one up by hand if you trust it |

After pulling a new version or changing `src/`, restart it:

```bash
launchctl kickstart -k gui/$(id -u)/com.reelbriefs.chat
```
