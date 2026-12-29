// Three accounts edit one tracked LaTeX file. Only Alex's window is on
// camera. Maya's and Sam's changes arrive through normal saves and sync.
import fs from 'node:fs';
import path from 'node:path';
import { chromium, launchRetina } from './runtime.mjs';
import { library, openPage, hand, typeText, Take, scratch, sleep, INSPECT } from './take.mjs';

const NAME = 'code-collab';
const take = new Take(scratch(INSPECT ? path.join(NAME, 'inspect') : NAME), NAME);
const WINDOW = { width: 960, height: 900 };
const PERIOD = 'The period is $T = 40.2 / 20 = 2.01$ s.';
const RESULT = String.raw` \approx 9.8\,\mathrm{m/s^2}`;
const source = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\section{Measuring gravity with a pendulum}',
  'The pendulum length was $L = 1$ m.',
  'A run of 20 swings took about forty seconds.',
  '',
  '\\subsection{Period}',
  '',
  '',
  '\\subsection{Gravitational acceleration}',
  String.raw`\[ g = \frac{4\pi^2 L}{T^2} \]`,
  '\\end{document}',
];
const expected = [...source];
expected[4] = 'A run of 20 swings took 40.2 seconds.';
expected[7] = PERIOD;
expected[10] = source[10].replace(' \\]', RESULT + ' \\]');
const fileText = expected.join('\n') + '\n';
const editor = (page) => page.locator('.docTextContent[contenteditable=true]');
const line = (page, n) => editor(page).locator('.cm-line').nth(n - 1);
const by = (page, name) => page.locator('.docDiffHunk').getByText('Edited by ' + name, { exact: true });
async function moveLeft(page, text, select = false) {
  for (let i = 0; i < text.length; i++) await page.keyboard.press(select ? 'Shift+ArrowLeft' : 'ArrowLeft');
}
const layout = () => {
  localStorage.setItem('gamma-suggest-tours', '0');
  localStorage.setItem('gamma-layout', JSON.stringify({ left: [], right: [], bottom: [] }));
};
const { server, accounts, ws } = await library({
  users: ['Alex', 'Maya', 'Sam'], shared: 'Physics lab', curated: false,
  env: { GAMMA_FOLDER_LINKS: '1', GAMMA_SHELL_SECRET: '' },
});
const [alex, maya, sam] = accounts;
let recorder, peers;
try {
  const project = path.join(server.dir, 'Pendulum');
  fs.mkdirSync(project);
  const file = path.join(project, 'main.tex');
  fs.writeFileSync(file, source.join('\n') + '\n');
  fs.writeFileSync(path.join(project, '.gammaignore'), '*\n!*.tex\n');
  const before = new Date(Date.now() - 60000);
  fs.utimesSync(file, before, before);
  const link = await alex.api('/api/folder-links', { method: 'POST',
    body: { path: project, new_folder: true, pull: true, push: 'everything' } });
  await alex.api(`/api/folder-links/${link.id}/sync?wait=1`, { method: 'POST' });
  const [tex] = (await alex.api('/api/files?q=main.tex')).files;
  const url = `${server.base}/?ws=${ws}&page=${tex.id}`;
  for (const user of accounts) await user.api('/api/prefs/file-review', { method: 'PUT', body: { value: true } });

  recorder = await launchRetina({ args: [`--window-size=${WINDOW.width},${WINDOW.height}`] });
  peers = await chromium.launch({ headless: true });
  const peer = async (user) => {
    const context = await user.context(peers, { locale: 'en-US' });
    await context.addInitScript(layout);
    return context.newPage();
  };
  const A = await openPage(recorder, alex, { uiScale: 1.3, init: layout });
  take.page = A;
  const [M, S] = await Promise.all([peer(maya), peer(sam)]);
  const errors = [];
  await Promise.all([A, M, S].map(async (page) => {
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => {
      if (r.url().includes('/api/') && r.status() >= 400) errors.push(r.status() + ' ' + new URL(r.url()).pathname);
    });
    await page.goto(url, { waitUntil: 'networkidle' });
    await editor(page).waitFor();
  }));
  const size = await A.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
  take.check('retina window', size.join() === [WINDOW.width, WINDOW.height, 2].join(), size);
  const shot = (name) => INSPECT && A.screenshot({ path: path.join(take.dir, name + '.png'), scale: 'css' });
  await A.mouse.move(500, 360);
  await A.keyboard.down('Control');
  await A.mouse.wheel(0, -100);
  await A.keyboard.up('Control');

  // The opening frame already shows one coauthor's change.
  await line(M, 5).click();
  await M.keyboard.press('End');
  await moveLeft(M, ' seconds.');
  await moveLeft(M, 'about forty', true);
  await M.keyboard.type('40.2');
  await M.keyboard.press('Control+s');
  await by(A, 'Maya').waitFor();
  await by(S, 'Maya').waitFor();
  await line(S, 8).click();
  const rest = [820, 590];
  const pointer = hand(A, rest);
  await pointer.park(...rest);
  await sleep(600);
  await shot('maya');
  if (INSPECT) take.rehearse(A);
  await take.watch(() => {
    const heads = [...document.querySelectorAll('.docDiffHunk')].map((el) => el.textContent);
    return {
      sam: heads.some((h) => h.includes('Edited by Sam')),
      three: heads.length === 3,
      saved: heads.length === 3 && !!document.querySelector('.docTextView .ec-status[data-kind=saved]'),
      accepted: heads.length === 0 && !document.querySelector('.docReviewStrip'),
    };
  });
  if (!INSPECT) await take.start(A);
  await typeText(S, PERIOD);
  await S.keyboard.press('Control+s');
  await take.until('sam', 10000);
  await shot('sam');
  await sleep(1300);
  take.mark('reach');
  await pointer.click(line(A, 11), 600, 0.4);
  await A.keyboard.press('End');
  await moveLeft(A, ' \\]');
  await pointer.glide(rest, 370);
  await typeText(A, RESULT, { ms: 90 });
  await take.until('saved', 10000);
  for (const name of ['Maya', 'Sam', 'you']) await by(A, name).waitFor();
  await shot('three');
  await take.frame('bar', '.docTextBar');
  await take.frame('last', line(A, 12));
  const open = async () => (await alex.api(`/api/ai/changes?page_id=${tex.id}`)).changes.filter((c) => c.state === 'open');
  take.check('three saved suggestions', (await open()).length === 3);
  await sleep(1100);
  const accept = A.locator('.docReviewStrip').getByRole('button', { name: 'Accept all', exact: true });
  await pointer.to(accept, 650);
  await sleep(700);
  await pointer.press();
  await take.until('accepted', 10000);
  await pointer.glide(rest, 540);
  await sleep(1700);
  take.mark('end');
  await take.stop();
  await A.screenshot({ path: path.join(take.dir, 'final.png'), scale: 'css' });

  take.check('all changes accepted', (await open()).length === 0);
  const onDisk = fs.readFileSync(file, 'utf8');
  take.check('the tracked file has all three edits', onDisk === fileText, onDisk);
  await A.reload({ waitUntil: 'networkidle' });
  for (const [name, page] of [['Alex', A], ['Maya', M], ['Sam', S]]) {
    await editor(page).waitFor();
    await page.locator('.docDiffHunk').first().waitFor({ state: 'detached' });
    const lines = await editor(page).locator('.cm-line').allTextContents();
    take.check(name + ' sees the accepted file', lines.join('\n') === fileText, lines);
  }
  take.check('no page errors or failed requests', !errors.length, errors);
  if (INSPECT) {
    console.log(take.marks, take.framing, take.checks);
    if (Object.values(take.checks).includes(false)) throw new Error('Inspection failed');
  } else await take.finish({ window: WINDOW });
} catch (error) {
  await take.fail(error);
} finally {
  await take.stop().catch(() => {});
  await recorder?.close();
  await peers?.close();
  await server.stop();
}
