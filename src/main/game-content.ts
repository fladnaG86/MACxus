import { constants, promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Game, GameContentItem, GameContentPlan } from '../shared/types.js';
import { children, parsePackageXml, single, type XmlNode } from './package-xml.js';

const productId = /^[A-Z0-9]{12}$/;
const contentId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const markerName = '.nexus-content-complete.json';
interface Manifest {
  storeId: string; name: string; publisher: string; version: string;
  related: string[]; allowed: string[]; dependency?: string;
}
export interface ContentPackage { productId: string; contentId: string; family: string; downloadBytes?: number }
type Access = Record<string, 'owned' | 'gamepass'>;
type RecordValue = Record<string, any>;

async function boundedFile(file: string): Promise<string> {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 1_048_576) throw Error('Package metadata is too large or not a file.');
    const bytes = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > stat.size) throw Error('Package metadata changed while reading.');
    return bytes.subarray(0, bytesRead).toString('utf8');
  } finally { await handle.close(); }
}
async function manifestFile(directory: string, filename: string): Promise<string> {
  const matches = (await fs.readdir(directory)).filter(name => name.toLowerCase() === filename.toLowerCase());
  if (matches.length !== 1) throw Error(`Missing or ambiguous ${filename}.`);
  return boundedFile(path.join(directory, matches[0]));
}
export function contentManifest(xml: string): Manifest {
  const root = parsePackageXml(xml);
  if (root.name.split(':').at(-1) !== 'Game') throw Error('Expected a Microsoft Game manifest.');
  const identity = single(root, 'Identity').attributes;
  const id = single(root, 'StoreId').text.trim();
  if (!productId.test(id) || !identity.Name || !identity.Publisher || !/^\d+\.\d+\.\d+\.\d+$/.test(identity.Version ?? '')
    || identity.Version.split('.').some(value => Number(value) > 65535)) throw Error('Invalid package identity.');
  const ids = (section: string, tag: string) => {
    const sections = children(root, section);
    if (sections.length > 1) throw Error('Ambiguous product relationships.');
    const result = sections.flatMap(node => children(node, tag).map(row => row.text.trim()));
    if (result.length > 128 || result.some(id => !productId.test(id))) throw Error('Invalid related product list.');
    return [...new Set(result)];
  };
  const registration = children(root, 'DesktopRegistration');
  if (registration.length > 1) throw Error('Ambiguous desktop registration.');
  const dependencies = registration.flatMap(node => children(node, 'MainPackageDependency'));
  if (dependencies.length > 1) throw Error('Ambiguous main package dependency.');
  return { storeId: id, name: identity.Name, publisher: identity.Publisher, version: identity.Version,
    related: ids('RelatedProducts', 'RelatedProduct'), allowed: ids('AllowedProducts', 'AllowedProduct'), dependency: dependencies[0]?.attributes.Name };
}
async function baseManifest(game: Game): Promise<Manifest> {
  const base = contentManifest(await manifestFile(game.path, 'MicrosoftGame.config'));
  if (base.storeId !== game.storeId) throw Error('The installed game Store ID changed. Reimport the game.');
  return base;
}
function packages(product: RecordValue): RecordValue[] {
  return (Array.isArray(product.DisplaySkuAvailabilities) ? product.DisplaySkuAvailabilities : [])
    .filter((row: RecordValue) => row?.Sku?.Properties?.IsTrial === false)
    .flatMap((row: RecordValue) => Array.isArray(row.Sku.Properties.Packages) ? row.Sku.Properties.Packages : [])
    .filter((pkg: RecordValue) => pkg && pkg.PackageFormat === 'MSIXVC' && Array.isArray(pkg.Architectures) && pkg.Architectures.includes('x64')
      && Array.isArray(pkg.PlatformDependencies) && pkg.PlatformDependencies.some((dep: RecordValue) => dep?.PlatformName === 'Windows.Desktop'));
}
export function contentOffers(base: Manifest, catalog: unknown, access: Access): { items: GameContentItem[]; packages: ContentPackage[] } {
  const products = (catalog as RecordValue)?.Products;
  if (!Array.isArray(products) || products.length > 256) throw Error('Invalid content catalog.');
  const byId = new Map<string, RecordValue>();
  for (const product of products) {
    if (!product || typeof product.ProductId !== 'string' || !productId.test(product.ProductId) || byId.has(product.ProductId)) throw Error('Ambiguous content catalog.');
    byId.set(product.ProductId, product);
  }
  const baseProduct = byId.get(base.storeId);
  const families = new Set(baseProduct ? packages(baseProduct).map(pkg => pkg.PackageFamilyName).filter(name => typeof name === 'string' && name.startsWith(base.name + '_')) : []);
  const selected: ContentPackage[] = [];
  const items = base.related.filter(id => id !== base.storeId).map((id): GameContentItem => {
    const product = byId.get(id);
    const title = product?.LocalizedProperties?.find((row: RecordValue) => typeof row?.ProductTitle === 'string')?.ProductTitle?.slice(0, 300) || id;
    const licensed = access[id];
    if (!licensed) return { productId: id, title, status: 'unlicensed', note: 'No active account license was verified.' };
    const candidates = product?.ProductType === 'Durable' ? packages(product).filter(pkg => families.has(pkg.MainPackageFamilyNameForDlc)
      && contentId.test(pkg.ContentId) && typeof pkg.PackageFamilyName === 'string' && /^[A-Za-z0-9._-]+$/.test(pkg.PackageFamilyName)) : [];
    const unique = new Map(candidates.map(pkg => [pkg.ContentId.toLowerCase(), pkg]));
    if (unique.size !== 1 || new Set(candidates.map(pkg => pkg.PackageFamilyName)).size !== 1) return { productId: id, title, access: licensed, status: 'unsupported', note: 'No unambiguous related PC MSIXVC content package was verified.' };
    const pkg = [...unique.values()][0];
    const downloadBytes = Number.isSafeInteger(pkg.MaxDownloadSizeInBytes) && pkg.MaxDownloadSizeInBytes > 0 ? pkg.MaxDownloadSizeInBytes : undefined;
    selected.push({ productId: id, contentId: pkg.ContentId.toLowerCase(), family: pkg.PackageFamilyName, downloadBytes });
    return { productId: id, title, access: licensed, status: 'available', downloadBytes, note: 'Install-time licensing is checked again by Xodus.' };
  });
  return { items, packages: selected };
}

