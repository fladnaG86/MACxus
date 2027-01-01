import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ContentList, LibraryPage, contentSelectable } from './App';
import { demoSnapshot } from '../shared/demo-data';
import type { GameContentPlan } from '../shared/types';
const plan: GameContentPlan = { gameId: 'sample', checkedAt: '', items: [
  { productId: 'OWN', title: 'Owned campaign content', access: 'owned', status: 'available', note: 'Checked again at install.', downloadBytes: 10 * 1024 ** 2 },
  { productId: 'GP', title: 'Subscription content', access: 'gamepass', status: 'installed', note: 'Runtime checks the license.' },
  { productId: 'PAID', title: 'Unlicensed expansion', status: 'unlicensed', note: 'No active license.' },
] };
it('offers generic content management on installed game details', () => {
  const data = demoSnapshot();
  expect(renderToStaticMarkup(<LibraryPage data={data} selection={{ id: data.games[0].id }} toast={() => {}} />)).toContain('Manage content');
});
it('distinguishes subscription, ownership, installation and missing licenses without hiding full titles', () => {
  const html = renderToStaticMarkup(<ContentList plan={plan} disabled={false} install={() => {}} />);
  expect(html).toContain('Owned campaign content'); expect(html).toContain('Owned'); expect(html).toContain('Game Pass'); expect(html).toContain('10.0 MiB');
  expect(html).toMatch(/Unlicensed expansion[\s\S]*?<button[^>]*disabled=""/);
  expect(html).toContain('Repair'); expect(html).toContain('License not verified');
});
it('blocks downloads while busy or after a license expires, even if files remain installed', () => {
  const html = renderToStaticMarkup(<ContentList plan={plan} disabled install={() => {}} />);
  expect(html.match(/disabled=""/g)).toHaveLength(3);
  const stale = { ...plan, items: [{ ...plan.items[1], access: undefined }] };
  expect(renderToStaticMarkup(<ContentList plan={stale} disabled={false} install={() => {}} />)).toContain('disabled=""');
});
it('offers a checkbox per licensed package and marks queued content without letting it be picked twice', () => {
  const html = renderToStaticMarkup(<ContentList plan={plan} disabled={false} install={() => {}} selected={new Set(['OWN'])} toggle={() => {}} queued={new Set(['GP'])} />);
  expect(html.match(/type="checkbox"/g)).toHaveLength(3);
  expect(html).toMatch(/aria-label="Select Owned campaign content"[^>]*checked=""/);
  expect(html).toContain('In Install Queue');
  expect(html).toMatch(/aria-label="Select Subscription content"[^>]*disabled=""/);
  expect(html).toMatch(/aria-label="Select Unlicensed expansion"[^>]*disabled=""/);
});
it('selects only licensed, verified packages that are not already queued', () => {
  expect(contentSelectable(plan.items[0])).toBe(true);
  expect(contentSelectable(plan.items[1])).toBe(true);
  expect(contentSelectable(plan.items[1], new Set(['GP']))).toBe(false);
  expect(contentSelectable(plan.items[2])).toBe(false);
});
it('renders no checkboxes without a selection handler', () => {
  expect(renderToStaticMarkup(<ContentList plan={plan} disabled={false} install={() => {}} />)).not.toContain('type="checkbox"');
});
