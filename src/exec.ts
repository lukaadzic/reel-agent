import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; input?: string; signal?: AbortSignal } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      shell: false,
      timeout: opts.timeoutMs ?? 5 * 60_000,
      signal: opts.signal,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    // A child that exits before reading its stdin raises EPIPE; the exit code reports the real failure.
    child.stdin.on('error', () => {});
    child.stdin.end(opts.input);
    child.on('error', (err) => reject(new Error(`${cmd} failed: ${err.message}`)));
    child.on('close', (code, signal) => {
      if (code === 0) return resolve({ stdout, stderr });
      const tail = stderr.trim().slice(-500);
      reject(new Error(`${cmd} failed: ${tail || `exit ${code ?? signal}`}`));
    });
  });
}

export function findOnPath(tool: string, pathEnv: string = process.env.PATH ?? ''): string | null {
  for (const dir of pathEnv.split(':').filter(Boolean)) {
    try {
      fs.accessSync(path.join(dir, tool), fs.constants.X_OK);
      return dir;
    } catch {
      // not in this directory
    }
  }
  return null;
}

// process.execPath is a versioned Cellar path that a Homebrew upgrade deletes or breaks; the PATH entry is a stable symlink.
export function nodeOnPath(): string {
  const dir = findOnPath('node');
  return dir ? path.join(dir, 'node') : process.execPath;
}

// Homebrew can upgrade a library Node is linked against and leave Node itself behind. Then Node cannot start, and with it the shell check
// and every background job. True when it was broken and works again.
export async function mendNode(): Promise<boolean> {
  const node = nodeOnPath();
  const works = () => run(node, ['-v']).then(() => true, () => false);
  if (await works()) return false;
  const formula = /\/Cellar\/(node(?:@\d+)?)\//.exec(fs.realpathSync(node))?.[1];
  // Without the cleanup, which would delete the version this process still runs on.
  if (formula) await run('env', ['HOMEBREW_NO_INSTALL_CLEANUP=1', 'brew', 'upgrade', formula], { timeoutMs: 10 * 60_000 }).catch(() => {});
  if (await works()) return true;
  throw new Error(`Node doesn't start anymore${formula ? `, and brew upgrade ${formula} didn't fix it` : ''}`);
}
