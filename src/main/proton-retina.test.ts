import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { prefixRetinaMode } from './proton';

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
