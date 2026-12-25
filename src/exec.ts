import { spawn } from 'node:child_process';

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
