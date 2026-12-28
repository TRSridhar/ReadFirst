import { loadSettings } from './lib/settings.js';
import { judgePage, warmUp } from './lib/engine.js';
import { HEADERS, cells, score, secs, summaryRow, toCsv, toMarkdown } from './lib/stats.js';

const $ = (id) => document.getElementById(id);
const el = (tag, text, cls = '') => Object.assign(document.createElement(tag), { textContent: text, className: cls });
const taskSet = await (await fetch('tasks.json')).json();
let settings = await loadSettings();
let { bench: run = null } = await chrome.storage.local.get('bench');
let controller = null;

$('about').textContent = `Task set v${taskSet.version}: ${taskSet.tasks.length} short articles with accepted answers, all judged for the same sample reader. Progress is saved after each task, so you can stop and resume.`;
$('limit').max = taskSet.tasks.length;
$('limit').value = taskSet.tasks.length;
for (const [id, p] of Object.entries(settings.profiles)) {
  const label = el('label', '', 'check');
  const box = Object.assign(document.createElement('input'), { type: 'checkbox', value: id, checked: id !== 'spare' });
  label.append(box, `${p.label}: ${p.model}`);
  $('models').append(label);
}
if (run && run.tasksVersion !== taskSet.version) run = null;

const tasksIn = (r) => taskSet.tasks.slice(0, r.taskCount);
const isDone = (r, profile, task) => r.rows.some((x) => x.profile === profile && x.task === task);
const total = (r) => Object.keys(r.models).length * r.taskCount;
const unfinished = (r) => r && r.rows.length < total(r);

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(new DOMException('Stopped', 'AbortError'));
  const stop = () => { clearTimeout(timer); reject(new DOMException('Stopped', 'AbortError')); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
  signal.addEventListener('abort', stop, { once: true });
});

function draw() {
  $('resume').hidden = !!controller || !unfinished(run);
  $('results').hidden = !run?.rows.length;
  if (!run) return;
  $('bar').max = total(run);
  $('bar').value = run.rows.length;

  const head = document.createElement('tr');
  head.append(...HEADERS.map((h) => el('th', h)));
  $('summary').replaceChildren(head, ...summaries().map((s) => {
    const tr = document.createElement('tr');
    tr.append(...cells(s).map((c) => el('td', c)));
    if (s.done < s.total) tr.firstChild.append(el('div', `${s.done} of ${s.total} tasks done`, 'muted'));
    return tr;
  }));

  const dhead = document.createElement('tr');
  dhead.append(...['Task', 'Model', 'Expected', 'Got', 'Result', 'Latency'].map((h) => el('th', h)));
  $('detail').replaceChildren(dhead, ...tasksIn(run).flatMap((t) => run.rows.filter((r) => r.task === t.id).map((r) => {
    const tr = document.createElement('tr');
    const outcome = r.error ? 'API error' : !r.valid ? 'invalid JSON' : r.success ? 'success' : 'wrong answer';
    tr.append(
      el('td', t.title), el('td', run.models[r.profile].model),
      el('td', `${t.expect.category.join(' or ')}, ${t.expect.verdict.join(' or ')}`),
      el('td', r.data ? `${r.data.category}, ${r.data.verdict}` : r.error || r.attempts.at(-1).errors[0]),
      el('td', outcome + (r.attempts?.length === 2 ? ' (retried)' : ''), r.success ? 'ok' : 'bad'),
      el('td', secs(r.totalMs))
    );
    return tr;
  })));
}

const summaries = () => Object.entries(run.models).map(([id, p]) => summaryRow(p, run.rows.filter((r) => r.profile === id), run.taskCount));

// Rate limits and server errors wait and repeat. They are not the validation retry, and the wait is not latency.
async function judgeWithWaits(profile, cfg, task, signal) {
  for (let tries = 0; ; tries++) {
    try {
      return await judgePage(profile, cfg, task, {
        interests: taskSet.interests, native: run.native, signal,
        onText: (t) => { $('raw').textContent = t; }
      });
    } catch (e) {
      if (!e.retryAfterMs || e.daily || tries === 3) throw e;
      $('status').textContent = `${e.message} Waiting ${Math.round(e.retryAfterMs / 1000)} s...`;
      await sleep(e.retryAfterMs, signal);
    }
  }
}

