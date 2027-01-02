import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAC_PREFIX_SETTINGS, MAC_RUNTIME_DLLS } from './crossover.js';
import {
  HIGHBALL_ENGINE_ASSET, HIGHBALL_ENGINE_RELEASE, HIGHBALL_ENGINE_SHA256_ASSET, HIGHBALL_ENGINE_SIZE, HIGHBALL_ENGINE_TAG,
  HIGHBALL_FRAMEWORKS, DOWNLOAD_ATTEMPTS, ensureMoltenVkLink, highballEngineInstalled, highballRenderersMissing, installedRenderers, rendererSelection, installBundledD3D12Shim, installHighballEngineOverrides, highballWrapperScript, installHighballEngine, patchPeExportName, prepareD3D12Shim, prepareHighballRunner, signHighballLoaders, HIGHBALL_LOADERS, HIGHBALL_LOADER_IDENTIFIER, type HighballRelease,
} from './highball-engine.js';

const temporary: string[] = [];
async function tmp(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nexus-hb-'));
  temporary.push(dir);
  return dir;
}
afterEach(async () => { await Promise.all(temporary.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** Builds a tiny tarball with the real release layout (./engine/...). */
async function fakeTarball(base: string, complete = true): Promise<Buffer> {
  const tree = path.join(base, 'tree');
  await mkdir(path.join(tree, 'engine/bin'), { recursive: true });
  await mkdir(path.join(tree, 'engine/lib/wine/x86_64-windows'), { recursive: true });
  await mkdir(path.join(tree, 'frameworks'), { recursive: true });
  await writeFile(path.join(tree, 'engine/bin/wine'), '#!/bin/sh\necho wine-11.0\n', { mode: 0o755 });
  await writeFile(path.join(tree, 'engine/bin/wineserver'), '#!/bin/sh\n', { mode: 0o755 });
  if (complete) await writeFile(path.join(tree, 'engine/lib/wine/x86_64-windows/kernelbase.dll'), 'MZ');
  const file = path.join(base, 'engine.tar.gz');
  execFileSync('tar', ['-czf', file, '-C', tree, '.']);
  return readFile(file);
}

function release(bytes: Buffer, overrides: Partial<HighballRelease> = {}): HighballRelease {
  return { ...HIGHBALL_ENGINE_RELEASE, size: bytes.length, sha256: sha(bytes), frameworks: undefined, ...overrides };
}

const FRAMEWORKS_ASSET = HIGHBALL_FRAMEWORKS.url.slice(HIGHBALL_FRAMEWORKS.url.lastIndexOf('/') + 1);
const GSTREAMER_LIB = 'frameworks/GStreamer.framework/Versions/1.0/lib/libgstreamer-1.0.0.dylib';

/** A tiny .tar.xz shaped like the runtime template: <subpath>/GStreamer.framework/... plus a dylib. */
async function fakeFrameworks(base: string, complete = true, renderers: readonly string[] = HIGHBALL_FRAMEWORKS.renderers!.names): Promise<Buffer> {
  const tree = path.join(base, 'fw-tree');
  const frameworks = path.join(tree, HIGHBALL_FRAMEWORKS.subpath);
  await mkdir(path.join(frameworks, 'GStreamer.framework/Versions/1.0/lib'), { recursive: true });
  await writeFile(path.join(frameworks, 'libglib-2.0.0.dylib'), 'glib');
  if (complete) await writeFile(path.join(frameworks, 'GStreamer.framework/Versions/1.0/lib/libgstreamer-1.0.0.dylib'), 'gst');
  // Renderers sit beside Frameworks in the template, under SharedSupport/renderer/<name>/wine.
  for (const name of renderers) {
    const pe = path.join(tree, HIGHBALL_FRAMEWORKS.renderers!.subpath, name, 'wine', 'x86_64-windows');
    await mkdir(pe, { recursive: true });
    await writeFile(path.join(pe, 'd3d11.dll'), `${name}-d3d11`);
  }
  const file = path.join(base, 'frameworks.tar.xz');
  // The pinned framework archive names its app directory directly. GNU tar
  // distinguishes that from a leading './' when extracting a named subtree.
  execFileSync('tar', ['-cJf', file, '-C', tree, HIGHBALL_FRAMEWORKS.subpath.split('/')[0]]);
  return readFile(file);
}

function withFrameworks(rel: HighballRelease, bytes: Buffer, overrides: Partial<HighballRelease['frameworks'] & object> = {}): HighballRelease {
  return { ...rel, frameworks: { ...HIGHBALL_FRAMEWORKS, size: bytes.length, sha256: sha(bytes), ...overrides } };
}

function fetcherFor(files: Record<string, Buffer | string>, seen: string[] = []) {
  return async (url: string) => {
    seen.push(url);
    const name = url.slice(url.lastIndexOf('/') + 1);
    const body = files[name];
    if (body === undefined) return new Response('missing', { status: 404 });
    return new Response(typeof body === 'string' ? body : new Uint8Array(body), { status: 200, headers: { 'content-length': String(Buffer.byteLength(body)) } });
  };
}

describe('pinned Highball release', () => {
  it('names the verified tag, assets and size', () => {
    expect(HIGHBALL_ENGINE_TAG).toBe('engine-wine-11.0-20261014T003801Z-0024-app-packages-0023-spatial-mixer');
    expect(HIGHBALL_ENGINE_ASSET).toBe(`${HIGHBALL_ENGINE_TAG}.tar.gz`);
    expect(HIGHBALL_ENGINE_SHA256_ASSET).toBe(`${HIGHBALL_ENGINE_TAG}.tar.gz.sha256`);
    expect(HIGHBALL_ENGINE_SIZE).toBe(334_884_359);
    expect(HIGHBALL_ENGINE_RELEASE.baseUrl).toBe(`https://github.com/gauthierpiarrette/highball-engine/releases/download/${HIGHBALL_ENGINE_TAG}`);
  });

  it('pins the runtime frameworks Highball installs beside the engine', () => {
    expect(HIGHBALL_ENGINE_RELEASE.frameworks).toBe(HIGHBALL_FRAMEWORKS);
    expect(HIGHBALL_FRAMEWORKS).toEqual({
      url: 'https://github.com/Sikarugir-App/Template/releases/download/v1.0/Template-1.0.31.tar.xz',
      size: 103_184_164,
      sha256: '39f8d3ee1bfbb6f106cddef7a6106159b49d4ac5427e7f138f1284e7091a81f5',
      subpath: 'Template-1.0.31.app/Contents/Frameworks',
      renderers: { subpath: 'Template-1.0.31.app/Contents/SharedSupport/renderer', names: ['dxmt', 'dxvk', 'd9vk'] },
    });
  });
});

describe('highballEngineInstalled', () => {
  it('is undefined until wine, wineserver and kernelbase.dll exist', async () => {
    const data = await tmp();
    expect(highballEngineInstalled(data)).toBeUndefined();
    const root = path.join(data, 'engines/highball', HIGHBALL_ENGINE_TAG);
    await mkdir(path.join(root, 'engine/bin'), { recursive: true });
    await writeFile(path.join(root, 'engine/bin/wine'), '');
    await writeFile(path.join(root, 'engine/bin/wineserver'), '');
    expect(highballEngineInstalled(data)).toBeUndefined();
    await mkdir(path.join(root, 'engine/lib/wine/x86_64-windows'), { recursive: true });
    await writeFile(path.join(root, 'engine/lib/wine/x86_64-windows/kernelbase.dll'), '');
    expect(highballEngineInstalled(data)).toBeUndefined();
    await mkdir(path.dirname(path.join(root, GSTREAMER_LIB)), { recursive: true });
    await writeFile(path.join(root, GSTREAMER_LIB), '');
    expect(highballEngineInstalled(data)).toBe(root);
  });
});

describe('installHighballEngine', () => {
  it('downloads, verifies, extracts and atomically installs the engine', async () => {
    const base = await tmp();
    const data = path.join(base, 'data');
    const tarball = await fakeTarball(base);
    const seen: string[] = [];
    const progress: number[] = [];
    const rel = release(tarball);
    const root = await installHighballEngine(data, fetcherFor({
      [HIGHBALL_ENGINE_ASSET]: tarball,
      [HIGHBALL_ENGINE_SHA256_ASSET]: `${sha(tarball)}  ${HIGHBALL_ENGINE_ASSET}\n`,
    }, seen), (downloaded) => progress.push(downloaded), rel);
    expect(root).toBe(path.join(data, 'engines/highball', HIGHBALL_ENGINE_TAG));
    expect(highballEngineInstalled(data, rel)).toBe(root);
    expect(seen).toContain(`${rel.baseUrl}/${HIGHBALL_ENGINE_ASSET}`);
    expect(seen).toContain(`${rel.baseUrl}/${HIGHBALL_ENGINE_SHA256_ASSET}`);
    expect(progress.at(-1)).toBe(tarball.length);
    expect(await readdir(path.join(data, 'engines/highball'))).toEqual([HIGHBALL_ENGINE_TAG]);
  });

  it('rejects a tarball whose sha256 differs from the published .sha256 and installs nothing', async () => {
    const base = await tmp();
    const data = path.join(base, 'data');
    const tarball = await fakeTarball(base);
    const wrong = 'a'.repeat(64);
    await expect(installHighballEngine(data, fetcherFor({
      [HIGHBALL_ENGINE_ASSET]: tarball,
      [HIGHBALL_ENGINE_SHA256_ASSET]: `${wrong}  ${HIGHBALL_ENGINE_ASSET}\n`,
    }), undefined, release(tarball, { sha256: wrong }))).rejects.toThrow(/SHA-256/);
    expect(highballEngineInstalled(data)).toBeUndefined();
    expect(await readdir(path.join(data, 'engines/highball')).catch(() => [])).toEqual([]);
  });

  it('rejects a published checksum that differs from the pinned one', async () => {
    const base = await tmp();
    const tarball = await fakeTarball(base);
    await expect(installHighballEngine(path.join(base, 'data'), fetcherFor({
      [HIGHBALL_ENGINE_ASSET]: tarball,
      [HIGHBALL_ENGINE_SHA256_ASSET]: `${'b'.repeat(64)}  ${HIGHBALL_ENGINE_ASSET}\n`,
    }), undefined, release(tarball))).rejects.toThrow(/checksum/i);
  });

  it('rejects an unexpected size before extracting', async () => {
    const base = await tmp();
    const data = path.join(base, 'data');
    const tarball = await fakeTarball(base);
    await expect(installHighballEngine(data, fetcherFor({
      [HIGHBALL_ENGINE_ASSET]: tarball,
      [HIGHBALL_ENGINE_SHA256_ASSET]: `${sha(tarball)}  x\n`,
    }), undefined, release(tarball, { size: tarball.length + 1 }))).rejects.toThrow(/dimensione/i);
    expect(highballEngineInstalled(data)).toBeUndefined();
  });

  it('reports an HTTP failure in Italian', async () => {
    const base = await tmp();
    await expect(installHighballEngine(path.join(base, 'data'), fetcherFor({}), undefined, release(Buffer.from('x'))))
      .rejects.toThrow(/Download del motore Highball non riuscito/);
  });

  it('rejects an archive without the expected engine layout', async () => {
    const base = await tmp();
    const data = path.join(base, 'data');
    const tarball = await fakeTarball(base, false);
    await expect(installHighballEngine(data, fetcherFor({
      [HIGHBALL_ENGINE_ASSET]: tarball,
      [HIGHBALL_ENGINE_SHA256_ASSET]: `${sha(tarball)}  x\n`,
    }), undefined, release(tarball))).rejects.toThrow(/incompleto/);
    expect(highballEngineInstalled(data)).toBeUndefined();
  });

  it('installs the runtime frameworks into the engine root after the engine', async () => {
    const base = await tmp();
    const data = path.join(base, 'data');
    const tarball = await fakeTarball(base);
    const frameworks = await fakeFrameworks(base);
    const seen: string[] = [];
    const rel = withFrameworks(release(tarball), frameworks);
    const root = await installHighballEngine(data, fetcherFor({
      [HIGHBALL_ENGINE_ASSET]: tarball,
      [HIGHBALL_ENGINE_SHA256_ASSET]: `${sha(tarball)}  x\n`,
      [FRAMEWORKS_ASSET]: frameworks,
    }, seen), undefined, rel);
    expect(seen).toContain(HIGHBALL_FRAMEWORKS.url);
    expect(await readFile(path.join(root, GSTREAMER_LIB), 'utf8')).toBe('gst');
    expect(await readFile(path.join(root, 'frameworks/libglib-2.0.0.dylib'), 'utf8')).toBe('glib');
    expect(highballEngineInstalled(data, rel)).toBe(root);
    expect(await readdir(path.join(data, 'engines/highball'))).toEqual([HIGHBALL_ENGINE_TAG]);
  });

  it('adds only the frameworks to an engine installed without them', async () => {
    const base = await tmp();
    const data = path.join(base, 'data');
    const tarball = await fakeTarball(base);
    const frameworks = await fakeFrameworks(base);
    await installHighballEngine(data, fetcherFor({ [HIGHBALL_ENGINE_ASSET]: tarball, [HIGHBALL_ENGINE_SHA256_ASSET]: `${sha(tarball)}  x\n` }), undefined, release(tarball));
    const rel = withFrameworks(release(tarball), frameworks);
    expect(highballEngineInstalled(data, rel)).toBeUndefined();
    const seen: string[] = [];
    const root = await installHighballEngine(data, fetcherFor({ [FRAMEWORKS_ASSET]: frameworks }, seen), undefined, rel);
    expect(seen).toEqual([HIGHBALL_FRAMEWORKS.url]);
    expect(highballEngineInstalled(data, rel)).toBe(root);
  });

  it('rejects frameworks whose sha256 differs and leaves them uninstalled', async () => {
    const base = await tmp();
    const data = path.join(base, 'data');
    const tarball = await fakeTarball(base);
    const frameworks = await fakeFrameworks(base);
    const rel = withFrameworks(release(tarball), frameworks, { sha256: 'c'.repeat(64) });
    await expect(installHighballEngine(data, fetcherFor({
      [HIGHBALL_ENGINE_ASSET]: tarball,
      [HIGHBALL_ENGINE_SHA256_ASSET]: `${sha(tarball)}  x\n`,
      [FRAMEWORKS_ASSET]: frameworks,
    }), undefined, rel)).rejects.toThrow(/SHA-256/);
    expect(highballEngineInstalled(data, rel)).toBeUndefined();
    expect((await readdir(path.join(data, 'engines/highball'))).filter((name) => name.startsWith('.'))).toEqual([]);
  });

  it('rejects a frameworks archive without GStreamer', async () => {
    const base = await tmp();
    const data = path.join(base, 'data');
    const tarball = await fakeTarball(base);
    const frameworks = await fakeFrameworks(base, false);
    await expect(installHighballEngine(data, fetcherFor({
      [HIGHBALL_ENGINE_ASSET]: tarball,
      [HIGHBALL_ENGINE_SHA256_ASSET]: `${sha(tarball)}  x\n`,
      [FRAMEWORKS_ASSET]: frameworks,
    }), undefined, withFrameworks(release(tarball), frameworks))).rejects.toThrow(/incomplet/);
  });

  it('returns the existing install without downloading again', async () => {
    const base = await tmp();
    const data = path.join(base, 'data');
    const tarball = await fakeTarball(base);
    const files = { [HIGHBALL_ENGINE_ASSET]: tarball, [HIGHBALL_ENGINE_SHA256_ASSET]: `${sha(tarball)}  x\n` };
    await installHighballEngine(data, fetcherFor(files), undefined, release(tarball));
    const seen: string[] = [];
    await installHighballEngine(data, fetcherFor(files, seen), undefined, release(tarball));
    expect(seen).toEqual([]);
  });
});

describe('highballWrapperScript', () => {
  const script = highballWrapperScript('/Data Root/engine root', '/Apps/Cross Over/apple_gptk', '/Apps/Cross Over/lib64', "/b/xbox-highball's", { D3DM_VENDOR_ID: '0x10de', D3DM_DEVICE_DESCRIPTION: 'NVIDIA GeForce RTX 4070' });

  it('exports the prefix and the D3DMetal wiring with shell quoting', () => {
    expect(script.startsWith('#!/bin/sh\n')).toBe(true);
    expect(script).toContain(`export WINEPREFIX='/b/xbox-highball'"'"'s'`);
    expect(script).toContain("export WINEDLLPATH_PREPEND='/Apps/Cross Over/apple_gptk/wine'");
    expect(script).toContain("export CX_D3DMETALPATH='/Apps/Cross Over/apple_gptk/external'");
    expect(script).toContain(`export DYLD_FALLBACK_LIBRARY_PATH='/Apps/Cross Over/apple_gptk/external:/Data Root/engine root/frameworks:/Data Root/engine root/frameworks/GStreamer.framework/Versions/1.0/lib:/Apps/Cross Over/lib64:'"\${DYLD_FALLBACK_LIBRARY_PATH:-/usr/local/lib:/usr/lib}"`);
    expect(script).toContain(`export DYLD_FALLBACK_FRAMEWORK_PATH='/Apps/Cross Over/apple_gptk/external:/Data Root/engine root/frameworks:'"\${DYLD_FALLBACK_FRAMEWORK_PATH:-/Library/Frameworks:/System/Library/Frameworks}"`);
  });

  it('points GStreamer at the engine runtime plugins with a registry inside the prefix', () => {
    expect(script).toContain("export GST_PLUGIN_SYSTEM_PATH='/Data Root/engine root/frameworks/GStreamer.framework/Versions/1.0/lib/gstreamer-1.0'");
    expect(script).toContain(`export GST_REGISTRY='/b/xbox-highball'"'"'s/.gstreamer-registry.x86_64.bin'`);
  });

  it('defaults msync on and esync off unless already set, and adds profile env the same way', () => {
    expect(script).toContain(`export WINEMSYNC="\${WINEMSYNC:-1}"`);
    expect(script).toContain(`export WINEESYNC="\${WINEESYNC:-0}"`);
    expect(script).toContain(`export D3DM_VENDOR_ID="\${D3DM_VENDOR_ID:-0x10de}"`);
    expect(script).toContain(`export D3DM_DEVICE_DESCRIPTION="\${D3DM_DEVICE_DESCRIPTION:-NVIDIA GeForce RTX 4070}"`);
  });

  it('advertises AVX under Rosetta by default like CrossOver, and 0 unsets it', () => {
    expect(script).toContain(`export ROSETTA_ADVERTISE_AVX="\${ROSETTA_ADVERTISE_AVX:-1}"`);
    expect(script).toContain('if [ "$ROSETTA_ADVERTISE_AVX" = 0 ]; then unset ROSETTA_ADVERTISE_AVX; fi');
  });

  it('launches with the engine wine, waits on wineserver and has a stop branch', () => {
    expect(script).toContain('if [ "${1:-}" = "--nexus-stop-prefix" ]; then');
    expect(script).toContain("  exec '/Data Root/engine root/engine/bin/wineserver' -k");
    expect(script).toContain(`'/Data Root/engine root/engine/bin/wine' "$@" || launch_status=$?`);
    expect(script).toContain(`'/Data Root/engine root/engine/bin/wineserver' -w || wait_status=$?`);
    expect(script).toContain('if [ "$launch_status" -ne 0 ]; then exit "$launch_status"; fi');
    expect(script.indexOf('--nexus-stop-prefix')).toBeGreaterThan(script.indexOf('WINEPREFIX'));
  });

  it('swaps the PlayFab save SDK for the runtime proxy only inside the launch view and puts it back', async () => {
    const { execFileSync } = await import('node:child_process');
    const { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readFileSync, readlinkSync, lstatSync, existsSync, chmodSync } = await import('node:fs');
    const os = await import('node:os');
    const root = mkdtempSync(path.join(os.tmpdir(), 'pgs-'));
    const game = path.join(root, 'game'), view = path.join(root, 'view'), bin = path.join(root, 'engine', 'engine', 'bin');
    mkdirSync(game); mkdirSync(view); mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(game, 'PlayFabGameSave.dll'), 'sdk');
    symlinkSync(path.join(game, 'PlayFabGameSave.dll'), path.join(view, 'PlayFabGameSave.dll'));
    writeFileSync(path.join(root, 'proxy.dll'), 'proxy');
    // The fake wine records what the game would see while it runs.
    writeFileSync(path.join(bin, 'wine'), `#!/bin/sh\ncat "${view}/PlayFabGameSave.dll" "${view}/nexus_pgs_native.dll" > "${root}/seen"\necho "$WINEDLLOVERRIDES" >> "${root}/seen"\n`);
    writeFileSync(path.join(bin, 'wineserver'), '#!/bin/sh\nexit 0\n');
    chmodSync(path.join(bin, 'wine'), 0o755); chmodSync(path.join(bin, 'wineserver'), 0o755);
    const runner = path.join(root, 'runner');
    writeFileSync(runner, highballWrapperScript(path.join(root, 'engine'), '/g', '/l', path.join(root, 'prefix'), {}));
    execFileSync('/bin/sh', [runner, `Z:${view.replaceAll('/', '\\')}\\game.exe`], { env: { PATH: '/usr/bin:/bin', NEXUS_PGS_PROXY: path.join(root, 'proxy.dll') } });
    expect(readFileSync(path.join(root, 'seen'), 'utf8')).toBe('proxysdkplayfabgamesave=n;nexus_pgs_native=n\n');
    expect(lstatSync(path.join(view, 'PlayFabGameSave.dll')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(path.join(view, 'PlayFabGameSave.dll'))).toBe(path.join(game, 'PlayFabGameSave.dll'));
    expect(existsSync(path.join(view, 'nexus_pgs_native.dll'))).toBe(false);
    expect(readFileSync(path.join(game, 'PlayFabGameSave.dll'), 'utf8')).toBe('sdk');
  });

  it('ignores env keys that are not valid shell names and values outside the safe set', () => {
    const unsafe = highballWrapperScript('/e', '/g', '/l', '/p', { 'A;rm -rf /': 'x', SAFE_KEY: '$(touch /tmp/x)', QUOTE: 'a"b' });
    expect(unsafe).not.toContain('rm -rf');
    expect(unsafe).not.toContain('touch');
    expect(unsafe).not.toContain('QUOTE');
  });
});

const MARKER = Buffer.from('Wine builtin DLL');
function dll(): Buffer { const bytes = Buffer.alloc(128, 0x41); MARKER.copy(bytes, 64); return bytes; }

async function fakeEngine(base: string, log: string): Promise<string> {
  const root = path.join(base, 'engine root');
  await mkdir(path.join(root, 'engine/bin'), { recursive: true });
  // The fake wineboot creates system.reg the way wineserver does when it flushes the registry.
  await writeFile(path.join(root, 'engine/bin/wine'), `#!/bin/sh\necho "wine $* PREFIX=$WINEPREFIX" >> '${log}'\nif [ "$1" = "wineboot" ]; then mkdir -p "$WINEPREFIX/drive_c/windows/system32"; : > "$WINEPREFIX/system.reg"; fi\n`, { mode: 0o755 });
  await writeFile(path.join(root, 'engine/bin/wineserver'), `#!/bin/sh\necho "wineserver $*" >> '${log}'\n`, { mode: 0o755 });
  return root;
}

describe('prepareHighballRunner', () => {
  it('creates the separate prefix once, installs stripped DLLs, sets overrides and writes the wrapper', async () => {
    const base = await tmp();
    const log = path.join(base, 'log');
    const engine = await fakeEngine(base, log);
    const bottles = path.join(base, 'bottles');
    const runtime = path.join(base, 'runtime');
    await mkdir(runtime);
    for (const name of MAC_RUNTIME_DLLS) await writeFile(path.join(runtime, name), dll());

    const first = await prepareHighballRunner(engine, '/gptk', '/gptk-lib64', bottles, runtime, { D3DM_VENDOR_ID: '0x10de' });
    const second = await prepareHighballRunner(engine, '/gptk', '/gptk-lib64', bottles, runtime, { D3DM_VENDOR_ID: '0x10de' });

    const prefix = path.join(bottles, 'xbox-highball');
    const calls = (await readFile(log, 'utf8')).split('\n').filter(Boolean);
    expect(calls.filter((line) => line.startsWith('wine wineboot -u'))).toHaveLength(1);
    expect(calls.find((line) => line.startsWith('wine wineboot'))).toContain(`PREFIX=${prefix}`);
    const regAdds = calls.filter((line) => line.includes('reg add'));
    expect(regAdds).toHaveLength(MAC_PREFIX_SETTINGS.length);
    expect(regAdds[0]).toContain('native,builtin');
    expect(regAdds[0]).toContain(`PREFIX=${prefix}`);
    expect(regAdds[0]).not.toContain('--bottle');
    for (const name of MAC_RUNTIME_DLLS) {
      const copied = await readFile(path.join(prefix, 'drive_c/windows/system32', name));
      expect(copied.subarray(64, 80).equals(Buffer.alloc(16))).toBe(true);
    }
    expect((await readFile(path.join(prefix, '.macxus-overrides'), 'utf8')).trim().split('\n')).toEqual(MAC_PREFIX_SETTINGS.map((args) => args.join(' ')));
    expect(first).toEqual(second);
    expect(first.command).toBe(path.join(bottles, 'xodus-highball-wine'));
    expect(first.compatibilityDataPath).toBe(prefix);
    expect(first.stopPrefix).toEqual({ command: first.command, args: ['--nexus-stop-prefix'] });
    expect((await stat(first.command)).mode & 0o777).toBe(0o700);
    const wrapper = await readFile(first.command, 'utf8');
    expect(wrapper).toContain("CX_D3DMETALPATH='/gptk/external'");
    expect(wrapper).toContain('D3DM_VENDOR_ID');
    expect(wrapper).toContain("/gptk-lib64:");
    // The CrossOver bottle is never touched.
    await expect(stat(path.join(bottles, 'xbox'))).rejects.toThrow();
  }, 30_000);

  async function prepareWithLib64(lib64: string, logs: string[]): Promise<void> {
    const base = await tmp();
    const engine = await fakeEngine(base, path.join(base, 'log'));
    const runtime = path.join(base, 'runtime');
    await mkdir(runtime);
    for (const name of MAC_RUNTIME_DLLS) await writeFile(path.join(runtime, name), dll());
    await prepareHighballRunner(engine, '/gptk', lib64, path.join(base, 'bottles'), runtime, {}, (line) => logs.push(line));
  }

  it('warns in Italian but continues when CrossOver has no libgnutls.30.dylib', async () => {
    const lib64 = path.join(await tmp(), 'lib64');
    await mkdir(lib64);
    const logs: string[] = [];
    await prepareWithLib64(lib64, logs);
    expect(logs).toEqual(['GnuTLS non trovato: le connessioni sicure (servizi online) potrebbero non funzionare con il motore Highball.']);
  }, 30_000);

  it('does not warn when libgnutls.30.dylib is present', async () => {
    const lib64 = path.join(await tmp(), 'lib64');
    await mkdir(lib64);
    await writeFile(path.join(lib64, 'libgnutls.30.dylib'), 'x');
    const logs: string[] = [];
    await prepareWithLib64(lib64, logs);
    expect(logs).toEqual([]);
  }, 30_000);

  it('applies the engine overrides before writing the wrapper', async () => {
    const base = await tmp();
    const engine = await fakeEngine(base, path.join(base, 'log'));
    const lib = path.join(engine, 'engine/lib/wine/x86_64-windows');
    await mkdir(lib, { recursive: true });
    await writeFile(path.join(lib, 'winegstreamer.dll'), 'stock');
    const overrides = path.join(base, 'highball-overrides');
    await mkdir(overrides);
    await writeFile(path.join(overrides, 'winegstreamer.dll'), 'patched');
    const runtime = path.join(base, 'runtime');
    await mkdir(runtime);
    for (const name of MAC_RUNTIME_DLLS) await writeFile(path.join(runtime, name), dll());
    await prepareHighballRunner(engine, '/gptk', '/gptk-lib64', path.join(base, 'bottles'), runtime, {}, () => undefined, overrides);
    expect(await readFile(path.join(lib, 'winegstreamer.dll'), 'utf8')).toBe('patched');
  });

  it('reports a prefix that wineboot did not create', async () => {
    const base = await tmp();
    const log = path.join(base, 'log');
    const engine = await fakeEngine(base, log);
    await writeFile(path.join(engine, 'engine/bin/wine'), `#!/bin/sh\necho "boom"\nexit 3\n`, { mode: 0o755 });
    const runtime = path.join(base, 'runtime');
    await mkdir(runtime);
    for (const name of MAC_RUNTIME_DLLS) await writeFile(path.join(runtime, name), dll());
    await expect(prepareHighballRunner(engine, '/gptk', '/gptk-lib64', path.join(base, 'bottles'), runtime, {})).rejects.toThrow(/prefisso Highball/);
  }, 30_000);
});

describe('installHighballEngineOverrides', () => {
  async function setup() {
    const base = await tmp();
    const engine = path.join(base, 'engine root');
    const lib = path.join(engine, 'engine/lib/wine/x86_64-windows');
    const prefix = path.join(base, 'prefix');
    const system32 = path.join(prefix, 'drive_c/windows/system32');
    const overrides = path.join(base, 'highball-overrides');
    await mkdir(lib, { recursive: true });
    await mkdir(system32, { recursive: true });
    await mkdir(overrides);
    await writeFile(path.join(lib, 'winegstreamer.dll'), 'stock gst');
    await writeFile(path.join(system32, 'winegstreamer.dll'), 'stock gst');
    await writeFile(path.join(lib, 'mfplat.dll'), 'stock mfplat');
    return { engine, lib, prefix, system32, overrides };
  }

  it('replaces the engine builtin and the prefix copy, keeping the original once', async () => {
    const { engine, lib, prefix, system32, overrides } = await setup();
    await writeFile(path.join(overrides, 'winegstreamer.dll'), 'patched gst');
    const logs: string[] = [];
    expect(await installHighballEngineOverrides(engine, prefix, overrides, (line) => logs.push(line))).toEqual(['winegstreamer.dll']);
    expect(await readFile(path.join(lib, 'winegstreamer.dll'), 'utf8')).toBe('patched gst');
    expect(await readFile(path.join(system32, 'winegstreamer.dll'), 'utf8')).toBe('patched gst');
    expect(await readFile(path.join(engine, 'overrides-original/winegstreamer.dll'), 'utf8')).toBe('stock gst');
    expect(await readFile(path.join(lib, 'mfplat.dll'), 'utf8')).toBe('stock mfplat');
    expect(logs.join('\n')).toContain('winegstreamer.dll');
    expect(await installHighballEngineOverrides(engine, prefix, overrides)).toEqual([]);
    expect(await readFile(path.join(engine, 'overrides-original/winegstreamer.dll'), 'utf8')).toBe('stock gst');
  });

  it('does not create a prefix copy the prefix did not have', async () => {
    const { engine, prefix, system32, overrides } = await setup();
    await writeFile(path.join(overrides, 'mfplat.dll'), 'patched mfplat');
    expect(await installHighballEngineOverrides(engine, prefix, overrides)).toEqual(['mfplat.dll']);
    await expect(stat(path.join(system32, 'mfplat.dll'))).rejects.toThrow();
  });

  it('restores the original when the override is removed', async () => {
    const { engine, lib, prefix, system32, overrides } = await setup();
    await writeFile(path.join(overrides, 'winegstreamer.dll'), 'patched gst');
    await installHighballEngineOverrides(engine, prefix, overrides);
    await rm(path.join(overrides, 'winegstreamer.dll'));
    expect(await installHighballEngineOverrides(engine, prefix, overrides)).toEqual(['winegstreamer.dll']);
    expect(await readFile(path.join(lib, 'winegstreamer.dll'), 'utf8')).toBe('stock gst');
    expect(await readFile(path.join(system32, 'winegstreamer.dll'), 'utf8')).toBe('stock gst');
    await expect(stat(path.join(engine, 'overrides-original/winegstreamer.dll'))).rejects.toThrow();
  });

  it('ignores DLLs the engine does not ship and a missing override folder', async () => {
    const { engine, lib, prefix, overrides } = await setup();
    await writeFile(path.join(overrides, 'notawinedll.dll'), 'x');
    const logs: string[] = [];
    expect(await installHighballEngineOverrides(engine, prefix, overrides, (line) => logs.push(line))).toEqual([]);
    await expect(stat(path.join(lib, 'notawinedll.dll'))).rejects.toThrow();
    expect(logs.join('\n')).toContain('notawinedll.dll');
    expect(await installHighballEngineOverrides(engine, prefix, path.join(overrides, 'missing'))).toEqual([]);
  });
});

/** A minimal PE32+ with one section holding an export directory named `name`. */
function fakePe(name: string): Buffer {
  const b = Buffer.alloc(0x400);
  b.write('MZ', 0);
  b.writeUInt32LE(0x40, 0x3c);
  b.write('PE\0\0', 0x40, 'latin1');
  b.writeUInt16LE(0x8664, 0x44);
  b.writeUInt16LE(1, 0x46);
  b.writeUInt16LE(0xf0, 0x54);
  const opt = 0x58;
  b.writeUInt16LE(0x20b, opt);
  b.writeUInt32LE(0x1000, opt + 112);
  b.writeUInt32LE(0x60, opt + 116);
  const section = opt + 0xf0;
  b.write('.edata', section, 'latin1');
  b.writeUInt32LE(0x100, section + 8);
  b.writeUInt32LE(0x1000, section + 12);
  b.writeUInt32LE(0x200, section + 16);
  b.writeUInt32LE(0x200, section + 20);
  b.writeUInt32LE(0x1040, 0x200 + 12);
  b.write(`${name}\0`, 0x240, 'latin1');
  return b;
}

describe('patchPeExportName', () => {
  it('renames the export directory name in place', () => {
    const patched = patchPeExportName(fakePe('d3d12.dll'), 'apd12.dll');
    expect(patched.toString('latin1', 0x240, 0x24a)).toBe('apd12.dll\0');
    expect(patched.length).toBe(0x400);
  });

  it('refuses a name of another length', () => {
    expect(() => patchPeExportName(fakePe('d3d12.dll'), 'longer_name.dll')).toThrow();
  });

  it('accepts real D3DMetal d3d12.dll when CrossOver is installed', async () => {
    const gptk = '/Applications/CrossOver.app/Contents/SharedSupport/CrossOver/lib64/apple_gptk';
    let real: Buffer;
    try { real = await readFile(path.join(gptk, 'wine', 'x86_64-windows', 'd3d12.dll')); } catch { return; }
    const patched = patchPeExportName(real, 'apd12.dll');
    expect(patched.length).toBe(real.length);
    expect(patched.equals(real)).toBe(false);
  });
});

describe('prepareD3D12Shim', () => {
  async function layout(): Promise<{ shim: string; gptk: string }> {
    const root = await tmp();
    const shim = path.join(root, 'shim');
    const gptk = path.join(root, 'gptk');
    await mkdir(path.join(shim, 'wine', 'x86_64-windows'), { recursive: true });
    await mkdir(path.join(gptk, 'wine', 'x86_64-windows'), { recursive: true });
    await mkdir(path.join(gptk, 'wine', 'x86_64-unix'), { recursive: true });
    await writeFile(path.join(shim, 'wine', 'x86_64-windows', 'd3d12.dll'), 'shim');
    await writeFile(path.join(gptk, 'wine', 'x86_64-windows', 'd3d12.dll'), fakePe('d3d12.dll'));
    await writeFile(path.join(gptk, 'wine', 'x86_64-unix', 'd3d12.so'), 'unix');
    return { shim, gptk };
  }

  it('is undefined when no shim is installed', async () => {
    const root = await tmp();
    expect(await prepareD3D12Shim(path.join(root, 'none'), path.join(root, 'gptk'))).toBeUndefined();
  });

  it('lays out D3DMetal d3d12 as apd12 beside the shim and links its unix half', async () => {
    const { shim, gptk } = await layout();
    const result = await prepareD3D12Shim(shim, gptk);
    const real = path.join(shim, 'wine', 'x86_64-windows', 'apd12.dll');
    expect(result).toEqual({ dir: shim, realDll: real });
    expect((await readFile(real)).toString('latin1', 0x240, 0x24a)).toBe('apd12.dll\0');
    expect(await (await import('node:fs/promises')).readlink(path.join(shim, 'wine', 'x86_64-unix', 'apd12.so')))
      .toBe(path.join(gptk, 'wine', 'x86_64-unix', 'd3d12.so'));
  });

  it('is idempotent', async () => {
    const { shim, gptk } = await layout();
    const first = await prepareD3D12Shim(shim, gptk);
    expect(await prepareD3D12Shim(shim, gptk)).toEqual(first);
  });
});

describe('highballWrapperScript shim wiring', () => {
  it('prepends the shim directory and points HB_D3D12_REAL at apd12', () => {
    const script = highballWrapperScript('/e', '/gptk', '/lib64', '/p', {}, { dir: '/Data/shim dir', realDll: '/Data/shim dir/wine/x86_64-windows/apd12.dll' });
    expect(script).toContain("  export WINEDLLPATH_PREPEND='/Data/shim dir/wine:/gptk/wine'");
    expect(script).toContain("  export HB_D3D12_REAL='Z:\\Data\\shim dir\\wine\\x86_64-windows\\apd12.dll'");
  });

  it('uses the shim only when HB_D3D12_TSSHIM is set to a value other than 0', async () => {
    const { execFileSync } = await import('node:child_process');
    const { mkdtempSync, mkdirSync, writeFileSync, chmodSync } = await import('node:fs');
    const os = await import('node:os');
    const root = mkdtempSync(path.join(os.tmpdir(), 'shimwire-'));
    const bin = path.join(root, 'engine', 'engine', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'wine'), `#!/bin/sh\nprintf '%s|%s\\n' "$WINEDLLPATH_PREPEND" "\${HB_D3D12_REAL:-}" > "${root}/seen"\n`);
    writeFileSync(path.join(bin, 'wineserver'), '#!/bin/sh\nexit 0\n');
    chmodSync(path.join(bin, 'wine'), 0o755); chmodSync(path.join(bin, 'wineserver'), 0o755);
    const shim = { dir: '/s', realDll: '/s/wine/x86_64-windows/apd12.dll' };
    const seen = (extraEnv: Record<string, string>, env: Record<string, string> = {}) => {
      const runner = path.join(root, 'runner');
      writeFileSync(runner, highballWrapperScript(path.join(root, 'engine'), '/gptk', '/l', path.join(root, 'p'), extraEnv, shim));
      execFileSync('/bin/sh', [runner, 'game.exe'], { env: { PATH: '/usr/bin:/bin', ...env }, stdio: ['ignore', 'ignore', 'ignore'] });
      return readFileSync(path.join(root, 'seen'), 'utf8').trim();
    };
    const { readFileSync } = await import('node:fs');
    expect(seen({})).toBe('/gptk/wine|');
    expect(seen({ HB_D3D12_TSSHIM: '1' })).toBe('/s/wine:/gptk/wine|Z:\\s\\wine\\x86_64-windows\\apd12.dll');
    expect(seen({ HB_D3D12_TSSHIM: '1' }, { HB_D3D12_TSSHIM: '0' })).toBe('/gptk/wine|');
    expect(seen({}, { HB_D3D12_TSSHIM: '1' })).toBe('/s/wine:/gptk/wine|Z:\\s\\wine\\x86_64-windows\\apd12.dll');
  });

  it('installs the bundled shim build and leaves a matching one alone', async () => {
    const { mkdtempSync, writeFileSync, readFileSync, statSync } = await import('node:fs');
    const os = await import('node:os');
    const root = mkdtempSync(path.join(os.tmpdir(), 'shiminst-'));
    const bundled = path.join(root, 'bundled.dll');
    writeFileSync(bundled, 'shim v2');
    const target = path.join(root, 'shim', 'wine', 'x86_64-windows', 'd3d12.dll');
    await installBundledD3D12Shim(path.join(root, 'shim'), bundled);
    expect(readFileSync(target, 'utf8')).toBe('shim v2');
    const before = statSync(target).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await installBundledD3D12Shim(path.join(root, 'shim'), bundled);
    expect(statSync(target).mtimeMs).toBe(before);
    await installBundledD3D12Shim(path.join(root, 'other'), path.join(root, 'missing.dll'));
    expect(() => statSync(path.join(root, 'other'))).toThrow();
  });

  // The build is not in git (*.dll); scripts/build-d3d12-shim.mjs writes it before packaging.
  const shimBuild = path.join(__dirname, '../../assets/d3d12-shim/d3d12.dll');
  it.runIf(existsSync(shimBuild))('ships a shim build with the Wine builtin marker', async () => {
    const { readFileSync } = await import('node:fs');
    const dll = readFileSync(shimBuild);
    expect(dll.toString('latin1', 0, 2)).toBe('MZ');
    expect(dll.toString('latin1', 0x40, 0x40 + 16)).toBe('Wine builtin DLL');
  });

  it('leaves the wrapper unchanged without a shim', () => {
    const script = highballWrapperScript('/e', '/gptk', '/lib64', '/p', {});
    expect(script).toContain("export WINEDLLPATH_PREPEND='/gptk/wine'");
    expect(script).not.toContain('HB_D3D12_REAL');
  });
});

describe('Highball renderers from the template', () => {
  const engineFiles = (tarball: Buffer) => ({ [HIGHBALL_ENGINE_ASSET]: tarball, [HIGHBALL_ENGINE_SHA256_ASSET]: `${sha(tarball)}  x\n` });

  it('installs each renderer under <engine>/renderers/<name>', async () => {
    const base = await tmp();
    const data = path.join(base, 'data');
    const tarball = await fakeTarball(base);
    const frameworks = await fakeFrameworks(base);
    const root = await installHighballEngine(data, fetcherFor({ ...engineFiles(tarball), [FRAMEWORKS_ASSET]: frameworks }), undefined, withFrameworks(release(tarball), frameworks));
    for (const name of ['dxmt', 'dxvk', 'd9vk']) {
      expect(await readFile(path.join(root, 'renderers', name, 'wine/x86_64-windows/d3d11.dll'), 'utf8')).toBe(`${name}-d3d11`);
    }
    expect(installedRenderers(root)).toEqual(['dxmt', 'dxvk', 'd9vk']);
  });

  it('keeps an install from before renderers launchable, and adds them on the next install', async () => {
    const base = await tmp();
    const data = path.join(base, 'data');
    const tarball = await fakeTarball(base);
    const frameworks = await fakeFrameworks(base);
    const rel = withFrameworks(release(tarball), frameworks);
    const root = await installHighballEngine(data, fetcherFor({ ...engineFiles(tarball), [FRAMEWORKS_ASSET]: frameworks }), undefined, rel);
    await rm(path.join(root, 'renderers'), { recursive: true, force: true });
    expect(highballEngineInstalled(data, rel)).toBe(root);
    const seen: string[] = [];
    await installHighballEngine(data, fetcherFor({ [FRAMEWORKS_ASSET]: frameworks }, seen), undefined, rel);
    expect(seen).toEqual([HIGHBALL_FRAMEWORKS.url]);
    expect(installedRenderers(root)).toEqual(['dxmt', 'dxvk', 'd9vk']);
    // Complete now: a further install downloads nothing.
    const again: string[] = [];
    await installHighballEngine(data, fetcherFor({}, again), undefined, rel);
    expect(again).toEqual([]);
  });

  it('never replaces the libraries of an installed engine while a game uses it', async () => {
    const base = await tmp();
    const data = path.join(base, 'data');
    const tarball = await fakeTarball(base);
    const frameworks = await fakeFrameworks(base);
    const rel = withFrameworks(release(tarball), frameworks);
    const refuse = () => { throw new Error('game running'); };
    // A first install replaces nothing, so a running game does not block it.
    const root = await installHighballEngine(data, fetcherFor({ ...engineFiles(tarball), [FRAMEWORKS_ASSET]: frameworks }), undefined, rel, undefined, refuse);
    await rm(path.join(root, 'renderers'), { recursive: true, force: true });
    await writeFile(path.join(root, 'frameworks', 'in-use'), 'x');
    const seen: string[] = [];
    await expect(installHighballEngine(data, fetcherFor({ [FRAMEWORKS_ASSET]: frameworks }, seen), undefined, rel, undefined, refuse)).rejects.toThrow('game running');
    expect(seen).toEqual([]);
    // A game started during the download is caught before the swap.
    let calls = 0;
    await expect(installHighballEngine(data, fetcherFor({ [FRAMEWORKS_ASSET]: frameworks }, seen), undefined, rel, undefined, () => { if (++calls > 1) refuse(); })).rejects.toThrow('game running');
    expect(seen).toEqual([HIGHBALL_FRAMEWORKS.url]);
    expect(await readFile(path.join(root, 'frameworks', 'in-use'), 'utf8')).toBe('x');
    expect(highballEngineInstalled(data, rel)).toBe(root);
  });

  it('rejects a template that lacks one of the pinned renderers', async () => {
    const base = await tmp();
    const data = path.join(base, 'data');
    const tarball = await fakeTarball(base);
    const frameworks = await fakeFrameworks(base, true, ['dxmt', 'd9vk']);
    await expect(installHighballEngine(data, fetcherFor({ ...engineFiles(tarball), [FRAMEWORKS_ASSET]: frameworks }), undefined, withFrameworks(release(tarball), frameworks)))
      .rejects.toThrow(/incomplet/);
  });
});

describe('Highball download retries', () => {
  const engineFiles = (tarball: Buffer) => ({ [HIGHBALL_ENGINE_ASSET]: tarball, [HIGHBALL_ENGINE_SHA256_ASSET]: `${sha(tarball)}  x\n` });

  it('retries a transient "fetch failed" and then installs', async () => {
    const base = await tmp();
    const data = path.join(base, 'data');
    const tarball = await fakeTarball(base);
    const frameworks = await fakeFrameworks(base);
    const inner = fetcherFor({ ...engineFiles(tarball), [FRAMEWORKS_ASSET]: frameworks });
    let failures = 0;
    const flaky = async (url: string) => {
      if (url === HIGHBALL_FRAMEWORKS.url && failures++ === 0) throw new TypeError('fetch failed');
      return inner(url);
    };
    const root = await installHighballEngine(data, flaky, undefined, withFrameworks(release(tarball), frameworks));
    expect(failures).toBe(2);
    expect(existsSync(path.join(root, GSTREAMER_LIB))).toBe(true);
  });

  it('gives up after DOWNLOAD_ATTEMPTS transient failures', async () => {
    const base = await tmp();
    const tarball = await fakeTarball(base);
    let calls = 0;
    const down = async () => { calls++; throw new TypeError('fetch failed'); };
    await expect(installHighballEngine(path.join(base, 'data'), down, undefined, release(tarball))).rejects.toThrow('fetch failed');
    expect(calls).toBe(DOWNLOAD_ATTEMPTS);
  }, 15_000);

  it('never retries a 404 or a checksum mismatch', async () => {
    const base = await tmp();
    const data = path.join(base, 'data');
    const tarball = await fakeTarball(base);
    const frameworks = await fakeFrameworks(base);
    const missing: string[] = [];
    await expect(installHighballEngine(data, fetcherFor(engineFiles(tarball), missing), undefined, withFrameworks(release(tarball), frameworks))).rejects.toThrow(/HTTP 404/);
    expect(missing.filter(url => url === HIGHBALL_FRAMEWORKS.url)).toHaveLength(1);
    const wrong: string[] = [];
    await expect(installHighballEngine(data, fetcherFor({ [FRAMEWORKS_ASSET]: frameworks }, wrong), undefined, withFrameworks(release(tarball), frameworks, { sha256: 'c'.repeat(64) }))).rejects.toThrow(/SHA-256/);
    expect(wrong).toHaveLength(1);
  });
});

describe('rendererSelection (per-launch CX_GRAPHICS_BACKEND)', () => {
  /** Runs the generated case block in /bin/sh and reports the resulting search path. */
  function select(renderers: Parameters<typeof rendererSelection>[1], backend?: string): { prepend: string; stderr: string } {
    const script = ['export WINEDLLPATH_PREPEND=/gptk/wine', ...rendererSelection('/E', renderers), 'printf %s "${WINEDLLPATH_PREPEND-UNSET}"'].join('\n');
    const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', ...(backend === undefined ? {} : { CX_GRAPHICS_BACKEND: backend }) };
    const result = spawnSync('/bin/sh', ['-c', script], { env, encoding: 'utf8' });
    return { prepend: result.stdout, stderr: result.stderr };
  }
  const all = ['dxmt', 'dxvk', 'd9vk'] as const;

  it('keeps D3DMetal by default and for d3dmetal', () => {
    expect(select(all).prepend).toBe('/gptk/wine');
    expect(select(all, 'd3dmetal').prepend).toBe('/gptk/wine');
  });

  it('puts DXMT, or D9VK before DXVK, in front of the engine builtins', () => {
    expect(select(all, 'dxmt').prepend).toBe('/E/renderers/dxmt/wine');
    expect(select(all, 'dxvk').prepend).toBe('/E/renderers/d9vk/wine:/E/renderers/dxvk/wine');
    expect(select(['dxvk'], 'dxvk').prepend).toBe('/E/renderers/dxvk/wine');
  });

  it('puts the MoltenVK link folder first on the dyld fallback path for DXVK only', () => {
    const dyld = (backend: string) => spawnSync('/bin/sh', ['-c',
      ['export DYLD_FALLBACK_LIBRARY_PATH=/fw:/usr/lib', ...rendererSelection("/E it's", all), 'printf %s "$DYLD_FALLBACK_LIBRARY_PATH"'].join('\n')],
      { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', CX_GRAPHICS_BACKEND: backend }, encoding: 'utf8' }).stdout;
    expect(dyld('dxvk')).toBe("/E it's/renderers/vulkan:/fw:/usr/lib");
    expect(dyld('dxmt')).toBe('/fw:/usr/lib');
    expect(dyld('d3dmetal')).toBe('/fw:/usr/lib');
  });

  it('uses Wine built-in rendering for wined3d', () => {
    expect(select(all, 'wined3d').prepend).toBe('UNSET');
  });

  it('falls back to D3DMetal, with a message, for unknown or uninstalled renderers', () => {
    const unknown = select(all, 'vulkan; rm -rf /');
    expect(unknown.prepend).toBe('/gptk/wine');
    expect(unknown.stderr).toContain('is not available with Highball: using D3DMetal');
    expect(select(['dxvk'], 'dxmt').prepend).toBe('/gptk/wine');
  });

  it('adds nothing to the wrapper when no renderer is installed', () => {
    expect(rendererSelection('/E', [])).toEqual([]);
    const quiet = select([], 'dxmt');
    expect(quiet).toEqual({ prepend: '/gptk/wine', stderr: '' });
  });

  it('turns the D3D12 shim off when another renderer is chosen', () => {
    const script = highballWrapperScript('/E', '/gptk', '/lib64', '/prefix', {}, { dir: '/shim', realDll: '/shim/real.dll' } as never, ['dxmt']);
    expect(script).toContain('if [ "${HB_D3D12_TSSHIM:-0}" != 0 ] && [ "${CX_GRAPHICS_BACKEND:-d3dmetal}" = d3dmetal ]; then');
    expect(script.indexOf('case "${CX_GRAPHICS_BACKEND:-d3dmetal}" in')).toBeLessThan(script.indexOf('HB_D3D12_TSSHIM'));
  });
});

describe('highballRenderersMissing', () => {
  it('is true only for an installed engine without its renderers', async () => {
    const base = await tmp();
    const data = path.join(base, 'data');
    const tarball = await fakeTarball(base);
    const frameworks = await fakeFrameworks(base);
    const rel = withFrameworks(release(tarball), frameworks);
    expect(highballRenderersMissing(data, rel)).toBe(false);
    const root = await installHighballEngine(data, fetcherFor({ [HIGHBALL_ENGINE_ASSET]: tarball, [HIGHBALL_ENGINE_SHA256_ASSET]: `${sha(tarball)}  x\n`, [FRAMEWORKS_ASSET]: frameworks }), undefined, rel);
    expect(highballRenderersMissing(data, rel)).toBe(false);
    await rm(path.join(root, 'renderers', 'dxvk'), { recursive: true, force: true });
    expect(highballRenderersMissing(data, rel)).toBe(true);
  });
});

describe('ensureMoltenVkLink', () => {
  it('links renderers/vulkan/libMoltenVK.dylib to the real MoltenVK, idempotently', async () => {
    const root = await tmp();
    expect(await ensureMoltenVkLink(root)).toBe(false);
    await mkdir(path.join(root, 'frameworks'), { recursive: true });
    await writeFile(path.join(root, 'frameworks', 'libMVK.dylib'), 'moltenvk');
    await writeFile(path.join(root, 'frameworks', 'libMoltenVK.dylib'), 'khronos-loader');
    expect(await ensureMoltenVkLink(root)).toBe(true);
    const link = path.join(root, 'renderers', 'vulkan', 'libMoltenVK.dylib');
    expect(await readFile(link, 'utf8')).toBe('moltenvk');
    expect(await ensureMoltenVkLink(root)).toBe(true);
    expect(await readFile(link, 'utf8')).toBe('moltenvk');
  });

  it('replaces a stale link', async () => {
    const root = await tmp();
    await mkdir(path.join(root, 'frameworks'), { recursive: true });
    await writeFile(path.join(root, 'frameworks', 'libMVK.dylib'), 'moltenvk');
    await mkdir(path.join(root, 'renderers', 'vulkan'), { recursive: true });
    await symlink('/nowhere/libMoltenVK.dylib', path.join(root, 'renderers', 'vulkan', 'libMoltenVK.dylib'));
    await ensureMoltenVkLink(root);
    expect(await readFile(path.join(root, 'renderers', 'vulkan', 'libMoltenVK.dylib'), 'utf8')).toBe('moltenvk');
  });
});

describe('signHighballLoaders', () => {
  const machO = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 1, 2, 3, 4]);
  async function engine(content: Buffer | string = machO): Promise<string> {
    const root = await tmp();
    for (const loader of HIGHBALL_LOADERS) {
      await mkdir(path.dirname(path.join(root, loader)), { recursive: true });
      await writeFile(path.join(root, loader), content, { mode: 0o755 });
    }
    return root;
  }
  function fakeCodesign(state: { unsigned: boolean; failSign?: boolean }) {
    const calls: string[][] = [];
    const runner = async (_command: string, args: string[]) => {
      calls.push(args);
      if (args[0] === '--display') return state.unsigned ? { code: 1, output: `${args[1]}: code object is not signed at all` } : { code: 0, output: 'Executable=x' };
      if (state.failSign) return { code: 1, output: 'codesign failed' };
      await writeFile(args[args.length - 1], Buffer.concat([machO, Buffer.from('signed')]));
      return { code: 0, output: '' };
    };
    return { calls, runner };
  }

  it('signs each unsigned loader on a copy renamed over it, keeping its mode', async () => {
    const root = await engine();
    const { calls, runner } = fakeCodesign({ unsigned: true });
    const lines: string[] = [];
    expect(await signHighballLoaders(root, line => lines.push(line), runner)).toEqual([...HIGHBALL_LOADERS]);
    for (const loader of HIGHBALL_LOADERS) {
      expect((await readFile(path.join(root, loader))).toString('latin1').endsWith('signed')).toBe(true);
      expect((await stat(path.join(root, loader))).mode & 0o777).toBe(0o755);
    }
    const sign = calls.filter(args => args[0] === '--force');
    expect(sign).toHaveLength(2);
    expect(sign[0]).toEqual(['--force', '--sign', '-', '--identifier', HIGHBALL_LOADER_IDENTIFIER, expect.stringContaining('.signing-')]);
    expect(lines.at(-1)).toContain(HIGHBALL_LOADER_IDENTIFIER);
    expect((await readdir(path.join(root, 'engine', 'bin'))).filter(name => name.includes('.signing-'))).toEqual([]);
  });

  it('leaves signed loaders and files that are not Mach-O alone', async () => {
    const signedRoot = await engine();
    const signed = fakeCodesign({ unsigned: false });
    expect(await signHighballLoaders(signedRoot, undefined, signed.runner)).toEqual([]);
    expect(signed.calls.every(args => args[0] === '--display')).toBe(true);
    const scriptRoot = await engine('#!/bin/sh\n');
    const script = fakeCodesign({ unsigned: true });
    expect(await signHighballLoaders(scriptRoot, undefined, script.runner)).toEqual([]);
    expect(script.calls).toEqual([]);
    expect(await signHighballLoaders(await tmp(), undefined, script.runner)).toEqual([]);
  });

  it('keeps the original loader and logs when signing fails', async () => {
    const root = await engine();
    const lines: string[] = [];
    expect(await signHighballLoaders(root, line => lines.push(line), fakeCodesign({ unsigned: true, failSign: true }).runner)).toEqual([]);
    for (const loader of HIGHBALL_LOADERS) expect(await readFile(path.join(root, loader))).toEqual(machO);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('codesign failed');
    expect((await readdir(path.join(root, 'engine', 'bin')))).toEqual(['wine']);
  });

  it.runIf(process.platform === 'darwin')('signs a real unsigned Mach-O with codesign', async () => {
    const root = await engine();
    for (const loader of HIGHBALL_LOADERS) {
      const target = path.join(root, loader);
      execFileSync('/bin/cp', ['/usr/bin/true', target]);
      execFileSync('/usr/bin/codesign', ['--remove-signature', target]);
    }
    expect(await signHighballLoaders(root)).toEqual([...HIGHBALL_LOADERS]);
    for (const loader of HIGHBALL_LOADERS) {
      const shown = spawnSync('/usr/bin/codesign', ['--display', '--verbose=2', path.join(root, loader)], { encoding: 'utf8' });
      expect(shown.stderr).toContain(`Identifier=${HIGHBALL_LOADER_IDENTIFIER}`);
      expect(spawnSync('/usr/bin/codesign', ['--verify', '--strict', path.join(root, loader)]).status).toBe(0);
    }
    expect(await signHighballLoaders(root)).toEqual([]);
  });
});
