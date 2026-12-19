import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { prefixRetinaMode, syncPrefixRetinaMode } from './proton';

let dir: string | undefined;
afterEach(async () => { if (dir) await rm(dir, { recursive: true, force: true }); dir = undefined; });
async function prefix(userReg?: string) {
  dir = await mkdtemp(path.join(tmpdir(), 'retina-'));
  if (userReg !== undefined) await writeFile(path.join(dir, 'user.reg'), userReg, 'latin1');
  return dir;
}

it('reads RetinaMode from the Mac Driver section only', async () => {
  const on = '[Software\\\\Wine\\\\Mac Driver] 1797374596\n#time=1\n"AllowSetGamma"=dword:00000000\n"RetinaMode"="y"\n\n[Software\\\\Wine\\\\X11 Driver] 1\n';
  expect(await prefixRetinaMode(await prefix(on))).toBe(true);
  expect(await prefixRetinaMode(await prefix(on.replace('"RetinaMode"="y"', '"RetinaMode"="n"')))).toBe(false);
  const elsewhere = '[Software\\\\Wine\\\\Mac Driver] 1\n"AllowSetGamma"=dword:00000000\n\n[Software\\\\Other] 1\n"RetinaMode"="y"\n';
  expect(await prefixRetinaMode(await prefix(elsewhere))).toBe(false);
});

it('treats a missing value, section or user.reg as off, the Wine default', async () => {
  expect(await prefixRetinaMode(await prefix('[Software\\\\Wine\\\\Mac Driver] 1\n"AllowSetGamma"=dword:00000000\n'))).toBe(false);
  expect(await prefixRetinaMode(await prefix(''))).toBe(false);
  expect(await prefixRetinaMode(await prefix())).toBe(false);
});

it('matches the section and value names case-insensitively, as the registry does', async () => {
  expect(await prefixRetinaMode(await prefix('[Software\\\\Wine\\\\Mac driver] 1\n"retinamode"="y"\n'))).toBe(true);
});

it('turns RetinaMode off only when MACxus turned it on', async () => {
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  const marker = () => access(path.join(dir!, '.macxus-retina')).then(() => true, () => false);
  const off = '[Software\\\\Wine\\\\Mac Driver] 1\n"RetinaMode"="n"\n';
  const on = '[Software\\\\Wine\\\\Mac Driver] 1\n"RetinaMode"="y"\n';
  // A bottle-wide setting the user chose is left alone by a game without the option.
  await prefix(on);
  await syncPrefixRetinaMode('/usr/bin/true', dir!, false, {}, log);
  expect(lines).toEqual([]); expect(await marker()).toBe(false);
  // Already on: MACxus does not claim it.
  await syncPrefixRetinaMode('/usr/bin/true', dir!, true, {}, log);
  expect(lines).toEqual([]); expect(await marker()).toBe(false);
  // MACxus turns it on for a game, and records that it did.
  await writeFile(path.join(dir!, 'user.reg'), off, 'latin1');
  await syncPrefixRetinaMode('/usr/bin/true', dir!, true, {}, log);
  expect(lines).toHaveLength(1); expect(await marker()).toBe(true);
  // A later game without the option turns it back off.
  await writeFile(path.join(dir!, 'user.reg'), on, 'latin1');
  await syncPrefixRetinaMode('/usr/bin/true', dir!, false, {}, log);
  expect(lines).toHaveLength(2); expect(await marker()).toBe(false);
});

it('treats RetinaMode as its own when some game uses the option, even without the marker', async () => {
  const lines: string[] = [];
  await prefix('[Software\\\\Wine\\\\Mac Driver] 1\n"RetinaMode"="y"\n');
  await syncPrefixRetinaMode('/usr/bin/true', dir!, false, {}, line => lines.push(line), true);
  expect(lines).toEqual(['Retina resolution off: the game sees the display at its scaled size; macOS upscales it.']);
});
