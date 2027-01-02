import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Graphics support for the Highball engine without CrossOver (prototype).
 *
 * Highball needs two things CrossOver normally provides:
 * - an `apple_gptk` folder: `external/` (D3DMetal.framework, libd3dshared.dylib) and
 *   `wine/x86_64-{windows,unix}/` holding D3DMetal's own Wine modules;
 * - a library folder with x86_64 GnuTLS for secure connections.
 *
 * Apple's Game Porting Toolkit ships both in its `lib` folder (Apple's `redist/lib`,
 * or `Game Porting Toolkit.app/Contents/Resources/wine/lib` in Gcenx's build). That
 * `lib/wine` also holds the toolkit's whole Wine build, whose builtins must not shadow
 * Highball's, so this module assembles a filtered `apple_gptk` view of symlinks with
 * only D3DMetal's modules (D3DMETAL_MODULES), each as its `x86_64-windows/<name>.dll`
 * plus `x86_64-unix/<name>.so`. Nothing from the toolkit is copied or redistributed;
 * the user installs it.
 */

export const GPTK_LIB_ENV = 'MACXUS_GPTK_LIB';

/**
 * D3DMetal's own Wine modules. An allow-list, not "every .dll that has a .so": the
 * toolkit's Wine builtins (ntdll, user32, ws2_32, winegstreamer…) also come in pairs, and
 * linking them would replace Highball's core Wine with the toolkit's.
 */
export const D3DMETAL_MODULES = ['atidxx64', 'd3d10', 'd3d11', 'd3d12', 'dxgi', 'nvapi64', 'nvngx', 'nvngx-on-metalfx'] as const;
export const GPTK_SUPPORT_MISSING = 'Highball needs D3DMetal: install regular CrossOver (CrossOver Preview is not enough) or Apple’s Game Porting Toolkit, or choose another engine in Settings → Wine engine.';

export interface GraphicsSupport {
  /** Folder shaped like CrossOver's lib64/apple_gptk. */
  appleGptkRoot: string;
  /** Folder searched for libgnutls.30.dylib and its dependencies. */
  lib64: string;
  /** Where the support came from, for the launch log. */
  source: string;
}

/**
 * Where to look for a toolkit lib folder, in order: the MACXUS_GPTK_LIB override (apps
 * opened from Finder do not inherit shell variables), a per-user extracted copy at
 * ~/Library/Application Support/MACxus-GPTK/current/lib, then Game Porting Toolkit.app.
 */
export function gptkLibCandidates(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string[] {
  const userCopy = path.join(home, 'Library', 'Application Support', 'MACxus-GPTK', 'current', 'lib');
  const apps = ['/Applications', path.join(home, 'Applications')].map(dir => path.join(dir, 'Game Porting Toolkit.app/Contents/Resources/wine/lib'));
  return [env[GPTK_LIB_ENV], userCopy, ...apps].filter((value): value is string => Boolean(value));
}

/** A toolkit lib folder: D3DMetal in external/ and D3DMetal's Wine modules in wine/. */
export function isGptkLib(lib: string): boolean {
  return existsSync(path.join(lib, 'external', 'D3DMetal.framework'))
    && existsSync(path.join(lib, 'external', 'libd3dshared.dylib'))
    && existsSync(path.join(lib, 'wine', 'x86_64-unix', 'd3d12.so'))
    && existsSync(path.join(lib, 'wine', 'x86_64-windows', 'd3d12.dll'));
}

/** Cheap check for the Settings screen; nothing is assembled. */
export function gptkInstalled(candidates: string[] = gptkLibCandidates()): boolean {
  return candidates.some(isGptkLib);
}

/**
 * Rebuilds <dataRoot>/gptk-support/apple_gptk from a toolkit lib folder. Only the
 * D3DMETAL_MODULES present on both sides (PE .dll and Unix .so) are linked.
 */
export async function assembleAppleGptk(lib: string, dataRoot: string): Promise<{ root: string; modules: string[] }> {
  const root = path.join(dataRoot, 'gptk-support', 'apple_gptk');
  await fs.rm(root, { recursive: true, force: true });
  const windows = path.join(root, 'wine', 'x86_64-windows');
  const unix = path.join(root, 'wine', 'x86_64-unix');
  await fs.mkdir(windows, { recursive: true });
  await fs.mkdir(unix, { recursive: true });
  await fs.symlink(path.join(lib, 'external'), path.join(root, 'external'));
  const modules: string[] = [];
  for (const name of D3DMETAL_MODULES) {
    const dll = path.join(lib, 'wine', 'x86_64-windows', `${name}.dll`);
    const so = path.join(lib, 'wine', 'x86_64-unix', `${name}.so`);
    if (!existsSync(dll) || !existsSync(so)) continue;
    await fs.symlink(dll, path.join(windows, `${name}.dll`));
    await fs.symlink(so, path.join(unix, `${name}.so`));
    modules.push(name);
  }
  return { root, modules };
}

/** Other folders with an x86_64 GnuTLS build: a MacNCheese install bundles one. */
export function fallbackGnutlsDirectories(home = os.homedir()): string[] {
  return ['/Applications', path.join(home, 'Applications')].map(dir => path.join(dir, 'MacNdCheese Launcher.app/Contents/Resources/wine-unified/lib'));
}

/** GnuTLS from the toolkit lib folder itself, else from the first fallback folder that has it. */
export function gnutlsDirectory(lib: string, fallbacks: string[] = fallbackGnutlsDirectories()): string | undefined {
  return [lib, ...fallbacks].find(dir => existsSync(path.join(dir, 'libgnutls.30.dylib')));
}

export async function findGptkSupport(
  dataRoot: string,
  log: (line: string) => void = () => undefined,
  candidates: string[] = gptkLibCandidates(),
  gnutlsFallbacks: string[] = fallbackGnutlsDirectories(),
): Promise<GraphicsSupport | undefined> {
  const lib = candidates.find(isGptkLib);
  if (!lib) return undefined;
  const { root, modules } = await assembleAppleGptk(lib, dataRoot);
  if (!modules.includes('d3d12')) return undefined;
  const lib64 = gnutlsDirectory(lib, gnutlsFallbacks);
  if (!lib64) log('GnuTLS not found next to the Game Porting Toolkit: secure connections may fail with Highball.');
  log(`D3DMetal from the Game Porting Toolkit (${lib}); modules: ${modules.join(', ')}.`);
  return { appleGptkRoot: root, lib64: lib64 ?? lib, source: lib };
}
