import { run } from './exec.ts';

export async function notify(text: string): Promise<void> {
  try {
    // Reel text is untrusted, so it travels as argv item 1 and is never part of the script source.
    await run('osascript', [
      '-e', 'on run argv',
      '-e', 'display notification (item 1 of argv) with title "Reel Briefs"',
      '-e', 'end run',
      '--', text.slice(0, 200),
    ], { timeoutMs: 10_000 });
  } catch {
    // A missed notification must never fail a reel.
  }
}
