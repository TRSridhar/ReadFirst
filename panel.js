import { loadSettings, saveSettings, listCost } from './lib/settings.js';
import { judgePage } from './lib/engine.js';
import { money, secs } from './lib/stats.js';

const $ = (id) => document.getElementById(id);
let settings = await loadSettings();
let controller = null;

function status(text, cls = '') { $('status').textContent = text; $('status').className = cls; }

function drawModels() {
  $('model').replaceChildren(...Object.entries(settings.profiles).map(([id, p]) => new Option(`${p.label}: ${p.model}`, id)));
  $('model').value = settings.active;
  privacyNote();
}
function privacyNote() {
  $('privacy').textContent = settings.profiles[settings.active].provider === 'ollama'
    ? 'Private: the page text stays on this computer.'
    : 'Page text goes to Google, which may use free-tier data to improve its products. Use Ollama for private pages.';
}
drawModels();

$('model').onchange = async () => {
  settings = await loadSettings();
  settings.active = $('model').value;
  await saveSettings(settings);
  privacyNote();
};
chrome.storage.onChanged.addListener(async (changes) => {
  if (changes.settings && !controller) { settings = await loadSettings(); drawModels(); }
});

// Runs inside the web page.
function extractPage() {
  const root = ['article', 'main', '[role=main]']
    .map((s) => document.querySelector(s))
    .find((el) => el && el.innerText.trim().length > 400) || document.body;
  const paragraphs = [...root.querySelectorAll('h1, h2, h3, p, li, blockquote')]
    .filter((el) => el.offsetParent !== null && !el.closest('nav, footer, aside, header nav'))
    .map((el) => el.innerText.trim())
    .filter((t) => t.length > 30);
  const joined = [...new Set(paragraphs)].join('\n');
  const text = joined.length > 300 ? joined : root.innerText.trim();
  return { title: document.title, site: location.hostname, words: text.split(/\s+/).filter(Boolean).length, text };
}

async function readPage() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) throw new Error('No open page found.');
  let injected;
  try {
    [injected] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: extractPage });
  } catch {
    const e = new Error('ReadFirst has no access to this tab yet. Click the ReadFirst icon in the toolbar while on this page, then try again. Chrome\'s own pages and the Web Store can\'t be read.');
    e.access = true;
    throw e;
  }
  const page = injected?.result;
  if (!page || page.text.length < 80) throw new Error('This page has too little readable text. PDFs and videos are not supported.');
  return page;
}

$('go').onclick = async () => {
  $('go').disabled = true; // before any await, so a double-click can't start two checks
  settings = await loadSettings();
  const profile = settings.profiles[settings.active];
  controller = new AbortController();
  $('stop').hidden = false; $('allow').hidden = true;
  $('result').hidden = true; $('live').hidden = true; $('raw').textContent = ''; $('numbers').textContent = '';

  const started = Date.now();
  let stage = 'Reading page';
  const tick = () => status(`${stage}... ${Math.round((Date.now() - started) / 1000)} s`);
  tick();
  const timer = setInterval(tick, 1000);
  try {
    const page = await readPage();
    const result = await judgePage(profile, settings, page, {
      signal: controller.signal,
      onStage: (n, errors) => {
        stage = n === 1 ? `${profile.label} is reading` : `Reply failed the check (${errors[0]}). Retrying once`;
        $('live').hidden = false;
        $('raw').textContent = '';
        tick();
      },
      onText: (text) => {
        if (!/writing$/.test(stage)) { stage = `${profile.label} is writing`; tick(); }
        $('raw').textContent = text;
        $('raw').scrollTop = $('raw').scrollHeight;
      }
    });
    show(profile, result);
  } catch (e) {
    if (e.name === 'AbortError') status('Stopped.');
    else { status(e.message, 'bad'); $('allow').hidden = !e.access; }
  } finally {
    clearInterval(timer);
    controller = null;
    $('go').disabled = false; $('stop').hidden = true;
  }
};
$('stop').onclick = () => controller?.abort();

$('allow').onclick = async () => {
  const ok = await chrome.permissions.request({ origins: ['http://*/*', 'https://*/*'] });
  if (ok) { $('allow').hidden = true; status('Allowed. Click "Check this page" again.', 'ok'); }
};

function show(profile, r) {
  $('numbers').textContent = `First token ${secs(r.ttftMs)} · total ${secs(r.totalMs)} · ${r.usage.in} tokens in, ${r.usage.out} out · list price ${money(listCost(profile, r.usage))}`;
  if (!r.valid) {
    status(`The reply was still invalid after one retry: ${r.attempts[1].errors.join('; ')}`, 'bad');
    return;
  }
  status(r.validFirst ? 'Valid JSON on the first try.' : `Valid JSON after one retry. First error: ${r.attempts[0].errors[0]}`, r.validFirst ? 'ok' : 'warn');
  const d = r.data;
  $('verdict').textContent = { read: 'Read it', skim: 'Skim it', skip: 'Skip it' }[d.verdict];
  $('verdict').className = `verdict ${d.verdict}`;
  $('meta').textContent = `${d.category} · about ${d.minutes} min`;
  $('reason').textContent = d.reason;
  $('points').replaceChildren(...d.keyPoints.map((t) => Object.assign(document.createElement('li'), { textContent: t })));
  $('result').hidden = false;
}
