export type Page = 'home' | 'store' | 'library' | 'downloads' | 'settings';

export interface BackendCapabilities {
  commands: string[];
  account: boolean;
  profile?: boolean;
  gameActivity?: boolean;
  achievements?: boolean;
  library?: boolean;
  login: boolean;
  externalAuth?: boolean;
  logout: boolean;
  download: boolean;
  streaming: boolean;
  streamingProgressJson?: boolean;
  streamingControls?: boolean;
  streamingBandwidthLimit?: boolean;
  packageSelection?: boolean;
  run: boolean;
  version?: string;
}

export interface AuthStatus {
  running: boolean;
  stored: boolean | null;
  username?: string;
  gamertag?: string;
  avatarDataUrl?: string;
  subscription?: GamePassSubscription;
  lastResult?: 'success' | 'failed';
  lastAction?: 'login' | 'logout';
  note: string;
}

export interface GamePassSubscription {
  status: 'active' | 'none' | 'unknown';
  productIds: string[];
  checkedAt: string;
}

export interface BackendStatus {
  available: boolean;
  source: 'external' | 'managed' | 'bundled' | 'none';
  binaryPath?: string;
  commit?: string;
  upstreamCommit?: string;
  updateAvailable: boolean;
  checking: boolean;
  updating: boolean;
  externalRoot: string;
  capabilities: BackendCapabilities;
  prerequisites: { git: boolean; cargo: boolean; rustc: boolean; protoc: boolean };
  /** False when startup deliberately skipped developer-tool probes. */
  prerequisitesChecked?: boolean;
  blockReason?: string;
  /** macOS: the "MACxus Local Signing" certificate exists, so the backend is signed with a stable identity. */
  signingIdentity: boolean;
  linuxRunPatch?: string;
  version?: string;
  delivery?: 'release' | 'local' | 'bundled';
  releaseAvailable?: boolean;
  releaseVersion?: string;
  phase?: string;
}

export interface RuntimeStatus {
  installed: boolean;
  checking: boolean;
  updating: boolean;
  runtimeRoot: string;
  name?: string;
  winePath?: string;
  commit?: string;
  upstreamCommit?: string;
  artifactName?: string;
  artifactExpiresAt?: string;
  artifactAvailable: boolean;
  // Prebuilt runtime with the Nexus xgameruntime patches, published on the
  // Xodus Nexus GitHub releases. Preferred over the official snapshot.
  nexusAvailable?: boolean;
  nexusName?: string;
  nexusVersion?: string;
  nexusChecking?: boolean;
  nexusError?: string;
  prerequisites: { gh: boolean; authenticated: boolean; tar: boolean };
  phase?: string;
  error?: string;
}

export interface GameLaunchTools {
  dualSenseCompatibility?: boolean;
  offlineWithoutAntiCheat?: boolean;
  /** macOS: Apple's Metal performance HUD (MTL_HUD_ENABLED) over the game. */
  metalHud?: boolean;
  /** macOS: show the game the display's full pixel size (Wine RetinaMode); off lets macOS upscale a scaled size. */
  retina?: boolean;
  /** CrossOver: expose DLSS through D3DMetal / DXMT for this game only. */
  dlss?: boolean;
  /** Package-relative executable launched instead of the manifest entry (for example a UE Shipping exe). */
  executable?: string;
  mangoHud: boolean;
  gamescope: boolean;
  gamescopeArgs: string;
  launchOptions: string;
}

export interface Game {
  id: string;
  title: string;
  path: string;
  storeId?: string;
  publisher?: string;
  installedVersion?: string;
  packageName?: string;
  executable?: string;
  winePath?: string; // Legacy saved field; ignored for launch. The runtime is global.
  launchArgs?: string;
  launchTools?: GameLaunchTools;
  locale?: string;
  coverDataUrl?: string;
  coverUrl?: string; // Store box art, preferred over the installation's small logo.
  heroUrl?: string; // Wide Store artwork for the game detail panel.
  installState: 'ready' | 'incomplete' | 'imported';
  installMessage?: string;
  vcRedistEncrypted?: boolean;
  antiCheat?: {
    provider: 'Easy Anti-Cheat';
    executable?: string;
    encryptedTarget: boolean;
  };
  addedAt: string;
  /** Sessions launched from this Mac; the fallback when Xbox has no activity for the game. */
  localPlay?: LocalPlayRecord;
}

export interface LocalPlayRecord {
  lastPlayed: string;
  minutesPlayed: number;
  sessions: number;
}

