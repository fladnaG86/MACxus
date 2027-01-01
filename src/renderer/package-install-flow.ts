import type { InstallAddOn, InstallPlan, InstallRequest, LauncherApi } from '../shared/types';
import type { Translator } from '../shared/i18n';

/** What the confirmation returns: the package, and optionally the add-ons to queue after it. */
export type InstallSelection = string | { contentId: string; addOns: string[] };

/** The confirmation boundary is shared by library, Store and manual installs. */
export async function startConfirmedInstall(request: InstallRequest, api: Pick<LauncherApi, 'getInstallPlan' | 'startInstall' | 'getInstallAddOns'>,
  choose: (plan: InstallPlan, addOns: InstallAddOn[]) => Promise<InstallSelection | undefined>, active: () => boolean, t: Translator): Promise<string | undefined> {
  const plan = await api.getInstallPlan(request.productId);
  if (!active()) return;
  if (plan.status === 'unavailable') throw Error(t("No supported Windows.Desktop MSIXVC package was found for this Store offer."));
  // Owned add-ons are optional extras: a lookup failure never blocks the game install.
  const parents = [...new Set([request.productId, ...plan.choices.filter(item => item.supported && item.kind === 'Game').map(item => item.productId)])].slice(0, 8);
  const addOns = api.getInstallAddOns ? await api.getInstallAddOns(parents).catch(() => [] as InstallAddOn[]) : [];
  if (!active()) return;
  const choice = await choose(plan, addOns);
  if (!choice || !active()) return;
  const selected = typeof choice === 'string' ? choice : choice.contentId;
  if (!plan.choices.some(item => item.supported && item.contentId === selected)) throw Error(t("Choose a supported package from this Store offer before installing."));
  const offered = new Set(addOns.map(item => item.productId));
  const chosen = typeof choice === 'string' ? [] : choice.addOns.filter(id => offered.has(id));
  return api.startInstall({ ...request, selectedContentId: selected, selectionMarket: plan.market, ...(chosen.length ? { addOns: chosen } : {}) });
}