export interface DiscoveredAddOn { productId: string; title: string; downloadBytes?: number }

/** Owned add-ons whose public catalog record names one of the parent games as
 * its addOnParent and offers a PC MSIXVC package. The catalog link scopes the
 * list to the game; the license is still checked again before any download. */
export function catalogAddOns(parents: readonly string[], owned: ReadonlySet<string>, products: readonly RecordValue[]): DiscoveredAddOn[] {
  const found = new Map<string, DiscoveredAddOn>();
  for (const product of products) {
    const id = product?.ProductId;
    if (typeof id !== 'string' || !productId.test(id) || parents.includes(id) || !owned.has(id) || product.ProductType !== 'Durable') continue;
    const related = (Array.isArray(product.MarketProperties) ? product.MarketProperties : [])
      .flatMap((market: RecordValue) => Array.isArray(market?.RelatedProducts) ? market.RelatedProducts : []);
    if (!related.some((row: RecordValue) => row?.RelationshipType === 'addOnParent' && parents.includes(row.RelatedProductId))) continue;
    const pc = packages(product);
    if (!pc.length) continue;
    const title = product.LocalizedProperties?.find((row: RecordValue) => typeof row?.ProductTitle === 'string')?.ProductTitle?.slice(0, 300) || id;
    const sizes = pc.map(pkg => pkg.MaxDownloadSizeInBytes).filter((size): size is number => Number.isSafeInteger(size) && size > 0);
    found.set(id, { productId: id, title, downloadBytes: sizes.length ? Math.max(...sizes) : undefined });
  }
  return [...found.values()].sort((a, b) => a.title.localeCompare(b.title));
}

