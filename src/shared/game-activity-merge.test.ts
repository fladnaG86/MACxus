import { expect, it } from 'vitest';
import { mergeGameActivity, recordLocalSession } from './game-activity-merge';

const local = { lastPlayed: '2026-12-15T22:00:00.000Z', minutesPlayed: 95, sessions: 2 };

it('keeps Xbox time played whenever Xbox answers', () => {
  expect(mergeGameActivity({ status: 'available', minutesPlayed: 6218, lastPlayed: '2026-12-15T17:11:55.2330085Z' }, local))
    .toMatchObject({ minutesPlayed: 6218, minutesSource: 'xbox', lastPlayed: local.lastPlayed, lastPlayedSource: 'local' });
});
it('falls back to the local record when Xbox has no record of the game', () => {
  expect(mergeGameActivity({ status: 'available', partial: false }, local))
    .toMatchObject({ minutesPlayed: 95, minutesSource: 'local', lastPlayed: local.lastPlayed, lastPlayedSource: 'local' });
  expect(mergeGameActivity({ status: 'error' }, local)).toMatchObject({ status: 'error', minutesPlayed: 95, minutesSource: 'local' });
});
it('keeps a newer Xbox date, such as play on another device', () => {
  expect(mergeGameActivity({ status: 'available', lastPlayed: '2026-12-16T09:00:00Z' }, local)).toMatchObject({ lastPlayed: '2026-12-16T09:00:00Z', lastPlayedSource: 'xbox' });
});
it('returns Xbox activity unchanged without a local record', () => {
  const remote = { status: 'available' as const, minutesPlayed: 1 };
  expect(mergeGameActivity(remote, undefined)).toBe(remote);
});
it('records sessions of at least 30 seconds and ignores failed launches', () => {
  const start = Date.parse('2026-12-16T10:00:00Z');
  expect(recordLocalSession(undefined, start, start + 10_000)).toBeUndefined();
  const first = recordLocalSession(undefined, start, start + 45 * 60_000)!;
  expect(first).toEqual({ lastPlayed: '2026-12-16T10:45:00.000Z', minutesPlayed: 45, sessions: 1 });
  expect(recordLocalSession(first, start, start + 90_000)).toEqual({ lastPlayed: '2026-12-16T10:01:30.000Z', minutesPlayed: 46.5, sessions: 2 });
  expect(recordLocalSession(first, start, start + 8 * 24 * 3_600_000)).toBe(first);
});

it('does not count time the Mac slept', () => {
  const start = Date.parse('2026-12-16T22:00:00Z');
  expect(recordLocalSession(undefined, start, start + 9 * 3_600_000, 8.5 * 3_600_000)).toEqual({ lastPlayed: '2026-12-17T07:00:00.000Z', minutesPlayed: 30, sessions: 1 });
  expect(recordLocalSession(undefined, start, start + 3_600_000, 3_590_000)).toBeUndefined();
});
