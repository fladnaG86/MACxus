import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, Notification, powerMonitor, powerSaveBlocker, screen, shell } from 'electron';
import { constants, createWriteStream, existsSync, promises as fs, readFileSync, watch, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { AppSnapshot, AuthStatus, DownloadTask, Game, GameActivity, GameLaunchOptions, GameOperation, GameUpdate, InstallRequest, MacEngineStatus, Settings } from '../shared/types.js';
import { appLanguage, translate, translateMessage, type MessageValues } from '../shared/i18n.js';
import type { MessageKey } from '../shared/messages.js';
import { downloadFailure, safeProductId } from '../shared/utils.js';
import { downloadLimitArgs, downloadLimitKiB } from '../shared/download-bandwidth.js';
import { DownloadBandwidthControls, isBandwidthOnlyPatch } from './download-bandwidth.js';
import { demoAccountLibrary, demoAccountProducts, demoDownloads, demoGames, demoLaunchOptions, demoLocales, demoSnapshot, type DemoArtwork } from '../shared/demo-data.js';
import { backendLock } from './backend-package.js';
import { BackendManager } from './backend.js';
import { attachImage, createApfsImage, enoughSpace, installRootStatus, listVolumes, spaceShortfall, volumeFor, type VolumeInfo } from './storage.js';
import { run, spawnTracked } from './process.js';
import { inspectGameDirectory, StateStore } from './store.js';
import { RuntimeManager } from './runtime.js';
import { prepareProtonRunner, syncPrefixRetinaMode, syncPrefixUserLocale, syncUnrealCultureGameIni, type ProtonRunner } from './proton.js';
import { highballEngineInstalled, highballRenderersMissing, HIGHBALL_ENGINE_TAG, installHighballEngine } from './highball-engine.js';
import { prepareMacRunner } from './mac-engine.js';
import { gptkInstalled } from './gptk-support.js';
import { macRuntimeAvailable, runtimeDllDirectory, serviceSocketPathFits, syncMacDualSenseCompatibility } from './mac-launch.js';
import { CatalogService } from './catalog.js';
import { cloudSaveRuntime, selectedWinePath, startXodusService, storeContentRuntime, unbridgedCloudSaveRuntime, type XodusServiceSession } from './xodus-service.js';
import { prepareMacLaunchOptions } from './mac-launch-options.js';
import { GameLogReducer, gameLoggingEnvironment, gameWindowEnvironment } from './game-log.js';
import { installedGameBytes } from './installed-size.js';
import { downloadVerifiedVcRedist, installedVcRuntimeVersion, VC_REDIST_VERSION, versionAtLeast, vcInstallAvailability } from './vc-runtime.js';
import { resolvePackageFile } from './windows-path.js';
import { assertGameRemovalAvailable, validateGameDeleteTarget } from './game-removal.js';
import { deleteGameDirectory } from './game-delete.js';
import { spawnGameProcess, waitForGameExit, type GameProcess } from './game-process.js';
import { gameLocaleEnvironment, manifestLocales, manifestTitleId, supportedGameLocale } from './game-locale.js';
import { antiCheatEnvironment, offlineAntiCheatLaunch } from './anti-cheat.js';
import { gameLaunchArguments, preparedGameWine } from './game-launch.js';
import { prepareGameWrapper, type GameWrapper } from './game-wrapper.js';
import { normalizeLaunchTools } from '../shared/launch-tools.js';
import { LauncherUpdater } from './launcher-update.js';
import { copyDiagnosticFile, diagnosticLogFile, readDiagnosticTail } from './diagnostic-log.js';
import { BackendDiagnostics, setBackendDiagnostics } from './backend-diagnostics.js';
import { createDiagnosticReport, reportSystemInfo, saveDiagnosticReport, validateReportContent } from './diagnostic-report.js';
import { queryGameUpdate } from './game-updates.js';
import { DownloadProgress, PROGRESS_PREFIX } from './download-progress.js';
import { DownloadCleanup } from './download-cleanup.js';
import { InstallQueue, assertActivityCompatible, assertInstallDestination, canonicalInstallPath, installLocks, installPathsOverlap } from './install-queue.js';
import { GameDisplayBlocker } from './game-display.js';
import { GameShortcuts, shortcutArguments, shortcutInstanceData, shortcutInstanceRequest, type ShortcutDestination } from './game-shortcuts.js';
import { ShortcutLaunch } from './shortcut-launch.js';
import { loadShortcutIcon } from './shortcut-icon.js';
import { AccountProfile } from './account-profile.js';
import { AccountRefresh, readAccount } from './account-refresh.js';
import { AccountLibrary } from './account-library.js';
import { GameActivities, installedTitleId } from './game-activity.js';
import { mergeGameActivity, recordLocalSession } from '../shared/game-activity-merge.js';
import { GameAchievementsReader } from './game-achievements.js';
import { GameContent, type ContentPackage } from './game-content.js';
import { startAuthTransport } from './auth-transport.js';
import { authViewFactory } from './auth-window.js';
import { browserAuthViewFactory } from './auth-browser.js';
import { fallbackAuthViewFactory } from './auth-fallback.js';
import { installSelection, readInstallPlan } from './install-plan.js';
import { findCrossOver, findCrossOverPreview, findCrossOverPreviewFex, type CrossOverInstall } from './crossover.js';
import { adoptLauncherFonts } from './launcher-fonts.js';
import { externalLauncherEnvironment } from './launcher-environment.js';
import { openDesktopTarget } from './desktop-open.js';
import { addSteamShortcut, steamAccounts, steamRunning } from './steam-shortcuts.js';
import { gameSteamPortrait, nexusSteamArtwork } from './steam-artwork.js';
import { addLiveSteamShortcut } from './steam-live.js';
import { DownloadCompletionNotifications } from './download-notifications.js';
import { KeyringSupport } from './keyring.js';
import { WalletUnlocker } from './keyring-unlock.js';
import { startSessionKeyring } from './keyring-session.js';
import { showBeforeAccountCheck } from './launcher-startup.js';

// Electron derives the name (and userData folder) from package.json; the macOS app is MACxus.
if (process.platform === 'darwin') app.setName('MACxus');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const downloadNotifications = new DownloadCompletionNotifications({
  isSupported: () => Notification.isSupported(),
  show: options => {
    const notification = new Notification({ ...options, title: uiMessage(options.title), body: uiMessage(options.body), icon: fileURLToPath(new URL('../../assets/icon.png', import.meta.url)), urgency: 'normal' });
    notification.on('failed', () => console.warn('The desktop could not display a download completion notification.'));
    notification.show();
  },
});
let mainWindow: BrowserWindow | null = null;
let store: StateStore;
function ui(key: MessageKey, values?: MessageValues): string {
  return translate(appLanguage(store?.settings.language), key, values);
}
function uiMessage(text: string): string {
  return translateMessage(appLanguage(store?.settings.language), text);
}
let backend: BackendManager;
let backendDiagnostics: BackendDiagnostics;
let runtime: RuntimeManager;
const operations = new Map<string, ChildProcessWithoutNullStreams>();
const gameProcesses = new Map<string, GameProcess>();
const cancelledDownloads = new Set<string>();
const downloadCancellations = new Map<string, Promise<void>>();
let downloadCleanup: DownloadCleanup;
const downloadControls = new Map<string, (paused: boolean) => Promise<void>>();
const downloadLimitControls = new DownloadBandwidthControls();
const installQueue = new InstallQueue(() => finishShortcutSession());
const gameDisplay = new GameDisplayBlocker(powerSaveBlocker);
const serviceSessions = new Map<string, XodusServiceSession>();
const preparationControllers = new Map<string, AbortController>();
let gameOperation: GameOperation | undefined;
let gameRemovalInProgress = false;
let shutdownStarted = false;
let authState: AppSnapshot['auth'] = {
  running: false,
  stored: null,
  note: 'Checking the Xodus system keychain for a stored Microsoft account…',
};
let authJob: Promise<void> | undefined;
let initialWalletAttempted = false;
const catalog = new CatalogService();
const gameActivities = new GameActivities();
const gameAchievements = new GameAchievementsReader();
const accountLibrary = new AccountLibrary((ids, market) => catalog.licensedProducts(ids, market));
const demoMode = process.env.XODUS_DEMO === '1';
const walletUnlocker = new WalletUnlocker();
const keyringSupport = new KeyringSupport(process.env, undefined, process.platform, undefined, {
  canCreate: () => Boolean(backend?.current.capabilities.commands.includes('keyring-create')),
  create: () => {
    if (shutdownStarted || !mainWindow || mainWindow.isDestroyed()) return Promise.resolve('cancelled');
    if (!backend?.current.capabilities.commands.includes('keyring-create')) return Promise.resolve('unavailable');
    const handle = mainWindow.getNativeWindowHandle();
    return walletUnlocker.create(requireBackend('commands'), handle.length >= 4 ? String(handle.readUInt32LE()) : '');
  },
  startProvider: (provider, environment, owned) => startSessionKeyring(provider, environment, owned,
    backend?.current.capabilities.commands.includes('keyring-session-stop') ? backend.current.binaryPath : undefined),
  canUnlock: () => Boolean(backend?.current.capabilities.commands.includes('keyring-unlock')),
  unlock: () => {
    if (shutdownStarted || !mainWindow || mainWindow.isDestroyed()) return Promise.resolve('cancelled');
    const handle = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getNativeWindowHandle() : undefined;
    return walletUnlocker.unlock(requireBackend('commands'), handle && handle.length >= 4 ? String(handle.readUInt32LE()) : '');
  },
});
const demoArtwork = new Map<string, DemoArtwork>();
let launcherUpdater: LauncherUpdater;
const gameUpdates: Record<string, GameUpdate> = {};
let checkingGameUpdates = false;
let gameUpdateController: AbortController | undefined;
let gameUpdateJob: Promise<void> | undefined;
let snapshotTimer: ReturnType<typeof setTimeout> | undefined;
let shortcuts: GameShortcuts;
let accountProfile: AccountProfile;
let preparingLaunch = false;
let preparingInstall = false;
let preparingContent = false;
let finalizingGame = false;
let shortcutOnly = false;
let launchReady = false;
let windowOpening: Promise<void> | undefined;
const pendingRequests: (string | undefined)[] = [];
const pendingShortcutErrors: unknown[] = [];
let startupRequest: ReturnType<typeof shortcutArguments> = {};
let startupError: Error | undefined;
try {
  startupRequest = shortcutArguments(process.argv.slice(1));
  if (startupRequest.profile) app.setPath('userData', startupRequest.profile);
} catch (error) { startupError = error as Error; }
if (process.platform === 'linux') {
  try {
    const fonts = adoptLauncherFonts();
    if (fonts) app.once('will-quit', () => fonts.dispose());
  } catch (error) { console.warn('Launcher fallback font unavailable:', (error as Error).message); }
}
// Electron's lock is scoped to userData, so independent profiles stay isolated.
const primaryInstance = demoMode || app.requestSingleInstanceLock(shortcutInstanceData(startupRequest, Boolean(startupError)));
if (!primaryInstance) app.quit();
else if (!demoMode) app.on('second-instance', (_event, _argv, _workingDirectory, additionalData) => {
  try { receiveLaunchRequest(shortcutInstanceRequest(additionalData, app.getPath('userData')).gameId); }
  catch (error) {
    if (launchReady) void shortcutError(error);
    else pendingShortcutErrors.push(error);
  }
});
const shortcutLaunch = new ShortcutLaunch(
  () => gameOperation?.kind === 'launch' && ['preparing', 'running', 'stopping'].includes(gameOperation.status) ? gameOperation.gameId : undefined,
  (id) => launchGame(id),
);

async function showLauncher(): Promise<void> {
  shortcutOnly = false;
  if (windowOpening) await windowOpening;
  else if (!mainWindow || mainWindow.isDestroyed()) {
    windowOpening ??= createWindow().finally(() => { windowOpening = undefined; });
    await windowOpening;
  }
  mainWindow?.show(); mainWindow?.focus();
}
async function shortcutError(error: unknown): Promise<void> {
  await showLauncher();
  await dialog.showMessageBox(mainWindow!, { type: 'error', title: ui("Unable to launch game"),
    message: error instanceof Error ? uiMessage(error.message) : ui('The game could not be launched.') });
}
function finishShortcutSession(): void {
  // Account service and game-process cleanup must finish before normal quit.
  if (shortcutOnly && !shortcutLaunch.preparing && !preparingLaunch && !finalizingGame && downloadCancellations.size === 0 && installQueue.size === 0 && operations.size === 0 && serviceSessions.size === 0) app.quit();
}
function receiveLaunchRequest(id?: string): void {
  if (!launchReady) { pendingRequests.push(id); return; }
  if (!id) { void showLauncher(); return; }
  void shortcutLaunch.request(id).catch(shortcutError).finally(finishShortcutSession);
}

function snapshot(): AppSnapshot {
  if (demoMode) {
    const data = demoSnapshot({ launcher: app.getVersion(), backend: backendLock.version,
      backendCommit: backendLock.commit, backendCompatibility: backendLock.compatibility }, demoArtwork);
    data.settings.language = store.settings.language;
    return data;
  }
  return {
    platform: process.platform,
    backend: backend.current,
    runtime: runtime.current,
    games: structuredClone(store.games),
    downloads: structuredClone(store.downloads.map(task => downloadCancellations.has(task.id)
      ? { ...task, cancelling: true, canPause: false, phase: 'Cancelling download and checking files…' } : task)),
    settings: structuredClone(store.settings),
    auth: structuredClone({ ...authState, gamertag: accountProfile?.value?.gamertag, avatarDataUrl: accountProfile?.value?.avatarDataUrl, subscription: accountProfile?.value?.subscription }),
    launcherUpdate: structuredClone(launcherUpdater.state),
    gameUpdates: structuredClone(gameUpdates),
    downloadProgressSupported: Boolean(backend.current.capabilities.streamingProgressJson),
    gameOperation: gameOperation ? structuredClone(gameOperation) : undefined,
    storageError,
    macEngine: process.platform === 'darwin' ? macEngineStatus() : undefined,
    disconnectedGames: process.platform === 'darwin' && volumeCacheReady
      ? store.games.filter(game => installRootStatus(game.path, volumeCache) === 'disconnected').map(game => game.id) : undefined,
  };
}

let highballInstall: { installing: boolean; downloadedBytes?: number; totalBytes?: number; phase?: string; error?: string } = { installing: false };
let detectedCrossOver: { standard?: CrossOverInstall; preview?: CrossOverInstall; fex?: CrossOverInstall } = {};
async function refreshMacEngineDetection(): Promise<MacEngineStatus> {
  if (process.platform !== 'darwin') throw Error('Wine engine detection is available on macOS only.');
  const [standard, preview, fex] = await Promise.all([findCrossOver(), findCrossOverPreview(), findCrossOverPreviewFex()]);
  detectedCrossOver = { standard, preview, fex };
  return macEngineStatus();
}
function macEngineStatus(): MacEngineStatus {
  return { ...highballInstall, gptkInstalled: gptkInstalled(), highballInstalled: Boolean(highballEngineInstalled(path.dirname(store.settings.runtimeRoot))), highballRenderersMissing: highballRenderersMissing(path.dirname(store.settings.runtimeRoot)), highballTag: HIGHBALL_ENGINE_TAG,
    crossoverInstalled: Boolean(detectedCrossOver.standard), crossoverVersion: detectedCrossOver.standard?.version,
    crossoverPreviewInstalled: Boolean(detectedCrossOver.preview), crossoverPreviewVersion: detectedCrossOver.preview?.version,
    crossoverPreviewFexSupported: Boolean(detectedCrossOver.fex), crossoverPreviewFexVersion: detectedCrossOver.fex?.version };
}
async function installHighball(): Promise<void> {
  if (process.platform !== 'darwin') throw Error('Il motore Highball è disponibile solo su macOS.');
  if (highballInstall.installing) throw Error('Installazione del motore Highball già in corso.');
  highballInstall = { installing: true, phase: 'Download del motore Highball…' };
  emitSnapshot();
  try {
    await installHighballEngine(path.dirname(store.settings.runtimeRoot), fetch, (downloadedBytes, totalBytes) => {
      highballInstall = { installing: true, downloadedBytes, totalBytes, phase: downloadedBytes >= totalBytes ? 'Verifica ed estrazione del motore Highball…' : 'Download del motore Highball…' };
      scheduleSnapshot();
    }, undefined, undefined, () => {
      if (gameOperation && ['preparing', 'running', 'stopping'].includes(gameOperation.status)) throw Error('Close the running game before updating the Highball engine.');
    });
    highballInstall = { installing: false, phase: 'Motore Highball installato e verificato.' };
  } catch (error) {
    highballInstall = { installing: false, error: error instanceof Error ? error.message : String(error) };
    throw error;
  } finally { emitSnapshot(); }
}

let volumeCache: VolumeInfo[] = [];
let volumeCacheReady = false;
async function refreshVolumes(): Promise<VolumeInfo[]> {
  const volumes = await listVolumes();
  const changed = !volumeCacheReady || JSON.stringify(volumes.map(v => v.mountPoint)) !== JSON.stringify(volumeCache.map(v => v.mountPoint));
  volumeCache = volumes;
  volumeCacheReady = true;
  if (changed) emitSnapshot();
  return volumes;
}
let volumeWatchTimer: ReturnType<typeof setTimeout> | undefined;
function watchVolumes(): void {
  try {
    const watcher = watch('/Volumes', () => {
      if (volumeWatchTimer) clearTimeout(volumeWatchTimer);
      volumeWatchTimer = setTimeout(() => { void refreshVolumes().catch(() => { /* Keep the last known list. */ }); }, 1_000);
    });
    watcher.unref();
  } catch { /* Volume changes are then picked up on the next refresh. */ }
}
/** Re-attaches the APFS images the user created, so games on external disks are ready at launch. */
let storageError: string | undefined;
async function remountApfsImages(): Promise<void> {
  storageError = undefined;
  await Promise.all((store.settings.apfsImages ?? []).map(async image => {
    try { await fs.access(image); } catch { return; } // Disk not connected; its games show "Disco non collegato".
    try { await attachImage(image); } catch (error) {
      storageError = error instanceof Error ? error.message : String(error);
      console.error('APFS image remount failed:', error);
    }
  }));
  if (storageError) emitSnapshot();
}
async function assertStorageForInstall(destination: string, downloadBytes?: number): Promise<void> {
  if (process.platform !== 'darwin') return;
  const volumes = await refreshVolumes();
  const status = installRootStatus(destination, volumes);
  if (status === 'disconnected') throw Error('Disco non collegato. Collega il disco scelto per i giochi o scegli un altro percorso.');
  if (status === 'unsupported') throw Error('Questo disco non supporta i collegamenti necessari ai giochi. Crea un\'immagine APFS su questo disco dalle Impostazioni.');
  if (downloadBytes === undefined) return;
  const volume = volumes.filter(entry => destination === entry.mountPoint || destination.startsWith(entry.mountPoint.replace(/\/$/, '') + '/'))
    .sort((a, b) => b.mountPoint.length - a.mountPoint.length)[0];
  if (volume && !enoughSpace(volume.freeBytes, downloadBytes)) throw Error('Spazio insufficiente sul disco scelto. Libera spazio o scegli un altro disco.');
}

async function saveReviewedReport(content: unknown): Promise<boolean> {
  validateReportContent(content);
  const options = {
    title: ui("Save diagnostic report"),
    defaultPath: path.join(app.getPath('downloads'), `nexus-diagnostics-${Date.now()}.txt`),
    filters: [{ name: 'Text report', extensions: ['txt'] }],
  };
  const result = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
  if (result.canceled || !result.filePath) return false;
  await saveDiagnosticReport(result.filePath, content);
  return true;
}

async function checkLauncherUpdate(): Promise<void> {
  await launcherUpdater.check();
}

async function checkGameUpdates(id?: string): Promise<void> {
  ensureIdle();
  if (authState.stored !== true) throw new Error('Sign in before checking game updates.');
  const binary = requireBackend('account');
  const games = id ? store.games.filter(game => game.id === id) : [...store.games];
  if (id && !games.length) throw new Error('Game not found.');
  let session: XodusServiceSession | undefined;
  // The service socket lands four levels below this directory; macOS $TMPDIR is long enough to
  // push it past the 104-byte sun_path limit (xodus-service panics with exit 101).
  const temporary = await fs.mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'nexus-updates-'));
  checkingGameUpdates = true;
  gameUpdateController = new AbortController();
  try {
    for (const game of games) gameUpdates[game.id] = { checking: true };
    emitSnapshot();
    session = await startXodusService(binary, temporary, () => {}, gameUpdateController.signal);
    for (const game of games) {
      if (gameUpdateController.signal.aborted) throw new Error('Update check cancelled.');
      try {
        const inspected = await inspectGameDirectory(game.path);
        if (!inspected.storeId || !inspected.installedVersion) throw new Error('This manifest has no Store ID or installed package version.');
        gameUpdates[game.id] = await queryGameUpdate(session.socketPath, inspected.storeId, inspected.installedVersion, gameUpdateController.signal);
      } catch (error) { gameUpdates[game.id] = { checking: false, checkedAt: new Date().toISOString(), error: (error as Error).message }; }
      emitSnapshot();
    }
  } catch (error) {
    for (const game of games) if (gameUpdates[game.id]?.checking) gameUpdates[game.id] = { checking: false, error: (error as Error).message };
    throw error;
  } finally {
    await session?.stop().catch(() => {}); await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
    checkingGameUpdates = false; gameUpdateController = undefined; emitSnapshot();
  }
}