export interface GameLaunchOptions {
  cloudSaves: boolean;
  cloudReason?: string;
  vcInstall: boolean;
  vcReason?: string;
}

export interface DownloadTask {
  id: string;
  kind?: 'install' | 'update' | 'content';
  gameId?: string;
  title: string;
  productId: string;
  selectedContentId?: string;
  selectionMarket?: string;
  /** Add-ons chosen in the install dialog, queued after this install completes. */
  addOns?: string[];
  destination: string;
  status: 'queued' | 'running' | 'paused' | 'complete' | 'failed' | 'cancelled';
  canPause?: boolean;
  controlPending?: boolean;
  cancelling?: boolean;
  progress: number | null;
  downloadedBytes?: number;
  totalBytes?: number;
  transferRate?: string;
  coverUrl?: string; // Store box art for the queued product, for the queue list.
  phase: string;
  log: string[];
  startedAt: string;
  finishedAt?: string;
  exitCode?: number;
  error?: string;
}

export interface DownloadCancelOptions { deleteFilesAllowed: boolean; reason?: string }

export interface GameOperation {
  id: string;
  gameId: string;
  title: string;
  kind?: 'launch' | 'prerequisite';
  status: 'preparing' | 'running' | 'stopping' | 'complete' | 'failed';
  phase: string;
  log: string[];
  logPath?: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
}

export interface Settings {
  /** Launcher interface language; independent of game/package language and Store market. */
  language?: import('./i18n.js').AppLanguage;
  installRoot: string;
  market: string;
  parallelDownloads: number;
  downloadLimitMiB?: number;
  winePath: string;
  externalXodusRoot: string;
  runtimeRoot: string;
  verboseLogs: boolean;
  firstRunCompleted?: boolean;
  /** macOS: true once the user has picked where games are stored. */
  storageChosen?: boolean;
  /** macOS: APFS sparse bundles remounted at startup. */
  apfsImages?: string[];
  /** macOS: Wine engine used to run games (default CrossOver). */
  macEngine?: MacEngine;
}

export type MacEngine = 'crossover' | 'crossover-preview' | 'crossover-preview-fex' | 'highball';

/** macOS: state of the optional Highball engine. */
export interface MacEngineStatus {
  crossoverInstalled?: boolean;
  crossoverVersion?: string;
  crossoverPreviewInstalled?: boolean;
  crossoverPreviewVersion?: string;
  crossoverPreviewFexSupported?: boolean;
  crossoverPreviewFexVersion?: string;
  /** Apple's Game Porting Toolkit was found: Highball's D3DMetal source without CrossOver. */
  gptkInstalled?: boolean;
  highballInstalled: boolean;
  /** Installed, but without the optional DXMT/DXVK renderers: installing again adds them. */
  highballRenderersMissing?: boolean;
  highballTag: string;
  installing: boolean;
  downloadedBytes?: number;
  totalBytes?: number;
  phase?: string;
  error?: string;
}

export interface VolumeInfo {
  mountPoint: string; name: string; fsType: string; internal: boolean;
  freeBytes: number; totalBytes: number; supported: boolean; reason?: string;
  /** Unsupported volumes only: MACxus.sparsebundle already exists there. */
  hasImage?: boolean;
}

export interface LauncherUpdate {
  currentVersion: string;
  latestVersion?: string;
  releaseUrl?: string;
  checking: boolean;
  checkedAt?: string;
  updating?: boolean;
  progress?: number;
  phase?: string;
  error?: string;
  canInstall?: boolean;
  restartRequired?: boolean;
  canRollback?: boolean;
}

export interface GameUpdate {
  checking: boolean;
  available?: boolean;
  latestVersion?: string;
  checkedAt?: string;
  error?: string;
}

export interface DiagnosticLog { name: string; content: string; truncated: boolean }
export interface DiagnosticReport { name: string; content: string }

export interface KeyringStatus {
  canCreate?: boolean;
  canUnlock?: boolean;
  state: 'ready' | 'locked' | 'stopped' | 'disabled' | 'missing' | 'needs-setup' | 'unavailable';
  gameMode: boolean;
  canStart: boolean;
  message: string;
}