async function execute() {
  if (controller) return;
  controller = new AbortController();
  const { signal } = controller;
  settings = await loadSettings();
  const cfg = { ...settings, maxChars: run.maxChars };
  $('run').disabled = true; $('stop').hidden = false; $('now').hidden = false;
  chrome.power.requestKeepAwake('system');
  draw();
  let ending = 'Finished.';
  try {
    for (const [id, profile] of Object.entries(run.models)) {
      const todo = tasksIn(run).filter((t) => !isDone(run, id, t.id));
      if (!todo.length) continue;
      if (profile.provider === 'ollama') {
        $('status').textContent = `Loading ${profile.model}. This is not counted as latency...`;
        await warmUp(profile, cfg, taskSet.interests, signal);
      }
      for (const [i, task] of todo.entries()) {
        const name = `${profile.model}: ${task.title}`;
        $('raw').textContent = '';
        $('status').textContent = name;
        let row;
        try {
          const r = await judgeWithWaits(profile, cfg, task, signal);
          row = { ...r, ...score(task, r) };
        } catch (e) {
          // Problems that would hit every task stop the run, so it can be fixed and resumed.
          if (e.name === 'AbortError' || e.daily || !e.status || [400, 401, 403, 404, 429].includes(e.status)) throw e;
          row = { error: e.message, success: false, valid: false, validFirst: false };
        }
        run.rows.push({ profile: id, task: task.id, ...row });
        await chrome.storage.local.set({ bench: run });
        draw();
        if (profile.provider === 'gemini' && i < todo.length - 1) await sleep(settings.geminiPauseMs, signal);
      }
    }
  } catch (e) {
    ending = e.name === 'AbortError' ? 'Stopped. Click Resume to continue.' : `${e.message} Finished tasks are saved. Fix this, then click Resume.`;
  } finally {
    chrome.power.releaseKeepAwake();
    controller = null;
    $('run').disabled = false; $('stop').hidden = true;
    $('status').textContent = ending;
    draw();
  }
}

$('run').onclick = async () => {
  const chosen = [...$('models').querySelectorAll('input:checked')].map((b) => b.value);
  $('now').hidden = false;
  if (!chosen.length) { $('status').textContent = 'Tick at least one model.'; return; }
  if (run?.rows.length && !confirmReplace()) return;
  $('run').disabled = true;
  settings = await loadSettings();
  run = {
    startedAt: new Date().toISOString(),
    tasksVersion: taskSet.version,
    taskCount: Math.min(taskSet.tasks.length, Math.max(1, Math.round(Number($('limit').value)) || taskSet.tasks.length)),
    native: $('native').checked,
    maxChars: settings.maxChars,
    models: Object.fromEntries(chosen.map((id) => [id, settings.profiles[id]])),
    rows: []
  };
  await chrome.storage.local.set({ bench: run });
  resetConfirm();
  execute();
};

// A second click confirms, so a finished run isn't lost by accident.
let armed = false;
function confirmReplace() {
  if (armed) return true;
  armed = true;
  $('run').textContent = 'Replace saved results?';
  $('status').textContent = 'This replaces the results below. Download them first if you need them, then click again.';
  setTimeout(resetConfirm, 8000);
  return false;
}
function resetConfirm() { armed = false; $('run').textContent = 'Run benchmark'; }

$('resume').onclick = execute;
$('stop').onclick = () => controller?.abort();

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
$('md').onclick = () => download('RESULTS.md', toMarkdown(run, tasksIn(run), summaries()), 'text/markdown');
$('csv').onclick = () => download('results.csv', toCsv(run), 'text/csv');
$('json').onclick = () => download('results.json', JSON.stringify(run, null, 2), 'application/json');

draw();