function emitSnapshot(): void {
  if (snapshotTimer) clearTimeout(snapshotTimer);
  snapshotTimer = undefined;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('snapshot', snapshot());
}

function scheduleSnapshot(): void {
  if (!snapshotTimer) snapshotTimer = setTimeout(emitSnapshot, 250);
}

function emitLog(scope: string, line: string): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('operation-log', { scope, line });
}

function requireBackend(command: keyof typeof backend.current.capabilities): string {
  const status = backend.current;
  if (!status.available || !status.binaryPath) throw new Error('The Xodus backend is unavailable.');
  if (typeof status.capabilities[command] === 'boolean' && !status.capabilities[command]) {
    throw new Error(`The active Xodus backend does not support the ${String(command)} command.`);
  }
  return status.binaryPath;
}

function ensureIdle(mode?: 'install' | 'launch' | 'remove'): void {
  if (keyringSupport.busy) throw Error('Wait for the wallet operation to finish.');
  if (authState.running) throw Error('A sign-in operation is already in progress.');
  if (shutdownStarted) throw Error('The launcher is closing.');
  if (downloadCancellations.size) throw Error('A download is being cancelled. Wait for its cleanup to finish.');
  if (preparingInstall || preparingContent) throw new Error('An installation is being prepared.');
  if (preparingLaunch) throw new Error('A game launch is already being prepared.');
  if (finalizingGame) throw new Error('The previous game is still finishing cleanup.');
  if (launcherUpdater?.state.updating) throw new Error('The launcher is being updated.');
  if (checkingGameUpdates) throw new Error('A game update check is in progress.');
  if (gameRemovalInProgress) throw new Error('A game is being removed. Wait for it to finish.');
  assertActivityCompatible(operations.keys(), store.downloads, gameOperation, installQueue.size, mode);
  if (backend.current.updating) throw new Error('The backend is being updated.');
  if (runtime.current.updating) throw new Error('Xodus Runtime is being installed.');
}

async function syncManagedWinePath(): Promise<void> {
  const selected = selectedWinePath(store.settings.winePath, store.settings.runtimeRoot, runtime.current.winePath);
  if (selected && selected !== store.settings.winePath) await store.setSettings({ winePath: selected });
}

const accountRefresh = new AccountRefresh();
function accountRefreshKey(): string {
  const status = backend.current;
  return JSON.stringify([status.available, status.binaryPath, status.source, status.capabilities, currentMarket()]);
}
async function refreshAccount(emit = true, afterAuth = false): Promise<AuthStatus> {
  if (authState.running && !afterAuth) return structuredClone(authState);
  const status = backend.current;
  const key = accountRefreshKey();
  await accountRefresh.run(key, async signal => {
    let next: Pick<AuthStatus, 'stored' | 'username' | 'note'>;
    if (!status.available || !status.binaryPath) {
      next = { stored: null, username: undefined, note: 'Account status is unavailable because the Xodus backend is offline.' };
    } else if (!status.capabilities.account) {
      next = {
        stored: null,
        username: undefined,
        note: status.source === 'external'
          ? 'This external Xodus build cannot report the stored account. Install the Nexus backend from Settings.'
          : 'This managed backend predates read-only account status. Update it from Settings.',
      };
    } else {
      const result = await readAccount(status.binaryPath, signal).catch(() => ({ code: -1, output: '' }));
      if (result.code !== 0) {
        next = { stored: null, username: undefined, note: 'Xodus could not read its system-keychain account record.' };
      } else {
        try {
          const line = result.output.split('\n').map((entry) => entry.trim()).reverse().find((entry) => entry.startsWith('{'));
          const account = JSON.parse(line ?? '') as { stored?: unknown; username?: unknown };
          if (account.stored === true && typeof account.username === 'string' && account.username.trim()) {
            next = {
              stored: true,
              username: account.username.trim(),
              note: runtime?.current.name?.includes('-xgamesave-pr28-')
                ? 'Credentials are stored by Xodus. The experimental PR #28 runtime can try in-game Xbox sign-in and two-way cloud save sync; this account status alone does not verify either.'
                : 'Credentials are stored by Xodus in the system keychain. This does not mean in-game Xbox platform sign-in is implemented.',
            };
          } else if (account.stored === false) {
            next = { stored: false, username: undefined, note: 'No Microsoft account is stored by Xodus.' };
          } else {
            throw new Error('unexpected account response');
          }
        } catch {
          next = { stored: null, username: undefined, note: 'Xodus returned an unreadable account-status response.' };
        }
      }
    }
    return next;
  }, async next => {
    authState = { ...authState, ...next };
    accountLibrary.select(authState.stored === true ? authState.username : undefined,
      status.capabilities.library ? status.binaryPath : undefined, currentMarket());
    gameActivities.select(authState.stored === true ? authState.username : undefined,
      status.capabilities.gameActivity ? status.binaryPath : undefined);
    gameAchievements.select(authState.stored === true ? authState.username : undefined,
      status.capabilities.achievements ? status.binaryPath : undefined);
    await accountProfile?.select(authState.stored === true ? authState.username : undefined,
      status.capabilities.profile ? status.binaryPath : undefined, emit);
  }, () => key === accountRefreshKey() && (!authState.running || afterAuth));
  if (emit) emitSnapshot();
  return structuredClone(authState);
}

async function refreshInitialAccount(): Promise<void> {
  const initialAuthState = authState;
  const initialBackendKey = accountRefreshKey();
  const stillCurrent = () => !shutdownStarted && authState === initialAuthState && !authState.running && initialBackendKey === accountRefreshKey();
  let keyring = await keyringSupport.check();
  // Never overwrite a sign-in/refresh that the user started while metadata
  // was being checked, even if that newer operation has already completed.
  if (!stillCurrent()) return;
  if (keyring.gameMode && keyring.state !== 'unavailable' && !initialWalletAttempted && mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()
      && backend.current.available && backend.current.capabilities.commands.includes('keyring-unlock')) {
    // The launcher is already visible, so the native password prompt has a
    // parent. Attempt once: cancellation must not trigger repeated prompts.
    initialWalletAttempted = true;
    keyring = await keyringSupport.startForStartup();
    if (!stillCurrent()) return;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('keyring-state', keyring);
    if (keyring.state !== 'ready') {
      authState = { ...authState, stored: null, note: keyring.message };
      emitSnapshot();
      return;
    }
  }
  if (keyring.gameMode && ['locked', 'stopped', 'disabled', 'missing', 'needs-setup'].includes(keyring.state)) {
    authState = { ...authState, stored: null, note: keyring.message };
    emitSnapshot();
    return;
  }
  await refreshAccount();
}

async function prepareSystemWallet(): Promise<void> {
  const status = await keyringSupport.check();
  if (!status.gameMode || status.state === 'ready' || status.state === 'unavailable') return;
  // Direct Steam game shortcuts have no launcher window yet. Give the wallet
  // dialog a visible parent before any backend account read can block on it.
  const directShortcut = shortcutOnly;
  if (!mainWindow || mainWindow.isDestroyed()) {
    await showLauncher();
    shortcutOnly = directShortcut;
  }
  const result = await keyringSupport.start();
  if (result.state !== 'ready') throw Error(result.message);
  if (directShortcut) mainWindow?.hide();
}

async function runAuth(command: 'login' | 'logout'): Promise<void> {
  ensureIdle();
  const binary = requireBackend(command);
  const id = `auth-${randomUUID()}`;
  accountRefresh.invalidate();
  accountLibrary.reset();
  gameActivities.select();
  gameAchievements.select();
  authState = { ...authState, running: true, lastResult: undefined };
  emitSnapshot();
  try {
    if (command === 'login' && !backend.current.capabilities.externalAuth) {
      throw Error('Update the Nexus backend in Settings before signing in with this launcher.');
    }
    if (command === 'login') await prepareSystemWallet();
    // Browser (Chrome) sign-in is Linux-only, so macOS keeps the built-in window without that fallback.
    const view = fallbackAuthViewFactory(request => authViewFactory(mainWindow ?? undefined, undefined, process.platform === 'darwin' ? undefined : request), () => browserAuthViewFactory());
    if (shutdownStarted) throw Error('The launcher is closing.');
    await accountProfile.select(undefined);
    if (shutdownStarted) throw Error('The launcher is closing.');
    const tracked = command === 'login' ? startAuthTransport(binary, view)
      // Explicit sign-out removes the local device registration too. Ordinary
      // sign-in must keep it, including when renewing an existing account.
      : spawnTracked(binary, ['logout', '--device'], { onLine: (line) => emitLog('auth', line) });
    operations.set(id, tracked.child);
    const result = await tracked.result;
    accountRefresh.invalidate();
    if (result.code === 0) await refreshAccount(false, true);
    authState = {
      ...authState,
      running: false,
      lastAction: command,
      lastResult: result.code === 0 ? 'success' : 'failed',
    };
    if (result.code !== 0) throw new Error(`xodus-cli ${command} exited with code ${result.code}.`);
  } finally {
    operations.delete(id);
    authState.running = false;
    emitSnapshot();
  }
}

function requestAuth(command: 'login' | 'logout'): Promise<void> {
  if (authJob) return Promise.reject(Error('A sign-in operation is already in progress.'));
  const job = runAuth(command); authJob = job;
  const clear = () => { if (authJob === job) authJob = undefined; };
  void job.then(clear, clear); return job;
}

async function startInstall(request: InstallRequest, updateGame?: Game): Promise<string> {
  ensureIdle(updateGame ? undefined : 'install');
  preparingInstall = true;
  try { await prepareSystemWallet(); return await prepareInstall(request, updateGame); }
  finally { preparingInstall = false; }
}

// Time the Mac spent asleep, so a game left open overnight records play, not sleep.
let asleepTotal = 0;
let suspendedAt: number | undefined;
function asleepMs(): number { return asleepTotal + (suspendedAt === undefined ? 0 : Date.now() - suspendedAt); }
function trackSleep(): void {
  powerMonitor.on('suspend', () => { suspendedAt ??= Date.now(); });
  powerMonitor.on('resume', () => { if (suspendedAt !== undefined) { asleepTotal += Date.now() - suspendedAt; suspendedAt = undefined; } });
}