export interface AppSnapshot {
  platform: NodeJS.Platform;
  backend: BackendStatus;
  runtime: RuntimeStatus;
  games: Game[];
  downloads: DownloadTask[];
  settings: Settings;
  auth: AuthStatus;
  launcherUpdate?: LauncherUpdate;
  gameOperation?: GameOperation;
  gameUpdates?: Record<string, GameUpdate>;
  downloadProgressSupported?: boolean;
  /** macOS: ids of games whose disk is not connected. */
  disconnectedGames?: string[];
  /** macOS: why the APFS image could not be mounted at startup. */
  storageError?: string;
  /** macOS: Wine engine availability and Highball install progress. */
  macEngine?: MacEngineStatus;
}

export interface InstallRequest {
  productId: string;
  title: string;
  destination: string;
  selectedContentId?: string;
  selectionMarket?: string;
  /** Owned add-ons to queue once the game install completes. */
  addOns?: string[];
}

/** An owned add-on of a game about to be installed, from the public catalog. */
export interface InstallAddOn {
  productId: string;
  title: string;
  downloadBytes?: number;
}

export interface InstallChoice {
  productId: string;
  contentId: string;
  title: string;
  platform: string;
  packageFormat: string;
  kind: string;
  supported: boolean;
  size?: PackageSize;
}

export interface InstallPlan {
  schema: 1;
  rootProductId: string;
  market: string;
  status: 'ready' | 'choice' | 'unavailable';
  choices: InstallChoice[];
}

export interface GameContentItem {
  productId: string;
  title: string;
  access?: 'owned' | 'gamepass';
  status: 'installed' | 'available' | 'unlicensed' | 'unsupported';
  downloadBytes?: number;
  note: string;
}

export interface GameContentPlan {
  gameId: string;
  checkedAt: string;
  runtimeSupported?: boolean;
  items: GameContentItem[];
}

/** Published Store maxima for one PC content package; not an exact disk-space requirement. */
export interface PackageSize {
  downloadBytes?: number;
  installBytes?: number;
}

export interface CatalogProduct {
  productId: string;
  installProductId?: string;
  title: string;
  description: string;
  publisher?: string;
  posterUrl?: string;
  heroUrl?: string;
  storeUrl?: string;
  categories: string[];
  purchasePrice?: string;
  includedWith?: string;
  releaseDate?: string;
  averageRating?: number;
  installability: 'supported' | 'unsupported' | 'unknown';
  packageFormat?: string;
  supportNote: string;
  size?: PackageSize;
}

/** Public catalog data only, never an ownership/installation decision. */
export interface GameStoreDetails {
  productId: string;
  title: string;
  description: string;
  publisher?: string;
  heroUrl?: string;
  categories: string[];
  screenshots: string[];
  releaseDate?: string;
  /** Decimal Xbox title ID from the catalog; lets activity and achievements load before installation. */
  titleId?: string;
  size?: PackageSize;
}

export interface GameActivity {
  status: 'available' | 'unavailable' | 'unsupported' | 'signed-out' | 'error';
  minutesPlayed?: number;
  lastPlayed?: string;
  partial?: boolean;
  /** Where each value came from: Xbox, or sessions recorded on this Mac. */
  minutesSource?: 'xbox' | 'local';
  lastPlayedSource?: 'xbox' | 'local';
}

export interface GameAchievement {
  id: string;
  name: string;
  description: string;
  state: 'unlocked' | 'in-progress' | 'locked';
  secret: boolean;
  revoked: boolean;
  gamerscore?: number;
  iconUrl?: string;
  unlockedAt?: string;
  progress?: number;
}

export interface GameAchievements {
  status: 'available' | 'unavailable' | 'unsupported' | 'signed-out' | 'error';
  items?: GameAchievement[];
  partial?: boolean;
}

export interface CatalogSearchResult {
  query: string;
  market: string;
  products: CatalogProduct[];
  cursor?: string;
  hasMore: boolean;
  fetchedAt: string;
  source: 'Microsoft Store';
}

export interface AccountLibraryPage {
  kind: 'all' | 'owned' | 'gamepass';
  products: (CatalogProduct & { access: 'owned' | 'gamepass' })[];
  accessByProductId: Record<string, 'owned' | 'gamepass'>;
  cursor?: string;
  checkedAt: string;
  skippedEntitlements?: number;
  /** The requested cursor outlived its snapshot; this is a new first page. */
  restarted?: boolean;
}

