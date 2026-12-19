import { useI18n } from './i18n';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { InstallAddOn, InstallPlan, InstallRequest } from '../shared/types';
import { StoragePicker } from './StoragePicker';
import { PackageSize } from './PackageSize';
import { startConfirmedInstall, type InstallSelection } from './package-install-flow';

type Install = (request: InstallRequest) => Promise<string | undefined>;
const InstallContext = createContext<Install>(async () => { throw Error('Installation dialog is unavailable.'); });
export const usePackageInstall = () => useContext(InstallContext);

export function PackageDialog({ plan, addOns = [], choose }: { plan: InstallPlan; addOns?: InstallAddOn[]; choose: (selection?: InstallSelection) => void }) {
  const { t } = useI18n();
  const [selected, setSelected] = useState(plan.status === 'ready' ? plan.choices.find(item => item.supported)?.contentId ?? '' : '');
  // Every owned add-on starts selected, as in the Xbox app's install prompt.
  const [picked, setPicked] = useState(() => new Set(addOns.map(item => item.productId)));
  const toggle = (id: string) => setPicked(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') choose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [choose]);
  return <div className="dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) choose(); }}>
    <section className="game-dialog package-dialog" role="dialog" aria-modal="true" aria-labelledby="package-dialog-title">
      <h2 id="package-dialog-title">{t("Choose files to install")}</h2>
      <p>{t("Choose the package you want to install from this Store offer. Xodus checks your license before downloading.")}</p>
      <div className="package-choices">{plan.choices.map(item => <label className={`package-choice${item.supported ? '' : ' unsupported'}`} key={`${item.productId}:${item.contentId}`}>
        <input type="radio" name="install-package" value={item.contentId} disabled={!item.supported} checked={selected === item.contentId} onChange={() => setSelected(item.contentId)} />
        <span><strong>{item.title}</strong><PackageSize value={item.size} /><small>{item.platform || t("Unknown platform")} · {item.packageFormat || t("Unknown format")}{item.kind === 'GameAddOn' ? t(" · Add-on") : ''}{!item.supported ? t(" · Unsupported") : ''}</small><small>{t("Store ID")}{' '}{item.productId}</small><small className="package-content-id">{t("Package")}{' '}{item.contentId}</small></span>
      </label>)}</div>
      {addOns.length ? <fieldset className="package-addons">
        <legend>{t("Add-ons")}</legend>
        <p className="fine-print">{t("Owned add-ons are queued after the game finishes installing. You can also install them later from Manage content.")}</p>
        <div className="package-addon-actions"><button type="button" className="secondary" onClick={() => setPicked(new Set(addOns.map(item => item.productId)))}>{t("Select all")}</button><button type="button" className="secondary" onClick={() => setPicked(new Set())}>{t("Select none")}</button></div>
        <div className="package-choices">{addOns.map(item => <label className="package-choice" key={item.productId}>
          <input type="checkbox" checked={picked.has(item.productId)} onChange={() => toggle(item.productId)} />
          <span><strong>{item.title}</strong><PackageSize value={item.downloadBytes ? { downloadBytes: item.downloadBytes } : undefined} /><small>{t("Store ID")}{' '}{item.productId}</small></span>
        </label>)}</div>
      </fieldset> : null}
      <p className="fine-print">{t("Microsoft Store estimates. Actual sizes can change with updates and selected content.")}</p>
      <div className="dialog-actions"><button className="secondary" data-gamepad-cancel onClick={() => choose()}>{t("Cancel")}</button><button className="primary" disabled={!selected} onClick={() => choose(addOns.length ? { contentId: selected, addOns: addOns.map(item => item.productId).filter(id => picked.has(id)) } : selected)}>{t("Install selected package")}</button></div>
    </section>
  </div>;
}

function StorageDialog({ installRoot, choose }: { installRoot: string; choose: (root?: string) => void }) {
  const { t } = useI18n();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') choose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [choose]);
  return <div className="dialog-backdrop">
    <section className="game-dialog" role="dialog" aria-modal="true" aria-label={t("Game storage")}>
      <p>{t("Choose the drive and folder for your games. You can change them later in Settings.")}</p>
      <StoragePicker installRoot={installRoot} onChosen={choose} />
      <div className="dialog-actions"><button className="secondary" data-gamepad-cancel onClick={() => choose()}>{t("Cancel")}</button></div>
    </section>
  </div>;
}

export function PackageInstallProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [storage, setStorage] = useState<string>();
  const pendingStorage = useRef<((root?: string) => void)>();
  const [plan, setPlan] = useState<{ plan: InstallPlan; addOns: InstallAddOn[] }>();
  const pending = useRef<((selection?: InstallSelection) => void)>();
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; pending.current?.(); pendingStorage.current?.(); }; }, []);
  function chooseStorage(root?: string) { pendingStorage.current?.(root); pendingStorage.current = undefined; setStorage(undefined); }
  function choose(selection?: InstallSelection) { pending.current?.(selection); pending.current = undefined; setPlan(undefined); }
  const install: Install = async request => {
    if (busy.current) throw Error(t("Finish the current package selection first."));
    busy.current = true;
    try {
      // macOS: the first download asks where games go (disk with symlink support).
      const current = await window.launcher.getSnapshot?.().catch(() => undefined);
      if (current?.platform === 'darwin' && !current.settings.storageChosen) {
        const oldRoot = current.settings.installRoot;
        const root = await new Promise<string | undefined>(resolve => { pendingStorage.current = resolve; setStorage(oldRoot); });
        if (!root || !mounted.current) return;
        if (request.destination === oldRoot || request.destination.startsWith(oldRoot.replace(/\/+$/, '') + '/')) {
          request = { ...request, destination: root.replace(/\/+$/, '') + request.destination.slice(oldRoot.replace(/\/+$/, '').length) };
        }
      }
      // Even one verified package needs confirmation before downloading, so
      // its published estimates (or unavailable sizes) can be reviewed first.
      return await startConfirmedInstall(request, window.launcher,
        (result, addOns) => new Promise<InstallSelection | undefined>(resolve => { pending.current = resolve; setPlan({ plan: result, addOns }); }), () => mounted.current, t);
    } finally { busy.current = false; }
  };
  return <InstallContext.Provider value={install}>{children}{plan ? <PackageDialog plan={plan.plan} addOns={plan.addOns} choose={choose} /> : null}{storage ? <StorageDialog installRoot={storage} choose={chooseStorage} /> : null}</InstallContext.Provider>;
}