// One instance per data root, so its Store catalog cache survives between calls.
let contentManagerInstance: { root: string; manager: GameContent } | undefined;
function contentManager(): GameContent {
  const root = path.dirname(store.settings.runtimeRoot);
  if (contentManagerInstance?.root !== root) contentManagerInstance = { root, manager: new GameContent(root) };
  return contentManagerInstance.manager;
}
async function gameContent(id: string) {
  const game = store.games.find(entry => entry.id === id);
  if (!game) throw Error('Game not found.');
  if (authState.running || authState.stored !== true) throw Error('Sign in before checking game content.');
  const identity = `${authState.username}:${backend.current.binaryPath}:${currentMarket()}`;
  accountLibrary.select(authState.username, backend.current.capabilities.library ? backend.current.binaryPath : undefined, currentMarket());
  const result = await contentManager().plan(game, () => accountLibrary.access(true), currentMarket());
  const wine = selectedWinePath(store.settings.winePath, store.settings.runtimeRoot, runtime.current.winePath);
  result.plan.runtimeSupported = Boolean(wine && await storeContentRuntime(wine));
  if (authState.running || authState.stored !== true || identity !== `${authState.username}:${backend.current.binaryPath}:${currentMarket()}`) throw Error('Account changed. Check content again.');
  return result;
}
function installAddOnIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids = [...new Set(value.filter((id): id is string => typeof id === 'string' && /^[A-Z0-9]{12}$/.test(id)))].slice(0, 64);
  return ids.length ? ids : undefined;
}
/** Owned add-ons, with a PC package, of a game about to be installed. */
async function installAddOns(parents: unknown) {
  if (!Array.isArray(parents) || !parents.length || parents.length > 8 || parents.some(id => typeof id !== 'string' || !/^[A-Z0-9]{12}$/.test(id))) throw Error('Invalid Store Product ID.');
  if (!backend.current.capabilities.library || !authState.username) return [];
  accountLibrary.select(authState.username, backend.current.binaryPath, currentMarket());
  const { accessByProductId } = await accountLibrary.access();
  return contentManager().installAddOns(parents as string[], Object.keys(accessByProductId), currentMarket());
}
/** After a game install completes, queue the add-ons chosen in its install dialog. */
async function queueInstallAddOns(task: DownloadTask): Promise<void> {
  const game = store.games.find(entry => path.resolve(entry.path) === path.resolve(task.destination));
  if (!game || !task.addOns?.length) return;
  // The launcher may be busy right when the game finishes (another install
  // being prepared, a launch, a sign-in): retry for a while before giving up.
  for (let attempt = 1; ; attempt++) {
    try {
      const result = await installGameContents(game.id, task.addOns);
      for (const productId of result.queued) task.log.push(`Queued add-on ${productId}.`);
      for (const { productId, error } of result.failed) task.log.push(`Add-on ${productId} was not queued: ${error}`);
      break;
    } catch (error) {
      if (attempt >= 18 || shutdownStarted) {
        task.log.push(`Add-ons were not queued: ${(error as Error).message}`);
        task.error = 'Add-ons were not queued. Install them from Manage content.';
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 10_000));
    }
  }
  task.addOns = undefined;
  await store.updateDownload(task.id, task);
  emitSnapshot();
}
async function installGameContent(id: string, productId: string): Promise<string> {
  const result = await installGameContents(id, [productId]);
  if (result.failed.length) throw Error(result.failed[0].error);
  return result.queued[0];
}
/**
 * Queue several related content packages of one game. The account and catalog
 * are checked once; each package then joins the install queue behind whatever
 * is already downloading, exactly like a game install. One package that cannot
 * be queued does not stop the others.
 */
async function installGameContents(id: string, productIds: readonly string[]): Promise<{ queued: string[]; failed: { productId: string; error: string }[] }> {
  const ids = [...new Set(productIds)];
  if (!ids.length || ids.length > 64 || ids.some(productId => typeof productId !== 'string' || !/^[A-Z0-9]{12}$/.test(productId))) throw Error('Invalid Store Product ID.');
  ensureIdle('install');
  preparingContent = true;
  try {
    const manager = contentManager();
    const { plan, packages } = await gameContent(id);
    if (shutdownStarted) throw Error('The launcher is closing.');
    if (!plan.runtimeSupported) throw Error('Update the Nexus runtime in Settings to install and use related content.');
    const game = store.games.find(entry => entry.id === id);
    if (!game) throw Error('Game not found.');
    // Downloads use the existing genuine license-checked backend, not catalog URLs.
    // A running queue download is expected here; the queued job re-checks for an
    // external Xodus download when its turn comes.
    requireBackend('streaming');
    const queued: string[] = [];
    const failed: { productId: string; error: string }[] = [];
    for (const productId of ids) {
      try {
        const item = plan.items.find(item => item.productId === productId);
        const pkg = packages.find(pkg => pkg.productId === productId);
        if (!item?.access || !pkg || !['available', 'installed'].includes(item.status)) throw Error('No supported licensed content package was verified.');
        const destination = await manager.prepare(game, pkg);
        preparingInstall = true;
        queued.push(await prepareInstall({ productId, title: `${game.title}: ${item.title}`, destination }, undefined, { game, pkg, manager }));
      } catch (error) { failed.push({ productId, error: (error as Error).message }); }
      finally { preparingInstall = false; }
    }
    return { queued, failed };
  } finally { preparingContent = false; preparingInstall = false; }
}

async function prepareInstall(request: InstallRequest, updateGame?: Game, content?: { game: Game; pkg: ContentPackage; manager: GameContent }): Promise<string> {
  const binary = requireBackend('streaming');
  const productId = safeProductId(request.productId);
  const market = currentMarket();
  let selectedContentId: string | undefined;
  if (!content) {
    if (!backend.current.capabilities.packageSelection) throw Error('Update the Xodus backend in Settings before installing games.');
    if (request.selectionMarket !== undefined && request.selectionMarket !== market) throw Error('Store market changed. Choose the installation package again.');
    if (request.selectedContentId !== undefined) {
      if (request.selectionMarket !== market || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(request.selectedContentId)) throw Error('Invalid installation package selection.');
      // Streaming re-resolves membership before license/download. Do not make
      // a redundant third catalog round trip here after the dialog preflight.
      selectedContentId = request.selectedContentId;
    } else selectedContentId = installSelection(await readInstallPlan(binary, productId, market));
    if (binary !== backend.current.binaryPath || market !== currentMarket()) throw Error('Backend or Store market changed. Try installing again.');
  }
  const activeTasks = store.downloads.filter(task => ['running', 'queued', 'paused'].includes(task.status));
  if (activeTasks.length >= 100) throw Error('The install queue is full. Cancel an installation before adding another.');
  if (activeTasks.some(task => task.productId === productId)) throw Error('This game is already in the install queue.');
  const destination = await assertInstallDestination(request.destination.trim(), installLocks({
    active: activeTasks.map(task => task.destination),
    games: store.games.filter(game => game.id !== updateGame?.id && game.id !== content?.game.id).map(game => game.path),
    userData: app.getPath('userData'), runtimeRoot: store.settings.runtimeRoot, managedContent: Boolean(content),
  }));
  await assertStorageForInstall(destination, content?.pkg.downloadBytes);
  if (updateGame) {
    const actual = await fs.realpath(destination);
    if (actual !== await fs.realpath(updateGame.path)) throw new Error('Update destination differs from the installed game.');
    if (await backend.externalDownloadRunning()) throw new Error('Another Xodus download is running. Wait before updating this game.');
    const processes = await run('ps', ['-eo', 'args='], { maxOutput: 2_000_000 });
    if (processes.code !== 0) throw new Error('Could not verify that the game is closed. Update was not started.');
    const executable = updateGame.executable ? path.basename(updateGame.executable).toLowerCase() : '';
    if (processes.output.split('\n').some((line) => {
      const command = line.toLowerCase();
      return (/xodus-cli\s+run\s/.test(command) || /(?:wine|proton)/.test(command) &&
        (command.includes(actual.toLowerCase()) || executable.length > 0 && command.includes(executable)));
    })) throw new Error('A game process is active. Close the game before updating files in place.');
  }
  const id = randomUUID();
  const task: DownloadTask = {
    id,
    kind: content ? 'content' : updateGame ? 'update' : 'install',
    gameId: content?.game.id ?? updateGame?.id,
    title: request.title.trim() || productId,
    productId,
    selectedContentId,
    selectionMarket: selectedContentId ? market : undefined,
    addOns: content || updateGame ? undefined : installAddOnIds(request.addOns),
    destination,
    status: 'queued',
    progress: null,
    phase: 'Waiting in install queue',
    log: [],
    startedAt: new Date().toISOString(),
  };
  await store.addDownload(task);
  void enrichDownloadCovers([task], market).catch(() => { /* Artwork is optional. */ });
  const identity = `${authState.username}:${binary}:${market}`;
  const isCancelled = () => task.status === 'cancelled';
  installQueue.enqueue({ id, run: async () => {
    if (shutdownStarted) throw Error('The launcher is closing.');
    if (identity !== `${authState.username}:${backend.current.binaryPath}:${currentMarket()}`) throw Error('Account, backend or Store market changed. Retry the installation.');
    if (await backend.externalDownloadRunning()) throw Error('Another Xodus download is running outside this queue.');
    await assertInstallDestination(destination, store.games.filter(game => game.id !== updateGame?.id && game.id !== content?.game.id).map(game => game.path));
    if (gameOperation && ['preparing', 'running', 'stopping'].includes(gameOperation.status)) {
      const playing = store.games.find(game => game.id === gameOperation?.gameId);
      if (playing && (playing.id === content?.game.id || installPathsOverlap(destination, await canonicalInstallPath(playing.path)))) throw Error('Close this game before changing its installed files.');
    }
    if (shutdownStarted || isCancelled()) return;
    await downloadCleanup.prepare(task);
    if (shutdownStarted || isCancelled()) return;
    // Unregister an installed package only now that its files are about to be
    // replaced, not while it waits in the queue or if queueing fails.
    if (content) await content.manager.invalidate(content.game, content.pkg);
    await store.updateDownload(id, { status: 'running', phase: updateGame ? 'Checking installed files with Xodus…' : 'Starting Xodus streaming…' });
    if (shutdownStarted || isCancelled()) return;
    await runDownload(task, binary, market, updateGame, content);
  }, failed: async error => {
    if (isCancelled()) return;
    task.status = 'failed'; task.error = (error as Error).message; task.phase = 'Installation could not be started';
    task.finishedAt = new Date().toISOString();
    await store.updateDownload(id, task); emitSnapshot();
  } });
  emitSnapshot();
  return id;
}