export interface LauncherApi {
  getSnapshot(): Promise<AppSnapshot>;
  refreshBackend(): Promise<BackendStatus>;
  checkBackendUpdate(): Promise<BackendStatus>;
  updateBackend(): Promise<void>;
  rebuildBackend(): Promise<void>;
  installHighballEngine(): Promise<void>;
  refreshMacEngines(): Promise<MacEngineStatus>;
  refreshRuntime(): Promise<RuntimeStatus>;
  checkRuntimeUpdate(): Promise<RuntimeStatus>;
  checkNexusRuntime(): Promise<RuntimeStatus>;
  installRuntime(): Promise<void>;
  installNexusRuntime(): Promise<void>;
  rollbackRuntimePreview(): Promise<void>;
  refreshAccount(): Promise<AuthStatus>;
  checkKeyring(): Promise<KeyringStatus>;
  startKeyring(): Promise<KeyringStatus>;
  createKeyringCollection(): Promise<KeyringStatus>;
  onKeyringStatus(callback: (status: KeyringStatus) => void): () => void;
  checkLauncherUpdate(): Promise<LauncherUpdate | undefined>;
  installLauncherUpdate(): Promise<void>;
  restartLauncher(): Promise<void>;
  rollbackLauncherUpdate(): Promise<void>;
  checkGameUpdates(id?: string): Promise<void>;
  readDiagnosticLog(operationId: string): Promise<DiagnosticLog>;
  copyDiagnosticLog(operationId: string): Promise<void>;
  revealDiagnosticLog(operationId: string): Promise<void>;
  readBackendDiagnosticLog(): Promise<DiagnosticLog>;
  createDiagnosticReport(gameId?: string): Promise<DiagnosticReport>;
  saveDiagnosticReport(content: string): Promise<boolean>;
  login(): Promise<void>;
  logout(): Promise<void>;
  searchCatalog(query: string, cursor?: string): Promise<CatalogSearchResult>;
  getFeaturedCatalog(): Promise<CatalogSearchResult>;
  getAccountLibrary(kind: AccountLibraryPage['kind'], cursor?: string, refresh?: boolean): Promise<AccountLibraryPage>;
  startInstall(request: InstallRequest): Promise<string>;
  getInstallPlan(productId: string): Promise<InstallPlan>;
  getInstallAddOns?(parents: string[]): Promise<InstallAddOn[]>;
  getGameContent(id: string): Promise<GameContentPlan>;
  installGameContent(id: string, productId: string): Promise<string>;
  /** Queue several content packages of one game; one that cannot be queued does not stop the others. */
  installGameContents(id: string, productIds: string[]): Promise<{ queued: string[]; failed: { productId: string; error: string }[] }>;
  updateInstalledGame(id: string): Promise<string>;
  getDownloadCancelOptions(id: string): Promise<DownloadCancelOptions>;
  cancelDownload(id: string, mode?: 'keep' | 'delete-files'): Promise<void>;
  pauseDownload(id: string): Promise<void>;
  resumeDownload(id: string): Promise<void>;
  removeDownload(id: string): Promise<void>;
  clearFinishedDownloads(): Promise<void>;
  importGame(path?: string): Promise<Game | null>;
  updateGame(id: string, patch: Partial<Pick<Game, 'title' | 'executable' | 'launchArgs' | 'locale' | 'launchTools'>>): Promise<Game>;
  getGameLocales(id: string): Promise<string[]>;
  removeGame(id: string, mode: 'library' | 'delete-files'): Promise<void>;
  getGameLaunchOptions(id: string): Promise<GameLaunchOptions>;
  getGameDetails(id: string): Promise<GameStoreDetails | undefined>;
  getInstalledGameSize(id: string): Promise<number | undefined>;
  getGameActivity(id: string, refresh?: boolean): Promise<GameActivity>;
  getGameAchievements(id: string, refresh?: boolean): Promise<GameAchievements>;
  launchGame(id: string): Promise<void>;
  createGameShortcut(id: string, destination: 'desktop' | 'applications'): Promise<string>;
  addToSteam(id?: string): Promise<string>;
  installGameVcRuntime(id: string): Promise<void>;
  cancelGame(): Promise<void>;
  updateSettings(patch: Partial<Settings>): Promise<Settings>;
  listVolumes(): Promise<VolumeInfo[]>;
  setInstallRoot(root: string): Promise<Settings>;
  createApfsImage(volumeMount: string, sizeGb: number): Promise<string>;
  chooseDirectory(defaultPath?: string): Promise<string | null>;
  chooseFile(defaultPath?: string): Promise<string | null>;
  openPath(path: string): Promise<void>;
  onSnapshot(callback: (snapshot: AppSnapshot) => void): () => void;
  onOperationLog(callback: (entry: { scope: string; line: string }) => void): () => void;
  isDemoTour(): boolean;
}
