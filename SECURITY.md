# Security

This agent reads what strangers publish and can run commands on your Mac. That's a risky combination, so here is how it's kept apart and where it's weak.

## Who can do what

| | Reads strangers' words | Web | Your files and shell |
|---|---|---|---|
| Planner, for a reel | yes | only addresses it was given or found by search | no |
| Checker | yes | no | no |
| Planner, for what a creator sent | yes, after the check | no | no |
| Builder | only what its own steps open | yes | yes, after your yes and with your Claude deny rules |
| Claude, for work you text it | what it opens while working | yes | yes, after your yes and with your Claude deny rules |
| Claude, trying something on a copy | what it opens while working | yes | yes, after your yes and with your Claude deny rules. It's told to stay in the copy |
| Cleanup | what skills say about themselves | no | no |
| Codex, for work you text it | what's in the project | cached search only | one project, no keys, no internet from the shell |

- Every set of steps goes past the checker before you see it, whatever it came from. A link you paste yourself counts as yours: the planner opens it like a page from a reel.
- Work you text it starts from your own words. No reel, DM or page goes into it, and you see the task word for word before you say yes. A reel can't start one. It won't work on its own folder, and `stop` ends what's running.
- A trial runs in a copy made from git, so without files git ignores, like `.env`, and without a remote to push to. What changed is read from git and not taken from the agent, and it only sends pictures from its own folder. The copy is not a sandbox: it has the same rights on your Mac as the builder.
- A cleanup shows every name before anything moves. Code does the moving, no model does, and only things that were on the list of unused ones can be on yours.
- Codex doesn't know your Claude deny rules, so it runs in its own sandbox: it writes only in the project, can't read `.env`, `~/.ssh` or the agent's keys, and every command goes past the same list. Your Codex config and its MCP servers are left out.
- Code opens the links creators send, not a model. It only connects to public addresses over https. Pages built by scripts open in a hidden Chrome with an empty profile that has none of your logins.
- PDFs are never opened on your Mac. The model reads them.
- Each creator who asks for an email gets their own random address. The script in your Google account can only view mail, and only answers for those addresses.
- In Telegram it reads private messages from one account, the one that sent the code from your terminal. It knows it by its number, which can't change hands like a username. Forwarded text counts as a stranger's, and only a link in it is used.
- Nothing on your Mac is reachable from outside, unless you turn on sharing in Instagram DMs. Then one public address accepts deliveries signed by Meta and nothing else, apart from showing the privacy page.
- Keys are in `~/ReelBriefs`, readable only by you.

## Known weak spots

- The planner and the checker are language models and can be fooled. That's why the steps are shown to you and a list of commands is refused in code.
- That list is a safety net and won't catch everything. It reads the steps and every shell command the builder types, but not what a script or package does once it runs, and a command written in an odd way (`| "bash"`, `| env bash`) gets past it. A harmless looking package can still be bad. Look at the name before you say yes.
- Rules it adds in plain words, the lines that start with "- ", are shown to you but not held against that list. They may well say to keep `.env` out of git.
- If your home network has IPv6, your devices have addresses that look public. A link could point at one. It would still need to answer over https with a certificate for the name in the link.
- The builder runs real installers with your rights. What a package does once it's installed is outside this project.
- While Claude does work you texted, it can read a web page or a file with bad instructions in it, with your rights on the Mac. It's told to ignore them, risky commands are blocked, and that's all there is. If you paste someone else's words into a task, read what comes back before you say yes.
- Anyone who gets into your Telegram account can talk to your agent as you, and so have work done on your Mac, and the same goes for Instagram if you use it there. Turn on two-step login for them.
- Telegram can read what you and your bot write, because chats with bots aren't end-to-end encrypted. Whoever gets the bot's token can read it too and write to you as the bot, but can't give the agent orders.
- If setup made your bot, it was made through Reel Agent Setup, a bot I run, and Telegram lets that one ask for your bot's token at any time. The website does it once, for the Mac that asked, and stores nothing. You have to trust that, and that nobody breaks into it. If you don't want to, [make the bot yourself](docs/setup.md#the-bot), it takes two minutes.
- Your messages and the text and pictures of your reels go to Anthropic's Claude. Work you give to Codex goes to OpenAI.

## Reporting

Use GitHub's [private vulnerability reporting](https://github.com/lukaadzic/reel-agent/security/advisories/new) and not a public issue. Say what you did and what happened. A message, page or email that gets past the checks counts, and so does anything that reaches the builder without being shown first.

Expect an answer within a week.

## What is proved

The rules in [`rust/rules`](rust/rules/src/lib.rs) decide what no model may: which commands never run, which addresses the planner may open, and what counts as the public internet. They are small on purpose, and [Kani](https://model-checking.github.io/kani/) proves this about them on every pull request:

- No private, loopback or link-local address counts as public, and neither does an IPv6 address that stands for an IPv4 one. This covers every IPv4 and IPv6 address there is.
- An address the planner may open is the start of one it was given or found in a search, or it is on one of twelve listed sites. So a page can't get it to open a link with your details in it. Proved for addresses of up to 24 characters, and for site names of up to 26.
- These are refused in any mix of upper and lower case, wherever they stand in a command: `sudo`, `eval`, `base64`, `osascript`, `launchctl`, `crontab`, `security`, key files, and flags that switch safety off.
- So is a pipe into a shell, by its name or its path, and a download inside `$(…)`, `<(…)` or backticks. Proved for up to 20 characters of spaces and path before the name.

What this doesn't cover: more spaces and longer paths or addresses get the same rules but no proof, harm that none of the rules describe, how an address is read from text, the TypeScript around the rules, and Kani itself. The separate check by a model and your own yes are there for the rest.
