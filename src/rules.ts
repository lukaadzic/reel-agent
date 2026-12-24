// The rules that code decides and no model does. They are written in Rust with proofs, see rust/rules. rules.wasm is built from it
// with `pnpm rules`, and CI checks that it still is. When it cannot be loaded or asked, this throws, and nothing gets allowed.
import fs from 'node:fs';
import path from 'node:path';

interface Rules {
  memory: WebAssembly.Memory;
  input_at(): number;
  input_size(): number;
  forbidden(length: number): number;
  open_site(length: number): number;
  is_public(length: number): number;
  known(want: number, have: number): number;
}
const file = path.join(import.meta.dirname, '..', 'rust', 'rules', 'rules.wasm');
const rules = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(file))).exports as unknown as Rules;
const input = new Uint16Array(rules.memory.buffer, rules.input_at(), rules.input_size());

function give(text: string): number {
  if (typeof text !== 'string') throw new Error('nothing to check');
  if (text.length > input.length) throw new Error('too long to check');
  for (let i = 0; i < text.length; i++) input[i] = text.charCodeAt(i);
  return text.length;
}

export const forbidden = (command: string): boolean => rules.forbidden(give(command)) !== 0;
export const openSite = (host: string): boolean => rules.open_site(give(host)) !== 0;
export const isPublic = (ip: string): boolean => rules.is_public(give(ip)) !== 0;
export function known(want: string, have: string): boolean {
  give(want + have);
  return rules.known(want.length, have.length) !== 0;
}
