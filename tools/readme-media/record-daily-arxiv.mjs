// Record the released extension's feed in a real Gamma tab. Seed two sample
// recommendations and serve the curated paper locally, without contacting an
// AI service, arXiv or the extension directory. See README.md for the checkout.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launchRetina } from './runtime.mjs';
import { ATOMS, INSPECT, Take, hand, library, openPage, scratch, sleep } from './take.mjs';

const name = 'daily-arxiv';
const dir = scratch('site/' + name);
const source = path.join(ROOT, 'artifacts/readme-media/arxiv-source');
const manifest = JSON.parse(fs.readFileSync(path.join(source, 'gamma.json'), 'utf8'));
if (manifest.id !== name || manifest.version !== '0.8.1') throw new Error('Expected Daily arXiv 0.8.1');
// A view-only installation. The extension's scheduled jobs and Python
// actions are unnecessary when the day and the figure are already present.
const extensions = path.join(dir, 'extensions');
const target = path.join(extensions, name);
fs.mkdirSync(target, { recursive: true });
for (const asset of ['ui.css', 'ui.js']) fs.copyFileSync(path.join(source, asset), path.join(target, asset));
fs.writeFileSync(path.join(target, 'gamma.json'), JSON.stringify({ ...manifest, actions: [] }));

const settings = { authors: ['Dolev Bluvstein', 'U. Chandni'], topics: ['optical tweezers', 'interferometry', 'graphene'],
  categories: ['quant-ph', 'cond-mat.mes-hall'], exclude: [], figures: 'ai' };
const authors = ['Dolev Bluvstein', 'Harry Levine', 'Giulia Semeghini', 'Tout T. Wang', 'Sepehr Ebadi', 'Marcin Kalinowski',
  'Alexander Keesling', 'Nishad Maskara', 'Hannes Pichler', 'Markus Greiner', 'Vladan Vuletic', 'Mikhail D. Lukin'];
