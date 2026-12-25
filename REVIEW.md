# Review guide

Failure in this repo means a stranger's words end up running something on the owner's Mac, or something private leaves it.

- Every claim needs file:line evidence. Call out patterns, not just single instances.
- When `src/chat.ts` changes, check that the builder still gets only the plan the owner was shown, that a crash or a second "yes" can't run it twice, and that `refused()` still runs both before showing and before building.
- When `src/task.ts` changes, check that nothing from a reel, DM or page gets into a task, that it runs only after a yes and never twice, and that Codex still can't write outside the project or read keys.
- When `src/guide.ts` or `src/mail.ts` changes, check that everything a creator sends passes `check` before it is saved, that a broken check counts as failed, and that links and replies still go through `allowed`.
- When `src/page.ts` changes, check that every connection still goes through `lookup`, redirects included, so nothing can reach the local network.
- When `src/fence.ts` changes, check that text written by a model never counts as an address the planner has seen.
- When `rust/rules` changes, check that a proof covers the change, that the proof does not repeat the code it is about, and that `src/rules.ts` still throws when it can't ask.
- When a prompt changes, ask for the real runs that show it still works. Mocked tests don't cover prompts.
- When `src/setup.ts` changes, check that nothing secret is printed, and that running it twice is safe.
- Skip `pnpm-lock.yaml` and anything the typecheck or tests already cover. Style and naming are nits. Five at most.
