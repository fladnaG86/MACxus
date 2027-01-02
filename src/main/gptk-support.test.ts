import { mkdtemp, mkdir, readlink, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assembleAppleGptk, findGptkSupport, gnutlsDirectory, GPTK_LIB_ENV, gptkLibCandidates, isGptkLib } from './gptk-support.js';

const temporary: string[] = [];
async function tmp(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'macxus-gptk-'));
  temporary.push(dir);
  return dir;
}
afterEach(async () => { await Promise.all(temporary.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

/** A toolkit lib folder: D3DMetal modules (dll + so) mixed with ordinary Wine builtins. */
async function toolkitLib(base: string, { gnutls = true } = {}): Promise<string> {
  const lib = path.join(base, 'lib');
  await mkdir(path.join(lib, 'external', 'D3DMetal.framework'), { recursive: true });
  await writeFile(path.join(lib, 'external', 'libd3dshared.dylib'), '');
  await mkdir(path.join(lib, 'wine', 'x86_64-windows'), { recursive: true });
  await mkdir(path.join(lib, 'wine', 'x86_64-unix'), { recursive: true });
  for (const name of ['d3d11', 'd3d12', 'dxgi', 'nvapi64']) {
    await writeFile(path.join(lib, 'wine', 'x86_64-windows', `${name}.dll`), `pe-${name}`);
    await writeFile(path.join(lib, 'wine', 'x86_64-unix', `${name}.so`), `unix-${name}`);
  }
  // Toolkit Wine builtins must never be linked: PE-only ones, and paired ones like the
  // real toolkit's ntdll/user32/ws2_32, which have a .dll and a .so just like D3DMetal's.
  for (const name of ['kernel32', 'd3d10core', 'mfplat']) await writeFile(path.join(lib, 'wine', 'x86_64-windows', `${name}.dll`), 'builtin');
  for (const name of ['ntdll', 'user32', 'ws2_32', 'winegstreamer']) {
    await writeFile(path.join(lib, 'wine', 'x86_64-windows', `${name}.dll`), 'builtin');
    await writeFile(path.join(lib, 'wine', 'x86_64-unix', `${name}.so`), 'builtin');
  }
  if (gnutls) await writeFile(path.join(lib, 'libgnutls.30.dylib'), '');
  return lib;
}

describe('gptkLibCandidates', () => {
  it('puts the MACXUS_GPTK_LIB override first, then the per-user copy, then the app locations', () => {
    expect(gptkLibCandidates({ [GPTK_LIB_ENV]: '/redist/lib' }, '/Users/me')).toEqual([
      '/redist/lib',
      '/Users/me/Library/Application Support/MACxus-GPTK/current/lib',
      '/Applications/Game Porting Toolkit.app/Contents/Resources/wine/lib',
      '/Users/me/Applications/Game Porting Toolkit.app/Contents/Resources/wine/lib',
    ]);
    expect(gptkLibCandidates({}, '/Users/me')).toHaveLength(3);
  });
});

describe('isGptkLib', () => {
  it('needs D3DMetal, libd3dshared and the d3d12 module on both sides', async () => {
    const lib = await toolkitLib(await tmp());
    expect(isGptkLib(lib)).toBe(true);
    expect(isGptkLib(path.join(lib, 'missing'))).toBe(false);
    await rm(path.join(lib, 'wine', 'x86_64-unix', 'd3d12.so'));
    expect(isGptkLib(lib)).toBe(false);
  });
});

describe('assembleAppleGptk', () => {
  it('links only D3DMetal modules present as both .dll and .so, never paired Wine builtins, and links external/', async () => {
    const base = await tmp();
    const lib = await toolkitLib(base);
    const { root, modules } = await assembleAppleGptk(lib, path.join(base, 'data'));
    expect(root).toBe(path.join(base, 'data', 'gptk-support', 'apple_gptk'));
    expect(modules).toEqual(['d3d11', 'd3d12', 'dxgi', 'nvapi64']);
    expect((await readdir(path.join(root, 'wine', 'x86_64-windows'))).sort()).toEqual(['d3d11.dll', 'd3d12.dll', 'dxgi.dll', 'nvapi64.dll']);
    expect((await readdir(path.join(root, 'wine', 'x86_64-unix'))).sort()).toEqual(['d3d11.so', 'd3d12.so', 'dxgi.so', 'nvapi64.so']);
    expect(await readlink(path.join(root, 'external'))).toBe(path.join(lib, 'external'));
    expect(await readlink(path.join(root, 'wine', 'x86_64-windows', 'd3d12.dll'))).toBe(path.join(lib, 'wine', 'x86_64-windows', 'd3d12.dll'));
  });

  it('rebuilds the view from scratch, dropping modules no longer in the toolkit', async () => {
    const base = await tmp();
    const lib = await toolkitLib(base);
    await assembleAppleGptk(lib, path.join(base, 'data'));
    await rm(path.join(lib, 'wine', 'x86_64-unix', 'nvapi64.so'));
    const { root, modules } = await assembleAppleGptk(lib, path.join(base, 'data'));
    expect(modules).toEqual(['d3d11', 'd3d12', 'dxgi']);
    expect(await readdir(path.join(root, 'wine', 'x86_64-windows'))).not.toContain('nvapi64.dll');
  });
});

describe('gnutlsDirectory', () => {
  it('prefers the toolkit lib folder, then the first fallback that has GnuTLS', async () => {
    const base = await tmp();
    const withTls = await toolkitLib(path.join(base, 'a'));
    const without = await toolkitLib(path.join(base, 'b'), { gnutls: false });
    expect(gnutlsDirectory(withTls, [without])).toBe(withTls);
    expect(gnutlsDirectory(without, [path.join(base, 'missing'), withTls])).toBe(withTls);
    expect(gnutlsDirectory(without, [])).toBeUndefined();
  });
});

describe('findGptkSupport', () => {
  it('returns the assembled view and the toolkit lib as the GnuTLS folder', async () => {
    const base = await tmp();
    const lib = await toolkitLib(base);
    const lines: string[] = [];
    const support = await findGptkSupport(path.join(base, 'data'), line => lines.push(line), [path.join(base, 'missing'), lib], []);
    expect(support).toEqual({ appleGptkRoot: path.join(base, 'data', 'gptk-support', 'apple_gptk'), lib64: lib, source: lib });
    expect(lines.join('\n')).toContain('modules: d3d11, d3d12, dxgi, nvapi64');
  });

  it('warns and still returns support when no GnuTLS is found', async () => {
    const base = await tmp();
    const lib = await toolkitLib(base, { gnutls: false });
    const lines: string[] = [];
    const support = await findGptkSupport(path.join(base, 'data'), line => lines.push(line), [lib], []);
    expect(support?.lib64).toBe(lib);
    expect(lines.some(line => line.startsWith('GnuTLS not found'))).toBe(true);
  });

  it('returns undefined when no toolkit is installed', async () => {
    const base = await tmp();
    expect(await findGptkSupport(path.join(base, 'data'), () => undefined, [path.join(base, 'missing')], [])).toBeUndefined();
  });
});
