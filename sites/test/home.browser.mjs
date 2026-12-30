// From sites/, after building the site and installing the frontend's Playwright:
// node --test test/home.browser.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(new URL('../../frontend/package.json', import.meta.url))('playwright');
const play = 'https://play.google.com/store/apps/details?id=com.gammapdf.gamma';
const apple = 'https://apps.apple.com/us/app/gamma-pdf-reader/id6814705181?platform=';
const asset = name => ({ name, browser_download_url: 'https://github.com/test/' + name });
const release = { tag_name: 'v1.0', html_url: 'https://github.com/test/release',
  assets: ['app.dmg', 'app.apk', 'app-amd64.deb', 'app-arm64.deb'].map(asset) };
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function home(t, platform, { touch = 0, width = 1200, latest = release, ...settings } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 800 }, userAgent: `Mozilla/5.0 (${platform})`, reducedMotion: 'reduce', ...settings });
  t.after(() => page.close());
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript(({ platform, touch }) => Object.defineProperties(navigator, {
    userAgentData: { value: { platform } }, platform: { value: platform }, maxTouchPoints: { value: touch },
  }), { platform, touch });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'site.test') {
      const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      return route.fulfill({ path: fileURLToPath(new URL('../dist/' + file, import.meta.url)) });
    }
    if (url.hostname === 'api.github.com' && latest) {
      const draft = { ...release, draft: true, body: `<a href="${play}">` };
      return route.fulfill({ json: url.pathname.endsWith('/releases') ? [draft, latest] : { stargazers_count: 101 } });
    }
    return route.abort();
  });
  await page.goto('https://site.test/');
  if (latest && settings.javaScriptEnabled !== false) await page.getByText('Latest release v1.0').first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  return page;
}

test('the primary download follows the device even after the release arrives', async t => {
  for (const [platform, touch, url] of [
    ['MacIntel', 0, apple + 'mac'], ['MacIntel', 5, apple + 'ipad'],
    ['Linux aarch64', 0, asset('app-arm64.deb').browser_download_url],
    ['Windows', 0, 'https://apps.microsoft.com/detail/9N8WGWR2J2MV'],
  ]) {
    const page = await home(t, platform, { touch });
    assert.equal(await page.locator('[data-download]').getAttribute('href'), url);
  }
});

test('only a published Play listing replaces the Android shortcut, never the APK', async t => {
  for (const latest of [null, release, { ...release, body: `<a href="${play}">Google Play</a>` }]) {
    const page = await home(t, 'Android', { width: 360, touch: 5, latest });
    assert.equal(await page.locator('[data-play]').isVisible(), !!latest?.body);
    const apk = asset('app.apk').browser_download_url;
    assert.equal(await page.locator('[data-download]').getAttribute('href'), latest?.body ? play : latest ? apk : '#android');
    assert.equal(await page.locator('[data-asset=apk]').getAttribute('href'), latest ? apk : 'https://github.com/tim4431/Gamma/releases/latest');
  }
});

test('without script the store badges, extension and full-size demos are links', async t => {
  const page = await home(t, '', { width: 320, javaScriptEnabled: false });
  assert.equal(await page.locator('#ipad .store').getAttribute('href'), apple + 'ipad');
  assert.equal(await page.locator('#macos .store').getAttribute('href'), apple + 'mac');
  assert.equal(await page.locator('#extensions a[href="/extensions/daily-arxiv/"]').count(), 1);
  const previews = page.locator('a.preview:has(img[data-clip])');
  assert.equal(await previews.count(), 4);
  for (const link of await previews.all()) {
    assert.match(await link.getAttribute('href'), /\.webp\?v=[a-f0-9]{12}$/);
    assert.match(await link.locator('img').getAttribute('src'), /-still\.webp\?v=[a-f0-9]{12}$/);
  }
});

test('Daily arXiv plays in the feed section and opens at its native aspect ratio', async t => {
  const page = await home(t, 'Android', { width: 360, hasTouch: true, reducedMotion: 'no-preference' });
  const link = page.locator('#extensions .preview');
  const image = link.locator('img');
  const clip = await link.evaluate(el => el.href);
  assert.equal(new URL(clip).pathname, '/media/demo-daily-arxiv-feed.webp');
  const response = page.waitForResponse(clip);
  await image.scrollIntoViewIfNeeded();
  assert.ok((await response).ok());
  for (const img of [image, page.locator('.viewer__image img')]) {
    const size = await img.evaluate(async el => {
      await el.decode();
      return [el.src, el.naturalWidth, el.naturalHeight, el.clientWidth, el.clientHeight];
    });
    assert.deepEqual(size.slice(0, 3), [clip, 1440, 900]);
    assert.ok(Math.abs(size[3] * 900 / 1440 - size[4]) < 1);
    if (img === image) await image.tap();
  }
});

test('reduced motion waits for Play, and Stop in the viewer survives closing it', async t => {
  const page = await home(t, 'Android', { width: 360, colorScheme: 'dark' });
  const image = page.locator('img[data-clip]').first();
  const still = await image.getAttribute('src');
  await image.scrollIntoViewIfNeeded();
  assert.equal(await image.getAttribute('src'), still);
  await page.locator('.playback').first().click();
  await image.evaluate(el => el.decode());
  assert.equal(await image.evaluate(el => el.src === el.parentElement.href), true);
  await image.click();
  await page.locator('[data-zoom]').click();
  assert.ok(await page.locator('.viewer__image').evaluate(el => el.scrollWidth > el.clientWidth));
  await page.getByRole('button', { name: 'Stop demo' }).click();
  await page.keyboard.press('Escape');
  await page.locator('.viewer').waitFor({ state: 'hidden' });
  assert.equal(await image.evaluate(el => el.src), new URL(still, page.url()).href);
});

test('demos fetch on screen, respect a motion change and recover from a missing animation', async t => {
  const page = await home(t, 'Linux', { reducedMotion: 'no-preference' });
  const demos = page.locator('.preview:has([data-clip])');
  const first = demos.first();
  const url = await first.evaluate(link => link.href);
  assert.equal(await page.evaluate(src => performance.getEntriesByName(src).length, url), 0);
  const response = page.waitForResponse(url);
  await first.scrollIntoViewIfNeeded();
  assert.ok((await response).ok());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => new URL(document.querySelector('img[data-clip]').src).pathname.endsWith('-still.webp'));
  const missing = await demos.last().evaluate(link => link.href);
  await page.route(missing, route => route.fulfill({ status: 404 }));
  await demos.last().scrollIntoViewIfNeeded();
  const failed = page.waitForResponse(missing);
  await page.locator('.playback').last().click();
  assert.equal((await failed).status(), 404);
  await page.waitForFunction(() => {
    const img = [...document.querySelectorAll('img[data-clip]')].at(-1);
    return new URL(img.src).pathname.endsWith('-still.webp') && img.complete && img.naturalWidth > 0;
  });
});