async function runDownload(task: DownloadTask, binary: string, market: string, updateGame?: Game, content?: { game: Game; pkg: ContentPackage; manager: GameContent }): Promise<void> {
  const { id, productId, destination, selectedContentId } = task;
  const structured = Boolean(backend.current.capabilities.streamingProgressJson);
  const controllable = structured && Boolean(backend.current.capabilities.streamingControls);
  if (!structured) task.log.push('Update the Nexus backend in Settings for numeric progress and Pause/Resume. This download can continue without them.');
  emitSnapshot();
  const args = ['streaming', content?.pkg.contentId ?? productId, destination, '--parallel', String(store.settings.parallelDownloads)];
  args.push('--market', market);
  if (selectedContentId) args.push('--selected-content-id', selectedContentId);
  if (structured) args.push('--progress-json');
  if (controllable) args.push('--control-stdin');
  args.push(...downloadLimitArgs(store.settings.downloadLimitMiB, backend.current.capabilities));
  const progressTracker = new DownloadProgress();
  let lastLoggedPercent = -1;
  let spaceChecked = false;
  let spaceFailure: string | undefined;
  let spaceChild: { kill(signal: NodeJS.Signals): boolean } | undefined;
  /** Once the real size is known, stop early (keeping partial files) if the disk cannot hold the rest. */
  const checkSpace = async (): Promise<void> => {
    try {
      const volume = volumeFor(destination, await refreshVolumes());
      const missing = volume && task.totalBytes ? spaceShortfall(volume.freeBytes, task.totalBytes, task.downloadedBytes ?? 0) : undefined;
      if (missing === undefined || !volume) return;
      const needed = ((task.totalBytes! - (task.downloadedBytes ?? 0)) * 1.1) / 1e9;
      spaceFailure = `Spazio insufficiente sul disco scelto: servono circa ${needed.toFixed(1)} GB, ne restano ${(volume.freeBytes / 1e9).toFixed(1)} GB. Libera spazio o scegli un altro disco e riprova; i file già scaricati sono stati conservati.`;
      spaceChild?.kill('SIGINT');
    } catch { /* The check is advisory; the download continues if volumes cannot be read. */ }
  };
  let pending: { paused: boolean; resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | undefined;
  if (shutdownStarted) throw Error('The launcher is closing.');
  const tracked = spawnTracked(binary, args, {
    onLine: (line) => {
      const progress = structured ? progressTracker.update(line) : undefined;
      if (progress) {
          Object.assign(task, progress);
          if (process.platform === 'darwin' && !spaceChecked && task.totalBytes) { spaceChecked = true; void checkSpace(); }
          task.canPause = controllable && progress.canPause;
          if (pending) {
            task.controlPending = true;
            if ((task.status === 'paused') === pending.paused || !task.canPause) {
              clearTimeout(pending.timer); pending.resolve(); pending = undefined;
              task.controlPending = false;
            }
          }
          const percent = Math.floor(task.progress ?? 0);
          if (percent !== lastLoggedPercent) {
            task.log.push(task.progress === null ? task.phase : `${percent}% · ${task.phase}`);
            lastLoggedPercent = percent;
          }
      } else {
        if (line.startsWith(PROGRESS_PREFIX)) return; // Malformed/future records aren't user logs.
        if (!structured) task.phase = line.length > 160 ? `${line.slice(0, 157)}…` : line;
        task.log.push(line);
      }
      task.log = task.log.slice(-300);
      scheduleSnapshot();
    },
    maxOutput: 8_000_000,
  });
  // Broken stdin is an operation error, not an unhandled Electron error event.
  tracked.child.stdin.on('error', error => {
    if (pending) { clearTimeout(pending.timer); pending.reject(error); pending = undefined; }
    task.controlPending = false; scheduleSnapshot();
  });
  spaceChild = tracked.child;
  operations.set(id, tracked.child);
  if (backend.current.capabilities.streamingBandwidthLimit) downloadLimitControls.attach(id, tracked.child.stdin);
  if (controllable) downloadControls.set(id, paused => new Promise<void>((resolve, reject) => {
    if (pending || !task.canPause || !['running', 'paused'].includes(task.status)) { reject(new Error('This download cannot be paused or resumed right now.')); return; }
    if ((task.status === 'paused') === paused) { resolve(); return; }
    task.controlPending = true; emitSnapshot();
    const timer = setTimeout(() => {
      pending = undefined; task.controlPending = false; emitSnapshot();
      reject(new Error('The backend did not acknowledge the download control.'));
    }, 10_000);
    pending = { paused, resolve, reject, timer };
    tracked.child.stdin.write(JSON.stringify({ schema: 1, command: paused ? 'pause' : 'resume' }) + '\n');
  }));
  const finishControls = () => {
    downloadLimitControls.detach(id);
    downloadControls.delete(id);
    if (pending) { clearTimeout(pending.timer); pending.reject(new Error('The download has ended.')); pending = undefined; }
    task.canPause = false; task.controlPending = false;
  };
  await tracked.result.then(async (result) => {
    finishControls();
    const cancelled = cancelledDownloads.delete(id);
    const cancelledByUser = cancelled;
    task.exitCode = result.code;
    task.finishedAt = new Date().toISOString();
    task.status = cancelled || result.code === 130 ? 'cancelled' : result.code === 0 && (!structured || progressTracker.terminal === 'complete') ? 'complete' : 'failed';
    if (task.status === 'cancelled') task.error = undefined;
    if (shutdownStarted && controllable && !cancelled && task.status !== 'complete') task.status = 'paused';
    task.progress = task.status === 'complete' ? 100 : task.progress;
    task.phase = task.status === 'complete' ? updateGame ? 'Update complete' : 'Installation complete' : task.status === 'cancelled' ? 'Cancelled by user' : structured && result.code === 0 ? 'The backend did not confirm a completed installation.' : `Xodus exited with code ${result.code}`;
    if (spaceFailure && !cancelledByUser) { task.status = 'failed'; task.phase = 'Spazio insufficiente sul disco'; task.error = spaceFailure; }
    else if (task.status === 'failed') task.error = downloadFailure(task.log, result.code);
    if (task.status === 'paused') {
      task.phase = 'Paused — resume to restore saved download checkpoints';
      task.canPause = true; task.error = undefined; task.finishedAt = undefined;
    }
    if (task.status === 'complete' && content) {
      try { await content.manager.complete(content.game, content.pkg); }
      catch (error) { task.status = 'failed'; task.error = (error as Error).message; task.phase = 'Content metadata validation failed. Files were kept for repair.'; }
    }
    await store.updateDownload(id, task);
    if (task.status === 'complete' && !content) {
      try {
        const inspected = await inspectGameDirectory(destination);
        if (updateGame) {
          await store.patchGame(updateGame.id, { installState: inspected.installState, installMessage: inspected.installMessage, antiCheat: inspected.antiCheat, vcRedistEncrypted: inspected.vcRedistEncrypted, coverDataUrl: inspected.coverDataUrl, storeId: inspected.storeId ?? updateGame.storeId, installedVersion: inspected.installedVersion, packageName: inspected.packageName });
          delete gameUpdates[updateGame.id];
        }
        else await store.upsertGame(inspected);
      } catch { /* Some packages do not expose metadata yet. */ }
    }
    if (task.status === 'complete') await downloadCleanup.complete(task);
    operations.delete(id);
    emitSnapshot();
    downloadNotifications.complete(task);
    if (task.status === 'complete' && !content) void enrichLibraryCovers().then(() => emitSnapshot(), () => { /* Artwork is optional. */ });
    if (task.status === 'complete' && !content && !updateGame && task.addOns?.length) void queueInstallAddOns(task).catch(() => { /* Logged per add-on. */ });
  }).catch(async (error) => {
    finishControls();
    operations.delete(id);
    const cancelled = cancelledDownloads.delete(id);
    task.status = cancelled ? 'cancelled' : 'failed';
    task.error = cancelled ? undefined : (error as Error).message;
    task.phase = cancelled ? 'Cancelled by user' : 'The process could not be started';
    task.finishedAt = new Date().toISOString();
    await store.updateDownload(id, task);
    emitSnapshot();
  });
  finishShortcutSession();
}

function downloadCleanupProtection(task: DownloadTask) {
  return {
    locked: [...store.games.map(game => game.path),
      ...store.downloads.filter(other => other.id !== task.id && ['queued', 'running', 'paused', 'complete'].includes(other.status)).map(other => other.destination),
      ...['/boot', '/dev', '/etc', '/proc', '/run', '/sys', '/usr', '/var', app.getPath('userData'), store.settings.runtimeRoot, store.settings.externalXodusRoot].filter(Boolean)],
    roots: ['/', '/tmp', os.homedir(), store.settings.installRoot].filter(Boolean),
  };
}

function cancellableDownload(id: string): DownloadTask {
  if (typeof id !== 'string') throw Error('Invalid download ID.');
  const task = store.downloads.find(entry => entry.id === id);
  if (!task || !['queued', 'running', 'paused'].includes(task.status)) throw Error('The download is no longer running.');
  return task;
}

function cancelDownload(id: string, mode: 'keep' | 'delete-files' = 'keep'): Promise<void> {
  if (mode !== 'keep' && mode !== 'delete-files') return Promise.reject(Error('Invalid cancellation option.'));
  if (downloadCancellations.has(id)) return Promise.reject(Error('This download is already being cancelled.'));
  if (shutdownStarted || preparingInstall || preparingContent || gameRemovalInProgress) return Promise.reject(Error('Wait for the current operation to finish.'));
  const task = cancellableDownload(id), release = installQueue.hold();
  const job = Promise.resolve().then(async () => {
    let stopped = false;
    try {
      if (mode === 'delete-files') {
        const { locked, roots } = downloadCleanupProtection(task), options = await downloadCleanup.options(task, locked, roots);
        if (!options.deleteFilesAllowed) throw Error(options.reason);
      }
      cancellableDownload(id); // Completion may have happened while checking the filesystem.
      const child = operations.get(id);
      if (child) {
        cancelledDownloads.add(id);
        if (!child.kill('SIGINT')) { cancelledDownloads.delete(id); throw Error('The download could not be stopped. Files were not deleted.'); }
        stopped = true;
      } else {
        installQueue.cancel(id); stopped = true;
        await store.updateDownload(id, { status: 'cancelled', canPause: false, finishedAt: new Date().toISOString() });
      }
      // Includes process exit, metadata persistence and the queue's finally block.
      await installQueue.settled(id);
      if (operations.has(id) || installQueue.has(id)) throw Error('The download is still stopping. Files were not deleted.');
      if (task.status !== 'cancelled') throw Error('The installation state changed. Files were not deleted.');
      if (mode === 'delete-files') {
        if (await backend.externalDownloadRunning()) throw Error('Another Xodus download is running. Files were not deleted.');
        const { locked, roots } = downloadCleanupProtection(task);
        await downloadCleanup.remove(task, locked, roots);
      }
      await store.updateDownload(id, { error: undefined, phase: mode === 'delete-files'
        ? 'Cancelled; downloaded files were deleted.' : 'Cancelled; downloaded files and checkpoints were kept.' });
    } catch (error) {
      if (stopped) await store.updateDownload(id, { error: error instanceof Error ? error.message : 'Cancellation cleanup failed.' });
      throw error;
    } finally { downloadCancellations.delete(id); release(); emitSnapshot(); }
  });
  downloadCancellations.set(id, job); emitSnapshot();
  return job;
}

async function importGame(input?: string): Promise<Game | null> {
  if (downloadCancellations.size) throw Error('A download is being cancelled. Wait for its cleanup to finish.');
  let directory = input;
  if (!directory) {
    const result = await dialog.showOpenDialog(mainWindow!, { properties: ['openDirectory'], defaultPath: store.settings.installRoot });
    if (result.canceled) return null;
    directory = result.filePaths[0];
  }
  const game = await inspectGameDirectory(path.resolve(directory));
  if (game.storeId) {
    const artwork = (await catalog.artwork([game.storeId], currentMarket())).get(game.storeId.toUpperCase());
    if (artwork) Object.assign(game, artwork);
  }
  if (downloadCancellations.size) throw Error('A download is being cancelled. Wait for its cleanup to finish.');
  await store.upsertGame(game);
  emitSnapshot();
  return game;
}

// macOS never executes the runtime's Linux wine; it only needs its Windows DLLs.
async function selectedRuntimeUsable(wine: string): Promise<boolean> {
  if (process.platform === 'darwin') return macRuntimeAvailable(wine);
  return fs.access(wine, constants.X_OK).then(() => true, () => false);
}

async function gameLaunchOptions(id: string): Promise<GameLaunchOptions> {
  const game = store.games.find((entry) => entry.id === id);
  if (!game) throw new Error('Game not found.');
  const wine = selectedWinePath(store.settings.winePath, store.settings.runtimeRoot, runtime.current.winePath);
  if (!wine) return { cloudSaves: false, cloudReason: 'Select Xodus Runtime in Settings.', vcInstall: false, vcReason: 'Select Xodus Runtime in Settings.' };
  const wineAvailable = await selectedRuntimeUsable(wine);
  if (!wineAvailable) return { cloudSaves: false, cloudReason: 'The selected Wine binary is unavailable.', vcInstall: false, vcReason: 'The selected Wine binary is unavailable.' };
  const protonRoot = path.resolve(path.dirname(wine), '..', '..');
  const protonAvailable = await Promise.all([
    fs.access(path.join(protonRoot, 'proton'), constants.X_OK).then(() => true, () => false),
    fs.access(path.join(protonRoot, 'files', 'share', 'default_pfx'), constants.R_OK).then(() => true, () => false),
  ]).then((values) => values.every(Boolean));
  const previewRuntime = await cloudSaveRuntime(wine);
  const servicePath = backend.current.binaryPath ? path.join(path.dirname(backend.current.binaryPath), 'xodus-service') : '';
  const serviceAvailable = Boolean(servicePath) && await fs.access(servicePath, constants.X_OK).then(() => true, () => false);
  return {
    cloudSaves: previewRuntime && serviceAvailable,
    cloudReason: !previewRuntime ? 'The selected Wine runtime does not include the cloud-save preview.' : !serviceAvailable ? 'This Xodus backend has no xodus-service.' : undefined,
    ...vcInstallAvailability(process.platform, protonAvailable),
  };
}

async function gameLocales(game: Game): Promise<string[]> {
  const xml = await fs.readFile(path.join(game.path, 'MicrosoftGame.config'), 'utf8').catch(() => '');
  return manifestLocales(xml);
}

async function gameTitleId(game: Game): Promise<string | undefined> {
  const xml = await fs.readFile(path.join(game.path, 'MicrosoftGame.config'), 'utf8').catch(() => '');
  return manifestTitleId(xml);
}

async function launchGame(id: string): Promise<void> {
  ensureIdle('launch');
  preparingLaunch = true;
  try { await prepareGameLaunch(id); }
  finally { preparingLaunch = false; }
}

async function prepareGameLaunch(id: string): Promise<void> {
  const game = store.games.find((entry) => entry.id === id);
  if (game && process.platform === 'darwin' && installRootStatus(game.path, await refreshVolumes()) === 'disconnected') throw Error('Disco non collegato. Collega il disco su cui è installato il gioco.');
  if (!game) throw new Error('Game not found.');
  const target = await canonicalInstallPath(game.path);
  for (const task of store.downloads.filter(task => ['running', 'queued', 'paused'].includes(task.status))) {
    if (task.gameId === id || installPathsOverlap(target, await canonicalInstallPath(task.destination))) throw Error('Finish or cancel this game\'s installation before playing it.');
  }
  const inspected = await inspectGameDirectory(game.path);
  await store.patchGame(id, {
    installState: inspected.installState,
    installMessage: inspected.installMessage,
    executable: inspected.executable,
    antiCheat: inspected.antiCheat,
    vcRedistEncrypted: inspected.vcRedistEncrypted,
    coverDataUrl: inspected.coverDataUrl,
    storeId: inspected.storeId ?? game.storeId,
  });
  emitSnapshot();
  const binary = requireBackend('run');
  if (inspected.installState !== 'ready') throw new Error(inspected.installMessage ?? 'The installation is not ready for Xodus run.');
  const locale = supportedGameLocale(game.locale ?? '', await gameLocales(game));
  const titleId = await gameTitleId(game);
  const wine = selectedWinePath(store.settings.winePath, store.settings.runtimeRoot, runtime.current.winePath);
  if (!wine) throw new Error('Select a Wine/Xodus Proton binary in Settings.');
  if (!await selectedRuntimeUsable(wine)) {
    throw new Error(process.platform === 'darwin'
      ? `Il runtime Xodus selezionato non è disponibile: ${wine}. Reinstalla Xodus Runtime nelle Impostazioni.`
      : `The selected Wine runtime is unavailable: ${wine}. Select or reinstall Xodus Runtime in Settings.`);
  }
  const cloudRuntime = await cloudSaveRuntime(wine);
  if (await unbridgedCloudSaveRuntime(wine)) {
    throw new Error('The active runtime has cloud saves without the required service bridge. Update the active runtime in Settings.');
  }
  const executableOverride = game.launchTools?.executable?.trim();
  if (executableOverride && !await resolvePackageFile(game.path, executableOverride)) {
    throw new Error(`The custom executable was not found in the game folder: ${executableOverride}. Fix or clear it in the game settings.`);
  }
  const args = gameLaunchArguments({ ...inspected, launchTools: game.launchTools }, wine, store.settings.market, backend.current.linuxRunPatch);
  const operationId = `game-${id}`;
  const dataRoot = path.dirname(store.settings.runtimeRoot);
  const logDirectory = path.join(dataRoot, 'logs');
  const logPath = path.join(logDirectory, `${id}-latest.log`);
  await fs.mkdir(logDirectory, { recursive: true });
  const launchLog = createWriteStream(logPath, { flags: 'w', encoding: 'utf8' });
  launchLog.on('error', (error) => console.error(`Unable to write launch log ${logPath}:`, error));
  const writeLaunchLog = (line: string) => launchLog.write(`[${new Date().toISOString()}] ${line}\n`);
  gameOperation = {
    id: operationId,
    gameId: id,
    title: game.title,
    kind: 'launch',
    status: 'preparing',
    phase: process.platform === 'darwin' ? 'Preparazione del motore Wine e di Xodus…' : 'Preparing Proton and Xodus…',
    log: [],
    logPath,
    startedAt: new Date().toISOString(),
  };
  const appendGameLog = (line: string) => {
    writeLaunchLog(line);
    if (!gameOperation || gameOperation.id !== operationId) return;
    gameOperation.log.push(line);
    if (gameOperation.log.length > 250) gameOperation.log.splice(0, gameOperation.log.length - 250);
    gameOperation.phase = line.length > 180 ? `${line.slice(0, 177)}…` : line;
    scheduleSnapshot();
  };
  const verboseLogs = process.env.XODUS_NEXUS_VERBOSE_LOGS === '1' || store.settings.verboseLogs;
  const gameLog = new GameLogReducer(appendGameLog, verboseLogs);
  const addGameLog = (line: string) => gameLog.push(line);
  writeLaunchLog(`Game: ${game.title}`);
  writeLaunchLog(`Mode: package manifest; cloud saves: ${cloudRuntime ? 'enabled' : 'not available in active runtime'}; verbose logs: ${verboseLogs ? 'on' : 'off'}`);
  writeLaunchLog(`Backend: ${binary}`);
  writeLaunchLog(`Wine: ${wine}`);
  emitSnapshot();
  let serviceSession: XodusServiceSession | undefined;
  let launchWrapper: GameWrapper | undefined;
  let releaseDisplay = () => {};
  try {
    if (game.launchTools?.dualSenseCompatibility) writeLaunchLog('DualSense compatibility mode enabled for this game (054c:0ce6).');
    await prepareSystemWallet();
    const legacyPrefixRoot = path.join(dataRoot, 'prefixes', game.id);
    const compatibilityDataPath = path.join(dataRoot, 'compatdata', game.id);
    const steamRoot = path.join(app.getPath('home'), '.steam', 'root');
    const isMac = process.platform === 'darwin';
    let protonRunner: ProtonRunner | undefined;
    let macEngine = '';
    let macProfileEnv: Record<string, string> = {};
    if (isMac) {
      // macOS: the game runs in the shared CrossOver bottle, or in the Highball
      // prefix when that engine is chosen (globally or by the game's profile). The selected runtime
      // `wine` is the Linux build and is never executed here; it only locates
      // the runtime DLLs copied into the bottle.
      const mac = await prepareMacRunner({ setting: store.settings.macEngine, storeId: inspected.storeId ?? game.storeId, dataRoot, runtimeDllDir: runtimeDllDirectory(wine), log: writeLaunchLog });
      protonRunner = mac.runner;
      macEngine = mac.engine;
      macProfileEnv = mac.profileEnv;
      args[2] = protonRunner.command;
    } else {
      launchWrapper = await prepareGameWrapper(wine, game.launchTools, path.join(dataRoot, 'launch-wrappers'), process.env, game.path);
      protonRunner = await prepareProtonRunner(wine, compatibilityDataPath, steamRoot, launchWrapper.command);
      args[2] = preparedGameWine(protonRunner, launchWrapper.command);
    }
    const wineCommand = protonRunner?.command ?? wine;
    // A CrossOver bottle keeps drive_c directly in the bottle directory, while
    // a Proton compatdata directory keeps it under pfx/. Both prefix helpers
    // below take the prefix itself, so on macOS they get the bottle directory.
    const gamePrefix = isMac && protonRunner
      ? protonRunner.compatibilityDataPath
      : protonRunner ? path.join(compatibilityDataPath, 'pfx') : legacyPrefixRoot;
    if (!isMac && inspected.vcRedistEncrypted) {
      if (!protonRunner) throw new Error('This encrypted VC++ prerequisite requires a Proton prefix. Select Xodus Runtime in Settings.');
      const installed = await installedVcRuntimeVersion(path.join(compatibilityDataPath, 'pfx'));
      if (!installed || !versionAtLeast(installed, VC_REDIST_VERSION)) {
        throw new Error(`VC++ runtime ${installed ?? 'not found'} is too old for this encrypted installer. Right-click the game and choose Install / update VC++, then press Play.`);
      }
      addGameLog(`VC++ runtime ${installed} verified; launching the original package executable from a temporary decrypted launch view.`);
    }
    const environment = antiCheatEnvironment(gameLocaleEnvironment(gameWindowEnvironment(gameLoggingEnvironment(protonRunner
      ? { ...process.env }
      : { ...process.env, WINEPREFIX: legacyPrefixRoot, WINEARCH: 'win64' }, verboseLogs)), locale));
    if (executableOverride) addGameLog(`Custom executable: launching ${executableOverride} instead of the manifest entry ${inspected.executable ?? '(none)'}.`);
    if (game.launchTools?.offlineWithoutAntiCheat && offlineAntiCheatLaunch(args, environment, inspected.antiCheat?.executable)) {
      addGameLog(`Offline without anti-cheat: launching ${inspected.antiCheat?.executable} with the EOS Null Client. Online features are unavailable.`);
    }
    if (isMac && game.launchTools?.metalHud) {
      environment.MTL_HUD_ENABLED = '1';
      addGameLog('Metal performance HUD enabled for this game.');
    }
    if (isMac && protonRunner) {
      const macOptions = await prepareMacLaunchOptions(protonRunner.command, game.launchTools,
        path.join(dataRoot, 'launch-wrappers'), environment, macProfileEnv, macEngine);
      launchWrapper = macOptions;
      args[2] = macOptions.command;
      Object.assign(environment, macOptions.environment);
      if (game.launchTools?.dlss) addGameLog(macEngine === 'highball'
        ? 'DLSS launch tool applies to CrossOver; the current engine is Highball.'
        : 'CrossOver DLSS support enabled for this game. Select DLSS in the game graphics settings when available.');
    }
    if (isMac && protonRunner) await syncMacDualSenseCompatibility(wineCommand, gamePrefix, game.launchTools?.dualSenseCompatibility === true, environment, addGameLog);
    const contentRoots = await contentManager().roots(game).catch(error => {
      addGameLog(`Managed content discovery unavailable: ${(error as Error).message}`);
      return [] as string[];
    });
    if (contentRoots.length) environment.XODUS_CONTENT_ROOTS = [environment.XODUS_CONTENT_ROOTS, ...contentRoots.map(root => 'Z:' + root.replaceAll('/', '\\'))].filter(Boolean).join(';');
    // Add-ons the runtime should treat as related even when the game's config omits them.
    const relatedIds = await contentManager().relatedIds(game).catch(() => [] as string[]);
    if (relatedIds.length) environment.NEXUS_RELATED_PRODUCT_IDS = relatedIds.join(',');
    if (locale) {
      addGameLog(`Selected package language: ${locale}.`);
      await syncPrefixUserLocale(wineCommand, gamePrefix, locale, environment, addGameLog);
    }
    if (isMac) await syncPrefixRetinaMode(wineCommand, gamePrefix, game.launchTools?.retina === true, environment, addGameLog,
      store.games.some(entry => entry.launchTools?.retina === true));
    await syncUnrealCultureGameIni(gamePrefix, game.path, titleId, locale, addGameLog);
    if (cloudRuntime) {
      let serviceRoot = app.getPath('userData');
      // macOS caps AF_UNIX socket paths at 104 bytes; fall back to the temp dir
      // when <userData>/service-sessions/game-XXXXXX/xodus.sock would not fit.
      if (isMac && !serviceSocketPathFits(path.join(serviceRoot, 'service-sessions', 'game-XXXXXX', 'xodus.sock'))) serviceRoot = os.tmpdir();
      serviceSession = await startXodusService(binary, serviceRoot, addGameLog);
      serviceSessions.set(operationId, serviceSession);
      environment.XODUS_SOCKET = serviceSession.socketPath;
      environment.XODUS_BRIDGE_PORT = String(serviceSession.bridgePort);
      environment.XODUS_BRIDGE_KEY = serviceSession.bridgeKey;
      // 'newest' (xgameruntime-save-sync-newest.patch): a container changed on
      // both sides keeps the newer copy. 'auto' refused it and kept cloud saves
      // off after an interrupted exit upload; 'download' would replace a newer
      // local save with the older cloud copy.
      environment.XODUS_SAVE_SYNC = 'newest';
      addGameLog('Xbox cloud save preview is enabled. Saves may download from and upload to the account cloud.');
      // The Highball wrapper stages it in the launch view, as the runtime's wine-launcher does on Linux.
      const playFabProxy = path.join(path.dirname(wine), '..', 'share', 'xodus-nexus', 'compat', 'PlayFabGameSave.dll');
      if (isMac && existsSync(playFabProxy)) environment.NEXUS_PGS_PROXY = playFabProxy;
    }
    if (isMac && protonRunner) addGameLog(`${macEngine === 'highball' ? 'Prefisso Highball' : 'CrossOver bottle'}: ${protonRunner.compatibilityDataPath}`);
    else if (protonRunner) addGameLog(`Proton prefix: ${protonRunner.compatibilityDataPath}/pfx`);
    else await fs.mkdir(legacyPrefixRoot, { recursive: true });
    const tracked = await spawnGameProcess(binary, args, {
      cwd: game.path,
      env: environment,
      onLine: addGameLog,
      maxOutput: 8_000_000,
    }, { stopPrefix: protonRunner?.stopPrefix });
    operations.set(operationId, tracked.child);
    gameProcesses.set(operationId, tracked);
    releaseDisplay = gameDisplay.acquire();
    gameOperation.status = 'running';
    gameOperation.phase = 'Xodus is running; waiting for the game window…';
    const playStartedAt = Date.now();
    const asleepAtStart = asleepMs();
    const playedGameId = gameOperation.gameId;
    emitSnapshot();
    void tracked.result.then((result) => {
      addGameLog(`The Xodus process exited with code ${result.code}.`);
      if (!gameOperation || gameOperation.id !== operationId) return;
      gameOperation.finishedAt = new Date().toISOString();
      if (result.code === 0 || gameOperation.status === 'stopping') {
        gameOperation.status = 'complete';
        gameOperation.phase = result.code === 0 ? 'The game has exited.' : 'The game was stopped. Forced shutdown may leave unsynchronized saves.';
      } else {
        const detail = result.output.split('\n').map((line) => line.trim()).filter(Boolean).slice(-6).join(' | ');
        gameOperation.status = 'failed';
        gameOperation.error = `Xodus run exited with code ${result.code}${detail ? `: ${detail.slice(0, 900)}` : '.'}`;
        gameOperation.phase = gameOperation.error;
      }
    }).catch((error) => {
      addGameLog(`Process error: ${(error as Error).message}`);
      if (!gameOperation || gameOperation.id !== operationId) return;
      gameOperation.status = 'failed';
      gameOperation.error = (error as Error).message;
      gameOperation.phase = gameOperation.error;
      gameOperation.finishedAt = new Date().toISOString();
    }).finally(async () => {
      releaseDisplay();
      finalizingGame = true;
      try {
        // A run that failed is not play time, even if it took a while to fail.
        const runFailed = gameOperation?.id === operationId && gameOperation.status === 'failed';
        const played = runFailed ? undefined : store.games.find(entry => entry.id === playedGameId);
        const localPlay = played && recordLocalSession(played.localPlay, playStartedAt, Date.now(), asleepMs() - asleepAtStart);
        if (played && localPlay && localPlay !== played.localPlay) await store.patchGame(played.id, { localPlay }).catch(error => addGameLog(`Local play time was not saved: ${(error as Error).message}`));
        operations.delete(operationId);
        gameProcesses.delete(operationId);
        if (serviceSession) {
          await serviceSession.stop().catch((error) => addGameLog(`Account service cleanup failed: ${(error as Error).message}`));
          serviceSessions.delete(operationId);
        }
        await tracked.cleanup().catch((error) => console.error('Game service cleanup failed:', error));
        await launchWrapper?.cleanup().catch((error) => console.error('Game wrapper cleanup failed:', error));
        gameLog.flush();
        launchLog.end();
        emitSnapshot();
        if (gameOperation?.status === 'failed' && shortcutOnly) await shortcutError(new Error(gameOperation.error ?? 'The game exited with an error.'));
      } finally { finalizingGame = false; finishShortcutSession(); }
    });
  } catch (error) {
    releaseDisplay();
    await launchWrapper?.cleanup().catch(() => undefined);
    if (serviceSession) {
      await serviceSession.stop().catch(() => undefined);
      serviceSessions.delete(operationId);
    }
    writeLaunchLog(`Preparation error: ${(error as Error).message}`);
    gameLog.flush();
    launchLog.end();
    if (gameOperation?.id === operationId) gameOperation = undefined;
    emitSnapshot();
    throw error;
  }
}

async function installGameVcRuntime(id: string): Promise<void> {
  ensureIdle();
  const game = store.games.find((entry) => entry.id === id);
  if (!game) throw new Error('Game not found.');
  const inspected = await inspectGameDirectory(game.path);
  if (inspected.installState !== 'ready') throw new Error(inspected.installMessage ?? 'The game installation is not ready.');
  const wine = selectedWinePath(store.settings.winePath, store.settings.runtimeRoot, runtime.current.winePath);
  if (!wine) throw new Error('Select Xodus Runtime in Settings first.');
  if (process.platform === 'darwin') {
    if (!await macRuntimeAvailable(wine)) throw new Error(`Il runtime Xodus selezionato non è disponibile: ${wine}. Reinstalla Xodus Runtime nelle Impostazioni.`);
  } else await fs.access(wine, constants.X_OK);

  const operationId = `vc-${id}`;
  const dataRoot = path.dirname(store.settings.runtimeRoot);
  const logDirectory = path.join(dataRoot, 'logs');
  await fs.mkdir(logDirectory, { recursive: true });
  const logPath = path.join(logDirectory, `${id}-vc-runtime.log`);
  const log = createWriteStream(logPath, { flags: 'w', encoding: 'utf8' });
  log.on('error', (error) => console.error(`Unable to write VC++ log ${logPath}:`, error));
  gameOperation = {
    id: operationId,
    gameId: id,
    title: game.title,
    kind: 'prerequisite',
    status: 'preparing',
    phase: process.platform === 'darwin' ? 'Preparazione della bottle Wine…' : 'Preparing the Proton prefix…',
    log: [],
    logPath,
    startedAt: new Date().toISOString(),
  };
  const addLine = (line: string) => {
    log.write(`[${new Date().toISOString()}] ${line}\n`);
    if (gameOperation?.id !== operationId) return;
    gameOperation.log.push(line);
    if (gameOperation.log.length > 250) gameOperation.log.splice(0, gameOperation.log.length - 250);
    gameOperation.phase = line.length > 180 ? `${line.slice(0, 177)}…` : line;
    scheduleSnapshot();
  };
  emitSnapshot();
  const controller = new AbortController();
  preparationControllers.set(operationId, controller);
  try {
    const compatibilityDataPath = path.join(dataRoot, 'compatdata', game.id);
    let protonRunner: ProtonRunner | undefined;
    let prefix: string;
    if (process.platform === 'darwin') {
      // macOS: VC++ goes into the same prefix the game launches in (CrossOver
      // bottle or Highball prefix), whose drive_c sits directly in it (no pfx/).
      protonRunner = (await prepareMacRunner({ setting: store.settings.macEngine, storeId: inspected.storeId ?? game.storeId, dataRoot, runtimeDllDir: runtimeDllDirectory(wine), log: addLine })).runner;
      prefix = protonRunner.compatibilityDataPath;
    } else {
      protonRunner = await prepareProtonRunner(wine, compatibilityDataPath, path.join(app.getPath('home'), '.steam', 'root'));
      if (!protonRunner) throw new Error('VC++ installation requires Xodus Proton, not a standalone Wine binary.');
      prefix = path.join(compatibilityDataPath, 'pfx');
    }
    const previous = await installedVcRuntimeVersion(prefix);
    if (previous && versionAtLeast(previous, VC_REDIST_VERSION)) {
      addLine(`VC++ ${previous} is already installed. No changes needed.`);
    } else {
      addLine(`Current VC++ runtime: ${previous ?? 'not found'}. Downloading Microsoft VC++ ${VC_REDIST_VERSION}.`);
      let lastProgress = -1;
      const installer = await downloadVerifiedVcRedist(path.join(dataRoot, 'prerequisites'), (downloaded, total) => {
        const percent = total ? Math.floor(downloaded * 100 / total) : -1;
        if (percent === lastProgress || (percent >= 0 && percent < lastProgress + 5 && percent !== 100)) return;
        lastProgress = percent;
        if (gameOperation?.id === operationId) {
          gameOperation.phase = total ? `Downloading Microsoft VC++: ${percent}%` : `Downloading Microsoft VC++: ${(downloaded / 1024 / 1024).toFixed(1)} MiB`;
          scheduleSnapshot();
        }
      }, controller.signal);
      if (controller.signal.aborted) throw new Error('VC++ installation was cancelled.');
      preparationControllers.delete(operationId);
      addLine(process.platform === 'darwin' ? 'Installer Microsoft verificato (SHA-256). Installazione nella bottle Wine…' : 'Microsoft installer SHA-256 verified. Installing into this game’s Proton prefix…');
      const tracked = spawnTracked(protonRunner.command, [installer, '/install', '/quiet', '/norestart'], {
        env: gameLoggingEnvironment({ ...process.env }),
        onLine: addLine,
        maxOutput: 1_000_000,
      });
      operations.set(operationId, tracked.child);
      if (gameOperation?.id === operationId) gameOperation.status = 'running';
      emitSnapshot();
      const result = await tracked.result;
      operations.delete(operationId);
      const installed = await installedVcRuntimeVersion(prefix);
      if (!installed || !versionAtLeast(installed, VC_REDIST_VERSION)) {
        throw new Error(`Microsoft VC++ installer exited with code ${result.code}, but required version ${VC_REDIST_VERSION} was not registered (found ${installed ?? 'none'}).`);
      }
      addLine(process.platform === 'darwin' ? `Microsoft VC++ ${installed} installato nella bottle Wine.` : `Microsoft VC++ ${installed} installed in this game’s Proton prefix.`);
    }
    if (gameOperation?.id === operationId) {
      gameOperation.status = 'complete';
      gameOperation.phase = 'VC++ is ready. Press Play.';
      gameOperation.finishedAt = new Date().toISOString();
    }
  } catch (error) {
    if (gameOperation?.id === operationId) {
      gameOperation.status = 'failed';
      gameOperation.error = (error as Error).message;
      gameOperation.phase = gameOperation.error;
      gameOperation.finishedAt = new Date().toISOString();
    }
    throw error;
  } finally {
    preparationControllers.delete(operationId);
    operations.delete(operationId);
    log.end();
    emitSnapshot();
  }
}

function currentMarket(): string {
  const configured = store.settings.market;
  return configured.toLowerCase() === 'neutral' ? app.getLocaleCountryCode() || 'US' : configured;
}

// Fetch real covers and wide art even when an installation has a small logo.
async function enrichDownloadCovers(tasks: readonly DownloadTask[], market: string): Promise<void> {
  const missing = tasks.filter(task => !task.coverUrl && ['queued', 'running', 'paused'].includes(task.status));
  if (!missing.length) return;
  const posters = await catalog.posters([...new Set(missing.map(task => task.productId))], market);
  let changed = false;
  for (const task of missing) {
    const current = store.downloads.find(entry => entry.id === task.id && entry.productId === task.productId);
    const coverUrl = posters.get(task.productId);
    if (!current || current.coverUrl || !coverUrl) continue;
    await store.updateDownload(task.id, { coverUrl });
    changed = true;
  }
  if (changed) emitSnapshot();
}

async function enrichLibraryCovers(): Promise<void> {
  const missing = store.games.filter((game) => game.storeId && (!game.coverUrl || !game.heroUrl));
  if (missing.length === 0) return;
  const artwork = await catalog.artwork(missing.map((game) => game.storeId!), currentMarket());
  for (const game of missing) {
    const images = artwork.get(game.storeId!.toUpperCase());
    if (images) await store.patchGame(game.id, {
      coverUrl: images.coverUrl ?? game.coverUrl, heroUrl: images.heroUrl ?? game.heroUrl,
    });
  }
}

async function loadDemoCovers(): Promise<void> {
  const ids = [...new Set([
    ...demoGames.flatMap((game) => (game.storeId ? [game.storeId] : [])),
    ...demoDownloads.flatMap((task) => (task.productId ? [task.productId] : [])),
    ...demoAccountProducts.map(product => product.productId),
  ])];
  for (const [id, images] of await catalog.artwork(ids, snapshot().settings.market)) demoArtwork.set(id, images);
}

// XODUS_DEMO=1 serves sample state without touching the real backend,
// runtime, account or installed games. Store pages deliberately keep using
// the live Microsoft Store catalog so demo screenshots show real data.
function registerDemoIpc(catalogMarket: () => string): void {
  ipcMain.handle('get-snapshot', () => snapshot());
  ipcMain.handle('backend-refresh', () => snapshot().backend);
  ipcMain.handle('backend-check-update', () => snapshot().backend);
  ipcMain.handle('backend-update', () => {});
  ipcMain.handle('backend-rebuild', () => {});
  ipcMain.handle('runtime-refresh', () => snapshot().runtime);
  ipcMain.handle('runtime-check-update', () => snapshot().runtime);
  ipcMain.handle('runtime-check-nexus', () => snapshot().runtime);
  ipcMain.handle('runtime-install', () => {});
  ipcMain.handle('runtime-install-nexus', () => {});
  ipcMain.handle('runtime-rollback-preview', () => {});
  ipcMain.handle('account-refresh', () => snapshot().auth);
  ipcMain.handle('keyring-check', () => ({ state: 'ready', gameMode: false, canStart: false, message: 'Sample system wallet is running and unlocked. No real keyring is accessed.' }));
  ipcMain.handle('keyring-start', () => ({ state: 'ready', gameMode: false, canStart: false, message: 'Demo mode does not start real services.' }));
  ipcMain.handle('keyring-create', () => ({ state: 'ready', gameMode: false, canStart: false, message: 'Demo mode does not create real wallets.' }));
  ipcMain.handle('check-launcher-update', () => snapshot().launcherUpdate);
  ipcMain.handle('install-launcher-update', () => {});
  ipcMain.handle('restart-launcher', () => {});
  ipcMain.handle('rollback-launcher-update', () => {});
  ipcMain.handle('check-game-updates', () => {});
  ipcMain.handle('read-diagnostic-log', () => ({ name: 'demo.log', content: 'Demo diagnostic log. No account data.', truncated: false }));
  ipcMain.handle('copy-diagnostic-log', () => clipboard.writeText('Demo diagnostic log. No account data.'));
  ipcMain.handle('reveal-diagnostic-log', () => undefined);
  ipcMain.handle('read-backend-diagnostic-log', () => ({ name: 'backend.log', content: 'Sample backend diagnostics. No account data.', truncated: false }));
  ipcMain.handle('create-diagnostic-report', () => ({ name: 'nexus-diagnostics-demo.txt', content: 'Xodus Nexus diagnostic report\nDemo data only.\nLauncher: ' + app.getVersion() }));
  ipcMain.handle('save-diagnostic-report', (_event, content: unknown) => saveReviewedReport(content));
  ipcMain.handle('login', () => {});
  ipcMain.handle('logout', () => {});
  ipcMain.handle('catalog-search', (_event, query: string, cursor?: string) => catalog.search(query, catalogMarket(), cursor));
  ipcMain.handle('catalog-featured', () => catalog.featured(catalogMarket()));
  ipcMain.handle('account-library', (_event, kind: 'all' | 'owned' | 'gamepass') => demoAccountLibrary(kind, demoArtwork));
  ipcMain.handle('start-install', () => 'demo-download');
  ipcMain.handle('install-plan', () => { throw Error('Package selection is unavailable in demo mode.'); });
  ipcMain.handle('game-content', (_event, id: string) => ({ gameId: id, checkedAt: new Date().toISOString(), items: [] }));
  ipcMain.handle('install-game-content', () => { throw Error('Content installation is unavailable in demo mode.'); });
  ipcMain.handle('update-installed-game', (_event, id: string) => id);
  ipcMain.handle('cancel-download', () => {});
  ipcMain.handle('download-cancel-options', () => ({ deleteFilesAllowed: false, reason: 'File deletion is unavailable in demo mode.' }));
  ipcMain.handle('remove-download', () => {});
  ipcMain.handle('clear-finished-downloads', () => {});
  ipcMain.handle('import-game', () => null);
  ipcMain.handle('game-locales', () => demoLocales);
  ipcMain.handle('update-game', (_event, id: string, patch: Partial<Game>) => {
    const game = demoGames.find((entry) => entry.id === id) ?? demoGames[0];
    return { ...game, ...patch };
  });
  ipcMain.handle('remove-game', () => {});
  ipcMain.handle('game-launch-options', () => demoLaunchOptions);
  ipcMain.handle('game-details', async (_event, id: string) => {
    const game = demoGames.find(game => game.id === id);
    return game?.storeId ? catalog.gameDetails(game.storeId, catalogMarket()) : undefined;
  });
  ipcMain.handle('game-activity', () => ({ status: 'unavailable' }));
  ipcMain.handle('game-installed-size', () => undefined);
  ipcMain.handle('game-achievements', () => ({ status: 'unavailable' }));
  ipcMain.handle('launch-game', () => {});
  ipcMain.handle('create-game-shortcut', () => { throw new Error('Shortcuts are unavailable in demo mode.'); });
  ipcMain.handle('add-to-steam', () => { throw new Error('Steam integration is unavailable in demo mode.'); });
  ipcMain.handle('install-game-vc-runtime', () => {});
  ipcMain.handle('install-highball-engine', () => { throw new Error('Non disponibile in modalità demo.'); });
  ipcMain.handle('mac-engines-refresh', () => snapshot().macEngine);
  ipcMain.handle('cancel-game', () => {});
  ipcMain.handle('update-settings', async (_event, patch: Partial<Settings>) => {
    if (patch.language !== undefined) await store.setSettings({ language: patch.language });
    emitSnapshot();
    return { ...snapshot().settings, ...patch };
  });
  ipcMain.handle('list-volumes', () => []);
  ipcMain.handle('set-install-root', () => { throw new Error('Unavailable in demo mode.'); });
  ipcMain.handle('create-apfs-image', () => { throw new Error('Unavailable in demo mode.'); });
  ipcMain.handle('choose-directory', () => null);
  ipcMain.handle('choose-file', () => null);
  ipcMain.handle('open-path', () => {});
}

function registerIpc(): void {
  const catalogMarket = currentMarket;
  if (demoMode) {
    registerDemoIpc(catalogMarket);
    return;
  }
  ipcMain.handle('get-snapshot', () => snapshot());
  ipcMain.handle('backend-refresh', async () => { const value = await backend.refresh(); await refreshAccount(false); emitSnapshot(); return value; });
  ipcMain.handle('backend-check-update', async () => { const value = await backend.checkUpdate(); emitSnapshot(); return value; });
  ipcMain.handle('backend-update', async () => { await backend.update(emitSnapshot); await refreshAccount(); });
  ipcMain.handle('backend-rebuild', async () => { await backend.rebuild(emitSnapshot); await refreshAccount(); });
  ipcMain.handle('runtime-refresh', async () => { const value = await runtime.refresh(); await syncManagedWinePath(); await refreshAccount(false); emitSnapshot(); return value; });
  ipcMain.handle('runtime-check-update', async () => { const value = await runtime.check(); emitSnapshot(); return value; });
  ipcMain.handle('runtime-check-nexus', async () => { const value = await runtime.checkNexus(); emitSnapshot(); return value; });
  ipcMain.handle('runtime-install', async () => {
    ensureIdle();
    const winePath = await runtime.install(emitSnapshot);
    await store.setSettings({ winePath });
    await refreshAccount(false);
    emitSnapshot();
  });
  ipcMain.handle('runtime-install-nexus', async () => {
    ensureIdle();
    const winePath = await runtime.installNexus(emitSnapshot);
    await store.setSettings({ winePath });
    await refreshAccount(false);
    emitSnapshot();
  });
  ipcMain.handle('runtime-rollback-preview', async () => {
    ensureIdle();
    const winePath = await runtime.rollbackCloudSavePreview(emitSnapshot);
    await store.setSettings({ winePath });
    await refreshAccount(false);
    emitSnapshot();
  });
  ipcMain.handle('account-refresh', () => refreshAccount());
  ipcMain.handle('keyring-check', () => keyringSupport.check());
  ipcMain.handle('keyring-start', async () => {
    ensureIdle();
    const result = await keyringSupport.start();
    if (result.state === 'ready') void refreshAccount().catch(() => { /* Explicit refresh remains available. */ });
    return result;
  });
  ipcMain.handle('keyring-create', async () => {
    ensureIdle();
    if (authState.running) throw new Error('Wait for sign-in to finish.');
    const result = await keyringSupport.createCollection();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('keyring-state', result);
    return result;
  });
  ipcMain.handle('check-launcher-update', async () => { await checkLauncherUpdate(); emitSnapshot(); return snapshot().launcherUpdate; });
  ipcMain.handle('install-launcher-update', async () => { ensureIdle(); if (authState.running) throw new Error('Wait for sign-in to finish.'); await launcherUpdater.install(); });
  ipcMain.handle('rollback-launcher-update', async () => { ensureIdle(); await launcherUpdater.rollback(); });
  ipcMain.handle('restart-launcher', () => {
    ensureIdle();
    if (!launcherUpdater.state.restartRequired || !launcherUpdater.targetPath) throw new Error('No launcher restart is pending.');
    // AppImage sets these again for the new mount. Do not reuse the old mount.
    for (const key of ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD']) delete process.env[key];
    const externalEnvironment = externalLauncherEnvironment();
    for (const key of ['FONTCONFIG_FILE', 'GTK_IM_MODULE', 'XODUS_NEXUS_STEAM_IME']) {
      if (externalEnvironment[key] === undefined) delete process.env[key];
      else process.env[key] = externalEnvironment[key];
    }
    app.relaunch({ execPath: launcherUpdater.targetPath, args: [] }); app.quit();
  });
  ipcMain.handle('check-game-updates', (_event, id?: string) => {
    if (gameUpdateJob) return gameUpdateJob;
    gameUpdateJob = checkGameUpdates(id).finally(() => { gameUpdateJob = undefined; });
    return gameUpdateJob;
  });
  ipcMain.handle('read-diagnostic-log', (_event, id: string) => {
    if (!gameOperation?.logPath || gameOperation.id !== id) throw new Error('This diagnostic log is no longer available.');
    return readDiagnosticTail(gameOperation.logPath, path.join(path.dirname(store.settings.runtimeRoot), 'logs'));
  });
  ipcMain.handle('reveal-diagnostic-log', async (_event, id: string) => {
    if (!gameOperation?.logPath || gameOperation.id !== id) throw new Error('This diagnostic log is no longer available.');
    const file = await diagnosticLogFile(gameOperation.logPath, path.join(path.dirname(store.settings.runtimeRoot), 'logs'));
    shell.showItemInFolder(file);
  });
  ipcMain.handle('copy-diagnostic-log', async (_event, id: string) => {
    if (!gameOperation?.logPath || gameOperation.id !== id) throw new Error('This diagnostic log is no longer available.');
    await copyDiagnosticFile(gameOperation.logPath, path.join(path.dirname(store.settings.runtimeRoot), 'logs'), text => clipboard.writeText(text));
  });
  ipcMain.handle('login', () => requestAuth('login'));
  ipcMain.handle('logout', () => requestAuth('logout'));
  ipcMain.handle('catalog-search', (_event, query: string, cursor?: string) => {
    return catalog.search(query, catalogMarket(), cursor);
  });
  ipcMain.handle('account-library', (_event, kind: 'all' | 'owned' | 'gamepass', cursor?: string, refresh = false) => {
    if (authState.running || authState.stored !== true) throw Error('Finish signing in before loading account games.');
    accountLibrary.select(authState.username, backend.current.capabilities.library ? backend.current.binaryPath : undefined, currentMarket());
    return accountLibrary.get(kind, cursor, refresh);
  });
  ipcMain.handle('read-backend-diagnostic-log', () => backendDiagnostics.read());
  ipcMain.handle('create-diagnostic-report', async (_event, gameId?: string) => {
    if (gameId !== undefined && (typeof gameId !== 'string' || !store.games.some(game => game.id === gameId))) throw Error('Game not found for diagnostics.');
    return createDiagnosticReport({
      snapshot: snapshot(), launcherVersion: app.getVersion(), systemInfo: await reportSystemInfo(),
      backendLog: () => backendDiagnostics.read(), logsRoot: path.join(path.dirname(store.settings.runtimeRoot), 'logs'), gameId,
      privateValues: [app.getPath('home'), os.userInfo().username],
    });
  });
  ipcMain.handle('save-diagnostic-report', (_event, content: unknown) => saveReviewedReport(content));
  ipcMain.handle('catalog-featured', () => catalog.featured(catalogMarket()));
  ipcMain.handle('start-install', (_event, request: InstallRequest) => startInstall(request));
  ipcMain.handle('install-plan', async (_event, raw: string) => {
    const binary = requireBackend('streaming');
    if (!backend.current.capabilities.packageSelection) throw Error('Update the Xodus backend in Settings to choose installation packages.');
    const productId = safeProductId(raw), market = currentMarket();
    const plan = await catalog.installPlanSizes(await readInstallPlan(binary, productId, market));
    if (binary !== backend.current.binaryPath || market !== currentMarket()) throw Error('Backend or Store market changed. Try again.');
    return plan;
  });
  ipcMain.handle('game-content', async (_event, id: string) => (await gameContent(id)).plan);
  ipcMain.handle('install-game-content', (_event, id: string, productId: string) => installGameContent(id, productId));
  ipcMain.handle('install-game-contents', (_event, id: string, productIds: unknown) => installGameContents(id, Array.isArray(productIds) ? productIds : []));
  ipcMain.handle('install-add-ons', (_event, parents: unknown) => installAddOns(parents));
  ipcMain.handle('update-installed-game', async (_event, id: string) => {
    const game = store.games.find((entry) => entry.id === id);
    if (!game) throw new Error('Game not found.');
    if (!game.storeId || game.installState !== 'ready') throw new Error('This game has no verified Store ID or complete installation to update.');
    return startInstall({ productId: game.storeId, title: game.title, destination: game.path }, game);
  });
  ipcMain.handle('download-cancel-options', async (_event, id: string) => {
    const task = cancellableDownload(id), { locked, roots } = downloadCleanupProtection(task);
    return downloadCleanup.options(task, locked, roots);
  });
  ipcMain.handle('cancel-download', async (_event, id: string, mode?: 'keep' | 'delete-files') => cancelDownload(id, mode));
  ipcMain.handle('pause-download', (_event, id: string) => {
    if (downloadCancellations.has(id)) throw Error('This download is being cancelled.');
    const control = downloadControls.get(id);
    if (!control) throw new Error('Pause requires a backend with download controls. Update the Nexus backend in Settings.');
    return control(true);
  });
  ipcMain.handle('resume-download', (_event, id: string) => {
    if (downloadCancellations.has(id)) throw Error('This download is being cancelled.');
    const control = downloadControls.get(id);
    if (!control) {
      if (!backend.current.capabilities.streamingControls) throw new Error('Update the Nexus backend in Settings before resuming a saved download.');
      const task = store.downloads.find(entry => entry.id === id);
      if (!task || task.status !== 'paused' || operations.has(id)) throw new Error('This download cannot be resumed.');
      // Remove only the stale queue row, never files/checkpoints. The new backend
      // process validates package identity and resumes durable byte checkpoints.
      task.status = 'cancelled';
      return (async () => {
        try {
          const game = task.kind === 'update' && task.gameId ? store.games.find(game => game.id === task.gameId) : undefined;
          if (task.kind === 'update' && !game) throw new Error('The installed game for this update is no longer in the library.');
          if (task.kind === 'content') {
            if (!task.gameId) throw Error('Content download has no parent game.');
            await installGameContent(task.gameId, task.productId);
          } else await startInstall({ productId: task.productId, title: task.title, destination: task.destination, selectedContentId: task.selectedContentId, selectionMarket: task.selectionMarket }, game);
          await store.removeDownload(id);
        } catch (error) { task.status = 'paused'; throw error; }
        finally { emitSnapshot(); }
      })();
    }
    return control(false);
  });
  ipcMain.handle('remove-download', async (_event, id: string) => { if (downloadCancellations.size) throw Error('Wait for cancellation cleanup.'); await store.removeDownload(id); emitSnapshot(); });
  ipcMain.handle('clear-finished-downloads', async () => { if (downloadCancellations.size) throw Error('Wait for cancellation cleanup.'); await store.clearFinishedDownloads(); emitSnapshot(); });
  ipcMain.handle('import-game', (_event, input?: string) => importGame(input));
  ipcMain.handle('game-locales', async (_event, id: string) => {
    const game = store.games.find((entry) => entry.id === id);
    if (!game) throw new Error('Game not found.');
    return gameLocales(game);
  });
  ipcMain.handle('update-game', async (_event, id: string, patch: Partial<Game>) => {
    const allowed: Partial<Game> = {};
    for (const key of ['title', 'executable', 'launchArgs'] as const) if (typeof patch[key] === 'string') allowed[key] = patch[key];
    if ('launchTools' in patch) allowed.launchTools = normalizeLaunchTools(patch.launchTools);
    if (typeof patch.locale === 'string') {
      const game = store.games.find((entry) => entry.id === id);
      if (!game) throw new Error('Game not found.');
      allowed.locale = supportedGameLocale(patch.locale, await gameLocales(game)) ?? '';
    }
    const game = await store.patchGame(id, allowed);
    emitSnapshot();
    return game;
  });
  ipcMain.handle('remove-game', async (_event, id: string, mode: 'library' | 'delete-files') => {
    if (mode !== 'library' && mode !== 'delete-files') throw new Error('Invalid removal option.');
    ensureIdle('remove');
    const game = store.games.find((entry) => entry.id === id);
    if (!game) throw new Error('Game not found.');
    gameRemovalInProgress = true;
    try {
      const activeGame = gameOperation && ['preparing', 'running', 'stopping'].includes(gameOperation.status) ? gameOperation : undefined;
      const runningGame = activeGame ? store.games.find(entry => entry.id === activeGame.gameId) : undefined;
      if (activeGame && !runningGame) throw Error('Could not verify the active game. Close it before removing a game.');
      await assertGameRemovalAvailable(game, store.downloads, task => operations.has(task.id) || installQueue.has(task.id), runningGame);
      if (mode === 'delete-files') {
        const protectedPaths = ['/boot', '/dev', '/etc', '/proc', '/run', '/sys', '/usr', '/var', os.homedir(), app.getPath('userData'), store.settings.installRoot, store.settings.runtimeRoot, store.settings.externalXodusRoot, __dirname].filter(Boolean);
        const target = await validateGameDeleteTarget(game, store.games.filter((entry) => entry.id !== id), protectedPaths);
        await deleteGameDirectory(target);
      }
      await store.removeGame(id);
      await shortcuts.remove(id).catch((error) => console.error('Could not remove game shortcuts:', error));
      emitSnapshot();
    } finally {
      gameRemovalInProgress = false;
    }
  });
  ipcMain.handle('game-launch-options', (_event, id: string) => gameLaunchOptions(id));
  // Detail pages take an installed game ID or, for a library game that is not
  // installed yet, its Store product ID (12 uppercase characters, never a game ID).
  const storeProductId = (id: unknown): id is string => typeof id === 'string' && /^[A-Z0-9]{12}$/.test(id);
  const assertDetailTarget = (id: unknown) => {
    if (!store.games.some(game => game.id === id) && !storeProductId(id)) throw Error('Game not found.');
  };
  async function detailTitleId(id: string): Promise<string | undefined> {
    const game = store.games.find(game => game.id === id);
    if (game) return installedTitleId(game.path).catch(() => undefined);
    return (await catalog.gameDetails(id, currentMarket()).catch(() => undefined))?.titleId;
  }
  ipcMain.handle('game-details', async (_event, id: string) => {
    assertDetailTarget(id);
    const game = store.games.find(game => game.id === id);
    const storeId = game ? game.storeId : id;
    if (!storeId || !/^[A-Z0-9]{12}$/.test(storeId)) return undefined;
    const market = currentMarket();
    const details = await catalog.gameDetails(storeId, market);
    if (market !== currentMarket()) throw Error('Store market changed. Try again.');
    return details;
  });
  ipcMain.handle('game-activity', async (_event, id: string, refresh = false) => {
    if (typeof id !== 'string' || typeof refresh !== 'boolean') throw Error('Invalid activity request.');
    assertDetailTarget(id);
    return mergeGameActivity(await xboxGameActivity(id, refresh), store.games.find(game => game.id === id)?.localPlay);
  });
  async function xboxGameActivity(id: string, refresh: boolean): Promise<GameActivity> {
    if (authState.running || authState.stored !== true || !authState.username) return { status: 'signed-out' };
    if (!backend.current.capabilities.gameActivity || !backend.current.binaryPath) return { status: 'unsupported' };
    const account = authState.username, binary = backend.current.binaryPath;
    gameActivities.select(account, binary);
    const title = await detailTitleId(id);
    if (!title) return { status: 'unavailable' };
    if (authState.running || authState.stored !== true || account !== authState.username || binary !== backend.current.binaryPath) return { status: 'error' };
    const activity = await gameActivities.get(title, refresh);
    if (authState.running || authState.stored !== true || account !== authState.username || binary !== backend.current.binaryPath) return { status: 'error' };
    return activity;
  }
  ipcMain.handle('game-installed-size', async (_event, id: string) => {
    if (typeof id !== 'string') throw Error('Invalid game ID.');
    const game = store.games.find(entry => entry.id === id);
    if (!game) throw Error('Game not found.');
    const directory = game.path;
    const bytes = await installedGameBytes(directory);
    return store.games.find(entry => entry.id === id)?.path === directory ? bytes : undefined;
  });
  ipcMain.handle('game-achievements', async (_event, id: string, refresh = false) => {
    if (typeof id !== 'string' || typeof refresh !== 'boolean') throw Error('Invalid achievements request.');
    assertDetailTarget(id);
    if (authState.running || authState.stored !== true || !authState.username) return { status: 'signed-out' };
    if (!backend.current.capabilities.achievements || !backend.current.binaryPath) return { status: 'unsupported' };
    const account = authState.username, binary = backend.current.binaryPath;
    gameAchievements.select(account, binary);
    const title = await detailTitleId(id);
    if (!title) return { status: 'unavailable' };
    if (authState.running || authState.stored !== true || account !== authState.username || binary !== backend.current.binaryPath) return { status: 'error' };
    const value = await gameAchievements.get(title, refresh);
    if (authState.running || authState.stored !== true || account !== authState.username || binary !== backend.current.binaryPath) return { status: 'error' };
    return value;
  });
  ipcMain.handle('launch-game', (_event, id: string) => launchGame(id));
  ipcMain.handle('add-to-steam', async (_event, id?: string) => {
    if (process.platform !== 'linux') throw Error('Steam integration is currently supported on Linux only.');
    if (id !== undefined && typeof id !== 'string') throw Error('Invalid game ID.');
    const game = id === undefined ? undefined : store.games.find(entry => entry.id === id);
    if (id !== undefined && (!game || game.installState !== 'ready')) throw Error('Only installed, ready games can be added to Steam.');
    let accounts = await steamAccounts(os.homedir());
    if (!accounts.length) throw Error('No Steam profile found. Open Steam, sign in, then try again.');
    const nativeAccounts = accounts.filter(account => !account.includes('/.var/app/com.valvesoftware.Steam/'));
    if (!nativeAccounts.length) {
      throw Error('Adding shortcuts currently requires native Linux Steam. Flatpak Steam is not yet supported.');
    }
    accounts = nativeAccounts;
    const normalize = (bytes: Buffer) => {
      const image = nativeImage.createFromBuffer(bytes);
      if (image.isEmpty()) return;
      const size = image.getSize();
      if (size.width < 1 || size.height < 1 || size.width * size.height > 16_777_216) return;
      const scale = Math.min(1, 1200 / Math.max(size.width, size.height));
      const result = image.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) }).toPNG();
      return result.length <= 4 * 1024 * 1024 ? result : undefined;
    };
    const cover = game ? await loadShortcutIcon({ coverUrl: game.coverUrl }, normalize) ?? await loadShortcutIcon({ coverDataUrl: game.coverDataUrl }, normalize) : undefined;
    const { launch, file: desktop } = await shortcuts.steamDesktop(game, cover);
    const fallback = await fs.readFile(launch.icon);
    const wide = game?.heroUrl ? await loadShortcutIcon({ coverUrl: game.heroUrl }, normalize) : undefined;
    const artwork = game ? { cover: await gameSteamPortrait(cover ?? fallback).catch(() => cover ?? fallback), wide: wide ?? cover ?? fallback }
      : await nexusSteamArtwork(fallback).catch(() => ({ cover: fallback, wide: fallback }));
    if (await steamRunning()) return addLiveSteamShortcut(accounts, launch, desktop, artwork, undefined, undefined, async existing => {
      const choice = await dialog.showMessageBox(mainWindow!, { type: 'question', title: ui("Steam shortcut already exists"),
        message: ui("Reuse an existing shortcut, or ask Steam to add it for the currently signed-in account?"),
        detail: ui("Choose an existing profile to avoid creating a duplicate in that account."),
        cancelId: existing.length + 1, defaultId: existing.length + 1,
        buttons: [...existing.map(account => ui('Use Steam profile {value0}', { value0: path.basename(path.dirname(account)) })), ui("Add for signed-in account"), ui('Cancel')] });
      if (!Number.isInteger(choice.response) || choice.response < 0 || choice.response > existing.length) throw Error('Add to Steam cancelled.');
      return choice.response === existing.length ? undefined : existing[choice.response];
    });
    let selected = 0;
    if (accounts.length > 1) {
      const choice = await dialog.showMessageBox(mainWindow!, { type: 'question', title: ui("Choose Steam profile"),
        message: ui("Which Steam profile should receive this shortcut?"), cancelId: accounts.length, defaultId: accounts.length,
        buttons: [...accounts.map(account => ui('Steam profile {value0}', { value0: path.basename(path.dirname(account)) })), ui('Cancel')] });
      selected = choice.response;
      if (selected >= accounts.length) throw Error('Add to Steam cancelled.');
    }
    return addSteamShortcut(accounts[selected], launch, artwork);
  });
  ipcMain.handle('create-game-shortcut', async (_event, id: string, destination: ShortcutDestination) => {
    if (process.platform === 'darwin') throw new Error('Le scorciatoie desktop non sono disponibili su macOS.');
    const game = store.games.find(entry => entry.id === id);
    if (!game) throw new Error('Game not found.');
    if (destination !== 'desktop' && destination !== 'applications') throw new Error('Invalid shortcut destination.');
    const png = await loadShortcutIcon(game, bytes => {
      const image = nativeImage.createFromBuffer(bytes);
      if (image.isEmpty()) return;
      const { width, height } = image.getSize();
      if (width < 1 || height < 1 || width * height > 16_777_216) return;
      const scale = Math.min(1, 256 / Math.max(width, height));
      return image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' }).toPNG();
    });
    return shortcuts.create(game, destination, png);
  });
  ipcMain.handle('install-game-vc-runtime', (_event, id: string) => installGameVcRuntime(id));
  ipcMain.handle('cancel-game', async () => {
    if (!gameOperation || !['preparing', 'running', 'stopping'].includes(gameOperation.status)) throw new Error('No game launch is currently active.');
    const child = operations.get(gameOperation.id);
    const gameProcess = gameProcesses.get(gameOperation.id);
    const controller = preparationControllers.get(gameOperation.id);
    if (!child && !controller) throw new Error('Xodus is still preparing; try stopping again in a moment.');
    if (child && gameOperation.kind === 'prerequisite') throw new Error(process.platform === 'darwin' ? 'Installazione di VC++ in corso. Attendi la fine: interromperla potrebbe danneggiare la bottle CrossOver.' : 'VC++ installation is running. Wait for it to finish; interrupting it could damage the Proton prefix.');
    gameOperation.status = 'stopping';
    gameOperation.phase = child ? 'Stopping Xodus and Wine…' : 'Cancelling prerequisite download…';
    controller?.abort();
    if (child && gameProcess) {
      const operationId = gameOperation.id;
      try { await gameProcess.stop(); }
      catch (error) { gameOperation.status = 'running'; emitSnapshot(); throw error; }
      const forceTimer = setTimeout(() => {
        if (gameProcesses.get(operationId) === gameProcess) void gameProcess.forceStop().catch((error) => console.error('Could not force-stop game:', error));
      }, 8_000);
      forceTimer.unref();
    } else if (child) {
      child.kill('SIGINT');
    }
    emitSnapshot();
  });
  ipcMain.handle('update-settings', async (_event, patch: Partial<Settings>) => {
    if (patch.downloadLimitMiB !== undefined) {
      downloadLimitKiB(patch.downloadLimitMiB);
      downloadLimitArgs(patch.downloadLimitMiB, backend.current.capabilities);
    }
    if ((['market', 'winePath', 'externalXodusRoot', 'runtimeRoot'] as const).some(key => patch[key] !== undefined && patch[key] !== store.settings[key])) ensureIdle();
    const allowed: Partial<Settings> = {};
    if (patch.language !== undefined) {
      if (patch.language !== 'en' && patch.language !== 'it' && patch.language !== 'es') throw new Error('Unsupported interface language.');
      allowed.language = patch.language;
    }
    if (patch.downloadLimitMiB !== undefined) allowed.downloadLimitMiB = patch.downloadLimitMiB;
    if (typeof patch.installRoot === 'string') allowed.installRoot = path.resolve(patch.installRoot);
    if (typeof patch.market === 'string' && /^[A-Za-z-]{2,20}$/.test(patch.market)) allowed.market = patch.market;
    if (typeof patch.parallelDownloads === 'number') allowed.parallelDownloads = Math.max(1, Math.min(16, Math.round(patch.parallelDownloads)));
    if (typeof patch.winePath === 'string') allowed.winePath = patch.winePath;
    if (typeof patch.externalXodusRoot === 'string') allowed.externalXodusRoot = path.resolve(patch.externalXodusRoot);
    if (typeof patch.runtimeRoot === 'string') allowed.runtimeRoot = path.resolve(patch.runtimeRoot);
    if (typeof patch.verboseLogs === 'boolean') allowed.verboseLogs = patch.verboseLogs;
    if (typeof patch.firstRunCompleted === 'boolean') allowed.firstRunCompleted = patch.firstRunCompleted;
    if (process.platform === 'darwin' && (patch.macEngine === 'crossover' || patch.macEngine === 'crossover-preview' || patch.macEngine === 'crossover-preview-fex' || patch.macEngine === 'highball')) {
      if (patch.macEngine !== store.settings.macEngine) ensureIdle();
      allowed.macEngine = patch.macEngine;
    }
    const settings = await store.setSettings(allowed);
    if (patch.downloadLimitMiB !== undefined) {
      try { await downloadLimitControls.apply(settings.downloadLimitMiB ?? 0); }
      catch { emitSnapshot(); throw Error('The speed limit was saved, but could not be sent to the active download. Retry the installation to apply it.'); }
    }
    // Interface-only changes do not interrupt downloads, games, or authentication.
    if (Object.keys(patch).length > 0 && Object.keys(patch).every(key => key === 'language')) { emitSnapshot(); return settings; }
    // A bandwidth-only change must not restart authentication or refresh devices.
    if (isBandwidthOnlyPatch(patch)) { emitSnapshot(); return settings; }
    // Choosing the Wine engine only affects the next launch.
    if (Object.keys(patch).length > 0 && Object.keys(patch).every(key => key === 'macEngine')) { emitSnapshot(); return settings; }
    backend.setExternalRoot(settings.externalXodusRoot);
    runtime.setRoot(settings.runtimeRoot);
    await backend.refresh();
    await refreshAccount(false);
    await runtime.refresh();
    emitSnapshot();
    return settings;
  });
  ipcMain.handle('list-volumes', () => process.platform === 'darwin' ? refreshVolumes() : []);
  ipcMain.handle('install-highball-engine', () => installHighball());
  ipcMain.handle('mac-engines-refresh', async () => { const status = await refreshMacEngineDetection(); emitSnapshot(); return status; });
  ipcMain.handle('set-install-root', async (_event, root: string) => {
    if (process.platform !== 'darwin') throw Error('La scelta del disco è disponibile solo su macOS.');
    if (typeof root !== 'string' || !path.isAbsolute(root)) throw Error('Percorso non valido.');
    const resolved = path.resolve(root);
    const status = installRootStatus(resolved, await refreshVolumes());
    if (status === 'disconnected') throw Error('Disco non collegato.');
    if (status === 'unsupported') throw Error('Questo disco non supporta i collegamenti necessari ai giochi. Crea un\'immagine APFS su questo disco.');
    await fs.mkdir(resolved, { recursive: true });
    const settings = await store.setSettings({ installRoot: resolved, storageChosen: true });
    emitSnapshot();
    return settings;
  });
  ipcMain.handle('create-apfs-image', async (_event, volumeMount: string, sizeGb: number) => {
    if (process.platform !== 'darwin') throw Error('Le immagini APFS sono disponibili solo su macOS.');
    const volumes = await refreshVolumes();
    const volume = typeof volumeMount === 'string' ? volumes.find(entry => entry.mountPoint === volumeMount) : undefined;
    if (!volume) throw Error('Disco non trovato.');
    if (volume.supported) throw Error('Questo disco supporta già i giochi: non serve un\'immagine APFS.');
    const mountPoint = await createApfsImage(volumeMount, sizeGb, { record: async image => {
      const images = store.settings.apfsImages ?? [];
      if (!images.includes(image)) await store.setSettings({ apfsImages: [...images, image] });
    } });
    await refreshVolumes();
    return mountPoint;
  });
  ipcMain.handle('choose-directory', async (_event, defaultPath?: string) => {
    const result = await dialog.showOpenDialog(mainWindow!, { properties: ['openDirectory', 'createDirectory'], defaultPath });
    return result.canceled ? null : result.filePaths[0];
  });
  ipcMain.handle('choose-file', async (_event, defaultPath?: string) => {
    const result = await dialog.showOpenDialog(mainWindow!, { properties: ['openFile'], defaultPath });
    return result.canceled ? null : result.filePaths[0];
  });
  ipcMain.handle('open-path', async (_event, target: string) => {
    await fs.access(target);
    const error = await openDesktopTarget(target, () => shell.openPath(target));
    if (error) throw new Error(error);
  });
}