const catalogTtl = 60 * 60_000;
const relatedName = 'related-addons.json';

export class GameContent {
  constructor(private dataRoot: string, private fetcher: typeof fetch = fetch) {}
  private catalogCache = new Map<string, { at: number; record?: RecordValue }>();
  private directory(game: Game, id?: string): string {
    if (id !== undefined && !productId.test(id)) throw Error('Invalid content product ID.');
    const key = createHash('sha256').update(game.id + '\0' + path.resolve(game.path)).digest('hex').slice(0, 32);
    return id === undefined ? path.join(this.dataRoot, 'content', key) : path.join(this.dataRoot, 'content', key, id);
  }
  private async safeDirectory(game: Game, id?: string, create = false): Promise<string> {
    const target = this.directory(game, id);
    // Managed content never writes into the base game. Reject symlink redirection
    // at every managed component, including persisted queue destinations.
    const relative = path.relative(this.dataRoot, target).split(path.sep);
    let current = await fs.realpath(this.dataRoot);
    for (const name of relative) {
      current = path.join(current, name);
      if (create) await fs.mkdir(current, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
      const stat = await fs.lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Managed content path is not a real directory.');
    }
    if (/[;\r\n]/.test(current)) throw Error('Content paths cannot contain semicolons or line breaks.');
    return current;
  }
  private async validate(game: Game, id: string, directory: string, family?: string): Promise<Manifest> {
    const base = await this.manifest(game);
    if (!base.related.includes(id)) throw Error('Content is not declared by this game.');
    const content = contentManifest(await manifestFile(directory, 'MicrosoftGame.config'));
    const appx = parsePackageXml(await manifestFile(directory, 'appxmanifest.xml'));
    const identity = single(appx, 'Identity').attributes;
    const dependency = single(single(appx, 'Dependencies'), 'MainPackageDependency').attributes;
    if (appx.name.split(':').at(-1) !== 'Package' || content.storeId !== id || content.publisher !== base.publisher || content.dependency !== base.name || !content.allowed.includes(base.storeId)
      || identity.Name !== content.name || identity.Publisher !== content.publisher || identity.Version !== content.version
      || dependency.Name !== base.name || (family && !family.startsWith(content.name + '_'))) throw Error('Downloaded content does not match the game/package identity.');
    const layouts = (await fs.readdir(directory)).filter(name => /^layout_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.xml$/i.test(name));
    if (layouts.length !== 1) throw Error('Missing or ambiguous content layout.');
    const layout = parsePackageXml(await boundedFile(path.join(directory, layouts[0])));
    if (layout.name !== 'Package') throw Error('Unsupported content layout.');
    const groups: XmlNode[] = [];
    function visit(node: XmlNode, depth: number) {
      if (depth > 16 || groups.length > 256) throw Error('Content layout limit exceeded.');
      if (node.name === 'FileGroup') groups.push(node);
      node.children.forEach(child => visit(child, depth + 1));
    }
    visit(layout, 0);
    if (!groups.length || groups.length > 256) throw Error('Content layout contains no supported file groups.');
    for (const group of groups) {
      const source = group.attributes.SourcePath, include = group.attributes.Include;
      const valid = (value: string | undefined) => value && !/^[/\\]/.test(value) && !/[:\x00-\x1f]/.test(value) && !value.split(/[/\\]/).includes('..');
      if (!valid(source) || !valid(include) || /[*?]/.test(source)) throw Error('Unsupported content layout path.');
      const parts = [...source.split(/[/\\]/), ...include.split(/[/\\]/)].filter(part => part && part !== '.');
      const pattern = parts.pop();
      if (!pattern || parts.some(part => /[*?]/.test(part))) throw Error('Unsupported content layout wildcard.');
      let folder = directory;
      for (const part of parts) {
        const matches = (await fs.readdir(folder)).filter(name => name.toLowerCase() === part.toLowerCase());
        if (matches.length !== 1) throw Error('Missing or ambiguous content payload directory.');
        folder = path.join(folder, matches[0]);
        if (!(await fs.lstat(folder)).isDirectory()) throw Error('Invalid content payload directory.');
      }
      const match = new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.') + '$', 'i');
      const names = await fs.readdir(folder);
      if (names.length > 4096) throw Error('Content payload directory limit exceeded.');
      let found = false;
      for (const name of names.filter(name => match.test(name))) if ((await fs.lstat(path.join(folder, name))).isFile()) { found = true; break; }
      if (!found) throw Error('A file group declared by the content layout is missing.');
    }
    return content;
  }
  /** Public catalog records, cached per market; a missing product is cached as absent. */
  private async catalog(ids: readonly string[], market: string): Promise<RecordValue[]> {
    const region = /^[A-Z]{2}$/.test(market.toUpperCase()) ? market.toUpperCase() : 'US';
    const now = Date.now(), wanted = [...new Set(ids)].filter(id => productId.test(id));
    const missing = wanted.filter(id => { const entry = this.catalogCache.get(region + ':' + id); return !entry || now - entry.at > catalogTtl; });
    for (let offset = 0; offset < missing.length; offset += 20) {
      const batch = missing.slice(offset, offset + 20);
      const url = new URL('https://displaycatalog.mp.microsoft.com/v7.0/products');
      url.search = new URLSearchParams({ bigIds: batch.join(','), market: region, languages: 'en-us,neutral' }).toString();
      const response = await this.fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw Error('Microsoft content metadata could not be loaded.');
      if (!response.body) throw Error('Content metadata response is empty.');
      const reader = response.body.getReader(), chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 8_000_000) throw Error('Content metadata response is too large.');
          chunks.push(value);
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
      if (!Array.isArray(data.Products) || data.Products.length > 20 || data.Products.some((p: RecordValue) => !batch.includes(p?.ProductId))) throw Error('Unexpected content metadata.');
      for (const id of batch) this.catalogCache.set(region + ':' + id, { at: now, record: data.Products.find((p: RecordValue) => p.ProductId === id) });
    }
    return wanted.map(id => this.catalogCache.get(region + ':' + id)?.record).filter((record): record is RecordValue => Boolean(record));
  }
  /** Add-ons found through the catalog for a game whose config does not list them. */
  private async discovered(game: Game): Promise<string[]> {
    try {
      const file = path.join(await this.safeDirectory(game), relatedName);
      const ids = JSON.parse(await boundedFile(file));
      return Array.isArray(ids) ? ids.filter((id: unknown): id is string => typeof id === 'string' && productId.test(id)).slice(0, 128) : [];
    } catch { return []; }
  }
  private async remember(game: Game, ids: readonly string[]): Promise<void> {
    const directory = await this.safeDirectory(game, undefined, true);
    const temporary = path.join(directory, relatedName + '.' + randomUUID() + '.tmp');
    await fs.writeFile(temporary, JSON.stringify([...new Set(ids)].slice(0, 128)), { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, path.join(directory, relatedName));
  }
  /** The game's config, with the catalog-discovered add-ons added to its related products. */
  private async manifest(game: Game): Promise<Manifest> {
    const base = await baseManifest(game);
    const extra = (await this.discovered(game)).filter(id => id !== base.storeId && !base.related.includes(id));
    return extra.length ? { ...base, related: [...base.related, ...extra].slice(0, 128) } : base;
  }
  /** Related products the runtime should treat as this game's add-ons (NEXUS_RELATED_PRODUCT_IDS). */
  async relatedIds(game: Game): Promise<string[]> {
    const base = await this.manifest(game);
    return base.related.filter(id => id !== base.storeId);
  }
  /** Owned add-ons with a PC package for a game that is not installed yet. */
  async installAddOns(parents: readonly string[], owned: readonly string[], market = 'US'): Promise<DiscoveredAddOn[]> {
    const ownedSet = new Set(owned.filter(id => productId.test(id) && !parents.includes(id)));
    return catalogAddOns(parents, ownedSet, await this.catalog([...ownedSet], market));
  }
  async plan(game: Game, readAccess: () => Promise<{ checkedAt: string; accessByProductId: Access }>, market = 'US'): Promise<{ plan: GameContentPlan; packages: ContentPackage[] }> {
    let base = await this.manifest(game);
    const access = await readAccess();
    // Owned add-ons the config does not declare: the catalog's addOnParent link
    // names this game. Remember them so install, launch and the runtime agree.
    const owned = Object.keys(access.accessByProductId).filter(id => id !== base.storeId && !base.related.includes(id));
    const found = await this.installAddOns([base.storeId], owned, market).catch(() => []);
    if (found.length) {
      await this.remember(game, [...await this.discovered(game), ...found.map(item => item.productId)]);
      base = await this.manifest(game);
    }
    if (!base.related.length) return { plan: { gameId: game.id, checkedAt: access.checkedAt, items: [] }, packages: [] };
    const catalog: RecordValue = { Products: await this.catalog([base.storeId, ...base.related], market) };
    const offers = contentOffers(base, catalog, access.accessByProductId);
    const installed = new Set(await this.installedIds(game));
    for (const item of offers.items) if (installed.has(item.productId)) {
      item.status = 'installed'; item.note = item.access ? 'Installed. The runtime verifies the license when requested.' : 'Installed files retained, but no active account license was verified.';
    }
    return { plan: { gameId: game.id, checkedAt: access.checkedAt, items: offers.items }, packages: offers.packages };
  }
  /** Resolves the content folder. An installed package stays registered until its download starts. */
  async prepare(game: Game, pkg: ContentPackage): Promise<string> {
    const base = await this.manifest(game);
    if (!base.related.includes(pkg.productId) || !contentId.test(pkg.contentId)) throw Error('Invalid content installation.');
    return this.safeDirectory(game, pkg.productId, true);
  }
  /** Unregisters the package while its files are replaced; complete() registers it again. */
  async invalidate(game: Game, pkg: ContentPackage): Promise<void> {
    const directory = await this.safeDirectory(game, pkg.productId);
    await fs.unlink(path.join(directory, markerName)).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
  async complete(game: Game, pkg: ContentPackage): Promise<void> {
    const directory = await this.safeDirectory(game, pkg.productId);
    const content = await this.validate(game, pkg.productId, directory, pkg.family);
    const temporary = path.join(directory, markerName + '.' + randomUUID() + '.tmp');
    await fs.writeFile(temporary, JSON.stringify({ schema: 1, productId: pkg.productId, contentId: pkg.contentId, parent: game.storeId, name: content.name, version: content.version }), { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, path.join(directory, markerName));
  }
  private async installedIds(game: Game): Promise<string[]> {
    const base = await this.manifest(game), installed: string[] = [];
    for (const id of base.related) {
      try {
        const directory = await this.safeDirectory(game, id);
        const marker = JSON.parse(await boundedFile(path.join(directory, markerName)));
        if (marker.schema !== 1 || marker.parent !== base.storeId || marker.productId !== id || !contentId.test(marker.contentId)) continue;
        const content = await this.validate(game, id, directory);
        if (marker.name === content.name && marker.version === content.version) installed.push(id);
      } catch { /* Missing/incomplete content is never promoted to installed. */ }
    }
    return installed;
  }
  async roots(game: Game): Promise<string[]> {
    const roots: string[] = [];
    for (const id of await this.installedIds(game)) roots.push(await this.safeDirectory(game, id));
    // Runtime discovery is bounded and uses MAX_PATH. Fail explicitly, not by
    // silently omitting installed content or splitting a path into extra roots.
    if (roots.some(root => root.length + 2 >= 260) || roots.join(';').length > 16000) throw Error('Managed content paths exceed runtime discovery limits.');
    return roots;
  }
}