const paper = {
  id: '2112.03923', title: ATOMS.title, authors, authorCount: authors.length, categories: ['quant-ph'],
  abstract: 'We use optical tweezers to move entangled pairs of neutral atoms between computing zones. By rearranging the array between operations, we can apply gates to qubits that started far apart.',
  summary: 'Optical tweezers move atoms between gates while preserving their entanglement. This lets distant qubits interact.',
  figure: { url: 'https://arxiv.org/html/2112.03923/fig1.png', label: 'Figure 1.', caption: 'Transporting entangled atoms between two zones.' },
};
const other = {
  id: '2112.03891', title: 'Quantum Hall interferometry in triangular domains of marginally twisted bilayer graphene',
  authors: ['Phanibhusan S. Mahapatra', 'Manjari Garg', 'Bhaskar Ghawri', 'Aditya Jayaraman', 'Kenji Watanabe',
    'Takashi Taniguchi', 'Arindam Ghosh', 'U. Chandni'], authorCount: 8, categories: ['cond-mat.mes-hall'],
  abstract: 'Triangular regions in twisted bilayer graphene form natural interferometers for electrons.',
};
const day = { categories: settings.categories, made: settings, scanned: 36, picks: 2, papers: [other, paper], checked: '2021-12-08T08:00:00' };
const take = new Take(dir, name);
const { server, account } = await library({ curated: false, env: { GAMMA_EXTENSIONS_DIR: extensions } });
let browser;
try {
  // Figure 1 on p. 2 of Bluvstein et al. (Nature 604, CC BY 4.0). Use the
  // same PDF as the AI demo, in a fresh library so Add actually creates a page.
  const pdf = path.join(dir, 'atoms.pdf'), figure = path.join(dir, 'atoms-figure.png');
  await server.python('-c', `
import pathlib, pymupdf, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    for item in archive.namelist():
        if not item.endswith('.pdf'):
            continue
        data = archive.read(item)
        with pymupdf.open(stream=data, filetype='pdf') as doc:
            if 'transport of entangled atom arrays' in doc[0].get_text():
                pathlib.Path(sys.argv[2]).write_bytes(data)
                doc[1].get_pixmap(matrix=pymupdf.Matrix(3, 3), clip=(38, 46, 563, 351)).save(sys.argv[3])
                break
    else:
        raise ValueError('Missing the curated atom-arrays paper')
`, path.resolve(process.env.DEMO_EXPORT || path.join(ROOT, 'artifacts/readme-media/demo.zip')), pdf, figure);
  const api = '/api/extensions/' + name;
  await account.api(api, { method: 'PUT', body: { enabled: true, settings, revision: '' } });
  const { revision, storageVersion } = await account.api(api);
  await account.api(api + '/storage', { method: 'PATCH', body: { revision, version: storageVersion, set: { '2021-12-08': day } } });
  browser = await launchRetina();
  const page = await openPage(browser, account, { uiScale: 1.1 });
  take.page = page;
  const snap = async label => {
    if (INSPECT) await page.screenshot({ path: path.join(dir, label + '.png'), scale: 'css' });
  };
  await page.route('https://arxiv.org/**', route => route.request().url() === paper.figure.url
    ? route.fulfill({ path: figure }) : route.abort());
  const sourceUrl = 'https://arxiv.org/pdf/' + paper.id;
  await page.route('**/api/resolve-pdf', route => {
    take.check('extension requested the selected paper', route.request().postDataJSON().source_url === 'https://arxiv.org/abs/' + paper.id);
    return route.fulfill({ json: { source_url: sourceUrl } });
  });
  await page.route('**/api/pdf?*', route => route.fulfill({ path: pdf, contentType: 'application/pdf' }));
  await page.goto(server.base, { waitUntil: 'networkidle' });
  await page.locator('[data-guide="header.extensions"]').click();
  await page.getByRole('menuitem', { name: manifest.name, exact: true }).click();
  await page.locator('.daFigure img.ready').waitFor({ timeout: 5000 });
  const closeChat = page.getByRole('button', { name: 'Close Chat', exact: true });
  if (await closeChat.isVisible()) await closeChat.click();
  const pointer = hand(page);
  const topic = page.locator('.daStory', { hasText: 'optical tweezers' });
  const add = page.getByRole('button', { name: 'Add to library', exact: true });
  await pointer.park(754, 355);
  await sleep(350);
  await snap('feed');
  if (INSPECT) take.rehearse(page);
  else await take.start(page);
  await sleep(1100);
  await pointer.click(topic, 800);
  await sleep(1100);
  take.check('topic filter', await page.getByRole('searchbox', { name: 'Filter papers' }).inputValue() === settings.topics[0]
    && await page.locator('.daPost').count() === 1);
  await snap('match');
  await pointer.glide([900, 480], 600);
  await page.locator('.daScroll').evaluate(el => el.scrollBy({ top: 72, behavior: 'smooth' }));
  await sleep(1000);
  take.mark('poster');
  await snap('figure');
  await sleep(1300);
  const created = page.waitForResponse(r => r.request().method() === 'POST' && r.url().includes('/api/blocks/by-doc/'));
  await pointer.click(add, 800);
  take.mark('add');
  await pointer.glide([1120, 690], 450);
  const title = page.locator('[data-page="1"] .textLayer').first();
  await title.waitFor({ timeout: 15000 });
  await sleep(700);
  take.mark('opened');
  await snap('paper');
  const block = await (await created).json();
  take.check('new page persisted', !!block.id && (await account.api('/api/blocks/' + block.id + '/subtree')).block.id === block.id);
  take.check('the selected PDF opened', (await title.textContent()).includes('entangled atom arrays'));
  await sleep(1600);
  take.mark('end');
  if (INSPECT) console.log(take.checks);
  else await take.finish({ extension: manifest.version });
} catch (error) {
  await take.fail(error);
} finally {
  await browser?.close();
  await server.stop();
}