interface WindowState { x: number; y: number; width: number; height: number; maximized: boolean; }

function readWindowState(): WindowState | undefined {
  try {
    const state = JSON.parse(readFileSync(path.join(app.getPath('userData'), 'window-state.json'), 'utf8')) as Partial<WindowState>;
    if (typeof state.x !== 'number' || typeof state.y !== 'number' || typeof state.width !== 'number'
      || typeof state.height !== 'number' || typeof state.maximized !== 'boolean') return undefined;
    return state as WindowState;
  } catch { /* No state yet, or unreadable; fall back to the default placement. */ }
}

function saveWindowState(window: BrowserWindow): void {
  if (window.isMinimized()) return;
  const bounds = window.getNormalBounds();
  try {
    writeFileSync(path.join(app.getPath('userData'), 'window-state.json'), JSON.stringify({
      x: Math.round(bounds.x), y: Math.round(bounds.y),
      width: Math.round(bounds.width), height: Math.round(bounds.height),
      maximized: window.isMaximized(),
    }));
  } catch { /* Placement is cosmetic; never block shutdown. */ }
}

function restoredBoundsOnScreen(state: WindowState): boolean {
  // A monitor that the state was saved on may be unplugged; check that the
  // restored point is still part of the desktop before applying it.
  return screen.getAllDisplays().some((display) => {
    const area = display.workArea;
    return state.x >= area.x - 8 && state.y >= area.y - 8
      && state.x < area.x + area.width && state.y < area.y + area.height;
  });
}

