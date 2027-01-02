import type { GameActivity, LocalPlayRecord } from './types.js';

/** Sessions shorter than this are launch failures, not play. */
export const MIN_LOCAL_SESSION_MS = 30_000;

/** Add one finished session to the local record kept on this Mac; time the Mac slept does not count. */
export function recordLocalSession(previous: LocalPlayRecord | undefined, startedAt: number, endedAt: number, asleepMs = 0): LocalPlayRecord | undefined {
  const elapsed = endedAt - startedAt - Math.max(0, asleepMs);
  if (!Number.isFinite(elapsed) || elapsed < MIN_LOCAL_SESSION_MS || elapsed > 7 * 24 * 3_600_000) return previous;
  return {
    lastPlayed: new Date(endedAt).toISOString(),
    minutesPlayed: Math.round(((previous?.minutesPlayed ?? 0) + elapsed / 60_000) * 10) / 10,
    sessions: (previous?.sessions ?? 0) + 1,
  };
}

/**
 * Xbox values win when Xbox answers. Time played falls back to the local
 * record only when Xbox has none (games that never publish presence, or Xbox
 * unreachable). Last played takes the newer date: a game without presence keeps
 * an old Xbox date forever, while every launch here is a real session.
 */
export function mergeGameActivity(remote: GameActivity, local: LocalPlayRecord | undefined): GameActivity {
  if (!local) return remote;
  const merged: GameActivity = { ...remote };
  if (remote.minutesPlayed !== undefined) merged.minutesSource = 'xbox';
  else if (local.minutesPlayed > 0) { merged.minutesPlayed = local.minutesPlayed; merged.minutesSource = 'local'; }
  const remoteAt = remote.lastPlayed ? Date.parse(remote.lastPlayed) : NaN;
  const localAt = Date.parse(local.lastPlayed);
  if (Number.isFinite(localAt) && (!Number.isFinite(remoteAt) || localAt > remoteAt)) { merged.lastPlayed = local.lastPlayed; merged.lastPlayedSource = 'local'; }
  else if (Number.isFinite(remoteAt)) merged.lastPlayedSource = 'xbox';
  return merged;
}
