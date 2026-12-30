// After the site build, exercise the directory with its actual styles and assets.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { detailPage, listPage } from '../src/pages.js';

const { chromium } = createRequire(new URL('../../frontend/package.json', import.meta.url))('playwright');
const dist = new URL('../dist/', import.meta.url);
const shell = readFileSync(new URL('extensions/_shell.html', dist), 'utf8');
const daily = {
  manifest: { name: 'Daily arXiv', version: '1.0.0', apiVersion: 2, views: [{ id: 'feed' }],
    commands: [{ title: 'Find papers' }], actions: [{ id: 'refresh', background: true, schedule: true }] },
  repository: 'https://github.com/tim4431/gamma-daily-arxiv',
  releases: [{ version: '1.0.0', apiVersion: 2, commit: 'a'.repeat(40) }],
};
const directory = listPage(shell, { official: { 'daily-arxiv': daily }, community: {} });
const detail = detailPage(shell, 'daily-arxiv', daily, 'official');

test('the marketplace shows the listing or the empty result, including at phone width', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, colorScheme, javaScriptEnabled] of [[1280, 'light', true], [390, 'dark', true], [320, 'light', false]]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme, javaScriptEnabled });
    await page.route('https://site.test/**', route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/extensions/') return route.fulfill({ contentType: 'text/html', body: directory });
      if (pathname === '/extensions/daily-arxiv/') return route.fulfill({ contentType: 'text/html', body: detail });
      return route.fulfill({ path: fileURLToPath(new URL(pathname.slice(1), dist)) });
    });
    await page.goto('https://site.test/extensions/');
    const listing = page.getByRole('link', { name: /Daily arXiv/ });
    const empty = page.locator('[data-no-results]');
    const search = page.getByRole('searchbox');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.equal(await listing.isVisible(), true);
    assert.equal(await empty.isVisible(), false);
    assert.equal(await search.isVisible(), javaScriptEnabled);
    if (javaScriptEnabled) {
      await page.keyboard.press('Control+k');
      assert.equal(await search.evaluate(el => el === document.activeElement), true);
      await search.fill('missing');
      assert.equal(await listing.isVisible(), false);
      assert.equal(await empty.isVisible(), true);
      await page.getByRole('button', { name: 'Clear search' }).click();
      assert.equal(await empty.isVisible(), false);
      for (const feature of ['tabs', 'commands', 'scheduled tasks']) {
        await search.fill(feature);
        assert.equal(await listing.isVisible(), true, feature);
      }
      await search.fill('arxiv tim4431 papers');
    }
    await listing.click();
    await page.getByRole('heading', { name: 'Daily arXiv' }).waitFor();
    await page.close();
  }
});