async function createWindow(): Promise<void> {
  const smokeScreenshot = process.env.XODUS_NEXUS_SMOKE_SCREENSHOT;
  const smokeStoreQuery = process.env.XODUS_NEXUS_SMOKE_STORE_QUERY;
  const smokeStore = process.env.XODUS_NEXUS_SMOKE_STORE === '1' || Boolean(smokeStoreQuery);
  const demoCaptureDir = process.env.XODUS_DEMO_CAPTURE_DIR;
  if (demoCaptureDir && !demoMode) throw new Error('Demo capture requires XODUS_DEMO=1; real account data must not be captured.');
  const hiddenCapture = Boolean(smokeScreenshot || demoCaptureDir);
  // The compositor places unpositioned windows, which under Xwayland often
  // means the wrong monitor (see issue #5). Restore the last user placement
  // when it is still on a connected display, otherwise center on the primary.
  const windowState = hiddenCapture ? undefined : readWindowState();
  const bounds = windowState && restoredBoundsOnScreen(windowState)
    ? windowState
    : { x: undefined as number | undefined, y: undefined as number | undefined,
        width: 1440, height: 900, maximized: false };
  if (bounds.x === undefined) {
    const primary = screen.getPrimaryDisplay();
    bounds.width = Math.min(bounds.width, primary.workArea.width);
    bounds.height = Math.min(bounds.height, primary.workArea.height);
    bounds.x = primary.workArea.x + Math.floor((primary.workArea.width - bounds.width) / 2);
    bounds.y = primary.workArea.y + Math.floor((primary.workArea.height - bounds.height) / 2);
  }
  mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: '#080a0c',
    title: 'MACxus',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const } : {}),
    icon: fileURLToPath(new URL('../../assets/icon.png', import.meta.url)),
    autoHideMenuBar: true,
    show: !hiddenCapture,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      offscreen: hiddenCapture,
    },
  });
  mainWindow.webContents.on('did-fail-load', (_event, code, description) => console.error('Renderer load failed', code, description));
  mainWindow.webContents.on('render-process-gone', (_event, details) => console.error('Renderer process exited', details.reason));
  if (smokeScreenshot) mainWindow.webContents.on('console-message', (_event, level, message) => console.error(`Renderer console [${level}]`, message));
  if (!hiddenCapture) mainWindow.once('ready-to-show', () => mainWindow?.show());
  if (!hiddenCapture) {
    if (windowState?.maximized) mainWindow.maximize();
    mainWindow.on('close', () => { if (mainWindow) saveWindowState(mainWindow); });
  }
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void openDesktopTarget(url, () => shell.openExternal(url))
      .catch(() => console.warn('Could not open the external browser.'));
    return { action: 'deny' };
  });
  if (process.env.VITE_DEV_SERVER_URL) await mainWindow.loadURL(`${process.env.VITE_DEV_SERVER_URL}${smokeStore ? '#store' : ''}`);
  else await mainWindow.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'), smokeStore ? { hash: 'store' } : undefined);
  if (demoCaptureDir) {
    // Navigate explicitly so slow image requests cannot move a capture onto
    // the next tour page. Only sample state and public Store data are used.
    await fs.mkdir(demoCaptureDir, { recursive: true });
    await mainWindow.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const timer = setInterval(() => {
        if (document.querySelectorAll('.sidebar .nav-item').length >= 4 && document.querySelector('.sidebar .queue-summary')) { clearInterval(timer); resolve(); }
        else if (Date.now() > deadline) { clearInterval(timer); reject(new Error('Demo navigation did not load')); }
      }, 50);
    })`);
    const artworkUrls = [...new Set([...demoArtwork.values()].flatMap(images => [images.coverUrl, images.heroUrl]).filter(Boolean))];
    await mainWindow.webContents.executeJavaScript(`Promise.all(${JSON.stringify(artworkUrls)}.map(url => {
      const image = new Image(); image.src = url; return image.decode();
    }))`);
    const pages = ['home', 'library', 'store', 'downloads', 'settings'];
    const labels = ['Home', 'My Library', 'Store', 'Install Queue', 'Settings'];
    for (let index = 0; index < pages.length; index++) {
      await mainWindow.webContents.executeJavaScript(`(() => {
        const button = ${JSON.stringify(pages[index])} === 'downloads' ? document.querySelector('.sidebar .queue-summary')
          : [...document.querySelectorAll('.sidebar .nav-item')].find(button => button.querySelector('span')?.textContent === ${JSON.stringify(labels[index])});
        if (!button) throw new Error('Demo navigation is not ready');
        button.click();
      })()`);
      await new Promise((resolve) => setTimeout(resolve, 6000));
      await mainWindow.webContents.executeJavaScript(`(async () => {
        await document.fonts.ready;
        await Promise.race([
          Promise.all([...document.images].map(image => image.decode().catch(() => {}))),
          new Promise(resolve => setTimeout(resolve, 5000))
        ]);
        const broken = [...document.images].filter(image => !image.complete || image.naturalWidth === 0);
        if (broken.length) throw new Error('Demo artwork did not finish loading');
      })()`);
      const image = await mainWindow.webContents.capturePage();
      await fs.writeFile(path.join(demoCaptureDir, `demo-${pages[index]}.png`), image.toPNG());
    }
    app.quit();
    return;
  }
  if (smokeScreenshot) {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    if (smokeStoreQuery) {
      await mainWindow.webContents.executeJavaScript(`(() => {
        const input = document.querySelector('.topbar .search-box input');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, ${JSON.stringify(smokeStoreQuery)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        setTimeout(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })), 50);
      })()`);
      await new Promise((resolve) => setTimeout(resolve, 3000));
    } else if (smokeStore) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    const renderedText = await mainWindow.webContents.executeJavaScript('document.body.innerText.slice(0, 500)');
    console.error('Smoke renderer text:', renderedText.replace(/\n/g, ' | '));
    const image = await mainWindow.webContents.capturePage();
    await fs.writeFile(smokeScreenshot, image.toPNG());
    app.quit();
  }
}

app.whenReady().then(async () => {
  trackSleep();
  if (!primaryInstance) return;
  if (startupError) { dialog.showErrorBox('Invalid Nexus shortcut', startupError.message); app.quit(); return; }
  if (!demoMode) {
    backendDiagnostics = new BackendDiagnostics(app.getPath('userData'), () => ({
      launcher: app.getVersion(), backend: backend?.current.version, source: backend?.current.source,
    }));
    setBackendDiagnostics(backendDiagnostics);
  }
  shortcutOnly = Boolean(startupRequest.gameId) && !demoMode;
  store = new StateStore(app.getPath('userData'));
  await store.load();
  downloadCleanup = new DownloadCleanup(app.getPath('userData'));
  accountProfile = new AccountProfile(app.getPath('userData'), scheduleSnapshot, dataUrl => {
    try {
      const picture = nativeImage.createFromDataURL(dataUrl);
      if (picture.isEmpty()) return;
      const { width, height } = picture.getSize();
      if (width < 1 || height < 1 || width * height > 16_777_216) return;
      const scale = Math.min(1, 256 / Math.max(width, height));
      return picture.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' }).toDataURL();
    } catch { return undefined; }
  });
  launcherUpdater = new LauncherUpdater(app.getVersion(), app.isPackaged ? process.env.APPIMAGE : undefined, app.getPath('userData'), scheduleSnapshot);
  await launcherUpdater.initialize();
  const dataHome = process.env.XDG_DATA_HOME && path.isAbsolute(process.env.XDG_DATA_HOME)
    ? process.env.XDG_DATA_HOME : path.join(os.homedir(), '.local', 'share');
  const appImage = app.isPackaged ? process.env.APPIMAGE : undefined;
  const persistentBinary = app.isPackaged && !process.env.APPDIR && !process.execPath.includes('/.mount_')
    ? (path.basename(process.execPath) === 'xodus-nexus.bin' ? path.join(path.dirname(process.execPath), 'xodus-nexus') : process.execPath) : undefined;
  shortcuts = new GameShortcuts({ userData: app.getPath('userData'), desktop: app.getPath('desktop'),
    applications: path.join(dataHome, 'applications'), launcher: appImage ?? persistentBinary,
    icon: fileURLToPath(new URL('../../assets/icon.png', import.meta.url)) });
  if (!demoMode) await shortcuts.initialize().catch((error) => console.error('Game shortcut integration unavailable:', error));
  if (demoMode) {
    // Demo mode: no backend build, no runtime, no account access. Library
    // covers are fetched from the live Store; Store pages are live too.
    // Start the cover fetch before createWindow because a demo capture
    // keeps createWindow busy until the tour finishes.
    registerIpc();
    if (process.env.XODUS_DEMO_CAPTURE_DIR) {
      await loadDemoCovers();
      if (!snapshot().games[0]?.heroUrl) throw new Error('Wide demo artwork is unavailable; capture cancelled.');
    }
    else void loadDemoCovers().then(() => emitSnapshot(), () => { /* Covers are optional. */ });
    await createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) void createWindow(); });
    return;
  }
  for (const game of [...store.games]) {
    try {
      const inspected = await inspectGameDirectory(game.path);
      await store.patchGame(game.id, {
        installState: inspected.installState,
        installMessage: inspected.installMessage,
        executable: inspected.executable,
        antiCheat: inspected.antiCheat,
        vcRedistEncrypted: inspected.vcRedistEncrypted,
        coverDataUrl: inspected.coverDataUrl,
        storeId: inspected.storeId ?? game.storeId,
        installedVersion: inspected.installedVersion,
        packageName: inspected.packageName,
      });
    } catch { /* Keep an unavailable imported entry visible. */ }
  }
  runtime = new RuntimeManager(store.settings.runtimeRoot, emitLog, () => downloadCancellations.size > 0 || operations.size > 0 || installQueue.size > 0 || preparingInstall || backend?.current.updating === true);
  backend = new BackendManager(app.getPath('userData'), store.settings.externalXodusRoot, emitLog, () => keyringSupport.busy || downloadCancellations.size > 0 || operations.size > 0 || installQueue.size > 0 || preparingInstall || runtime?.current.updating === true, fetch, process.platform, process.platform === 'darwin' && app.isPackaged ? { root: path.join(process.resourcesPath, 'backend'), arch: process.arch } : undefined);
  await backend.refresh();
  if (process.platform === 'darwin') await refreshMacEngineDetection();
  if (process.platform === 'darwin') void backend.ensureSigned(() => emitSnapshot());
  await runtime.refresh();
  void backend.checkUpdate().then(async () => {
    // First run: install the prebuilt backend automatically so the setup
    // wizard's sign-in step works without a detour into Settings. Users who
    // configured a validated external backend are left alone; the managed
    // release never touches an external checkout.
    // Packaged macOS apps select their verified bundled backend during refresh.
    if (process.platform !== 'darwin' && !store.settings.firstRunCompleted && !backend.current.available &&
        backend.current.releaseAvailable && backend.current.updateAvailable) {
      try {
        await backend.update(emitSnapshot);
        if (mainWindow?.isVisible()) void refreshInitialAccount().catch(() => { /* The setup UI remains usable. */ });
      } catch { /* The block reason stays visible in the wizard and Settings. */ }
    }
    emitSnapshot();
  }, () => { /* Keep the installed backend available if GitHub is unreachable. */ });
  void runtime.checkNexus().then(() => emitSnapshot(), () => { /* Nexus runtime is optional. */ });
  await syncManagedWinePath();
  void enrichLibraryCovers().then(() => emitSnapshot(), () => { /* Covers are optional. */ });
  void enrichDownloadCovers(store.downloads, currentMarket()).catch(() => { /* Covers are optional. */ });
  if (process.platform !== 'darwin') void checkLauncherUpdate().then(() => emitSnapshot());
  if (process.platform === 'darwin') {
    await refreshVolumes().catch(() => { /* Volume status is optional. */ });
    watchVolumes();
    // Remount in the background (30 s limit per image) so a slow disk never delays startup.
    void remountApfsImages().then(() => refreshVolumes()).catch(() => { /* Games on that disk show "Disco non collegato". */ });
  }
  registerIpc();
  launchReady = true;
  if (startupRequest.gameId) {
    await prepareSystemWallet();
    await refreshAccount(false);
    receiveLaunchRequest(startupRequest.gameId);
  } else await showBeforeAccountCheck(showLauncher, refreshInitialAccount, () => {
    if (shutdownStarted || authState.running || authState.lastResult === 'success') return;
    authState = { ...authState, note: 'Account status is unavailable. Check the system keyring in Settings, then refresh.' };
    emitSnapshot();
  });
  for (const id of pendingRequests.splice(0)) receiveLaunchRequest(id);
  for (const error of pendingShortcutErrors.splice(0)) void shortcutError(error);
  app.on('activate', () => { void showLauncher(); });
}).catch((error) => {
  console.error(error);
  if (startupRequest.gameId && primaryInstance) dialog.showErrorBox('Unable to start Nexus', error instanceof Error ? error.message : String(error));
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !shortcutOnly) app.quit();
});

app.on('will-quit', () => gameDisplay.stop());

app.on('before-quit', (event) => {
  walletUnlocker.cancel();
  installQueue.stop();
  installQueue.stop();
  accountLibrary.reset();
  accountProfile?.cancel();
  accountRefresh.invalidate();
  if (shutdownStarted || (!walletUnlocker.busy && !backendDiagnostics?.pendingWrites && !authJob && !preparingInstall && downloadCancellations.size === 0 && installQueue.size === 0 && operations.size === 0 && serviceSessions.size === 0 && !checkingGameUpdates && !launcherUpdater?.state.updating)) return;
  event.preventDefault();
  shutdownStarted = true;
  void (async () => {
    await walletUnlocker.stop();
    gameUpdateController?.abort();
    await gameUpdateJob?.catch(() => {});
    launcherUpdater?.cancel();
    // Let the atomic replacement transaction finish or safely fail before exit.
    while (launcherUpdater?.state.updating) await new Promise(resolve => setTimeout(resolve, 100));
    // Persist queue ownership before terminating downloads. Partial files are
    // restored only from the backend's validated durable checkpoints next time.
    for (const [id] of operations) {
      const task = store.downloads.find(entry => entry.id === id);
      if (task && backend.current.capabilities.streamingControls) Object.assign(task, {
        status: 'paused', canPause: true, controlPending: false, transferRate: undefined,
        phase: 'Paused — resume to restore saved download checkpoints',
      });
    }
    await store.save();
    for (const [id, child] of operations) if (!gameProcesses.has(id)) child.kill('SIGINT');
    await Promise.allSettled([...downloadCancellations.values()]);
    await authJob?.catch(() => {});
    const runningGames = [...gameProcesses.values()];
    await Promise.all(runningGames.map((process) => process.stop().catch((error) => console.error('Could not stop game on exit:', error))));
    await Promise.race([
      Promise.all(runningGames.map((process) => process.result.catch(() => undefined))),
      new Promise<void>((resolve) => setTimeout(resolve, 8_000)),
    ]);
    await Promise.all([...gameProcesses.values()].map((process) => process.forceStop().catch((error) => console.error('Could not force-stop game on exit:', error))));
    // macOS: xodus-cli syncs game files back and detaches the RAM disk after
    // Wine stops; keep its pipes open until it exits (bounded).
    if (process.platform === 'darwin' && !await waitForGameExit(runningGames.map((game) => game.result), 15_000)) {
      console.error('A game did not finish its cleanup within 15 s of quitting.');
    }
    await Promise.all([...serviceSessions.values()].map((session) => session.stop().catch((error) => console.error('Account service cleanup failed on exit:', error))));
  })().catch((error) => console.error('Launcher shutdown cleanup failed:', error)).finally(async () => {
    await backendDiagnostics?.flush();
    app.quit();
  });
});
