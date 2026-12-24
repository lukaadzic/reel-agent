export type Status = 'queued' | 'ready' | 'done' | 'failed';
export type Stage = 'fetch' | 'audio' | 'transcript' | 'frames' | 'brief';

export interface Meta {
  id: string;                 // last path segment of the normalized URL
  url: string;                // normalized
  shortcode: string | null;   // as reported by yt-dlp after fetch
  author: string | null;
  caption: string | null;
  postedAt: string | null;    // ISO
  addedAt: string;            // ISO
  durationSec: number | null;
  status: Status;
  stage: Stage;               // next stage to run
  attempts: number;           // failures since the last success
  nextAttemptAt: string | null;
  error: string | null;
  hasSpeech: boolean | null;
  title: string | null;
  appliesTo: string[];
  actionable: boolean | null;
  note: string | null;
}

export interface Config {
  inboxPath: string | null;
  projectsDir: string;
  whisperModel: string;       // a file in ~/ReelBriefs/models
  maxFrames: number;
  briefModel: string;
  spamEmail: string | null;   // the only address the agent may give a creator who asks for one
}

export interface ProjectEntry { name: string; description: string }

export interface BriefResult { title: string; appliesTo: string[]; actionable: boolean; briefMarkdown: string }

export const BACKOFF_MS: readonly number[] = [5 * 60_000, 60 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000];
export const LOCK_STALE_MS: number = 15 * 60_000;
