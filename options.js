import { DEFAULTS, loadSettings, saveSettings } from './lib/settings.js';
import { judgePage } from './lib/engine.js';
import { secs } from './lib/stats.js';

const $ = (id) => document.getElementById(id);
const initial = await loadSettings();
for (const id of ['interests', 'geminiKey', 'maxChars', 'geminiPauseMs']) $(id).value = initial[id];
for (const id of Object.keys(initial.profiles)) $(id).value = initial.profiles[id].model;

const number = (id) => {
  const el = $(id);
  const n = Math.round(Number(el.value));
  const value = el.value.trim() === '' || Number.isNaN(n) ? DEFAULTS[id] : Math.min(Number(el.max), Math.max(Number(el.min), n));
  el.value = value;
  return value;
};

async function save() {
  const s = await loadSettings();
  s.interests = $('interests').value.trim() || DEFAULTS.interests;
  s.geminiKey = $('geminiKey').value.trim();
  s.maxChars = number('maxChars');
  s.geminiPauseMs = number('geminiPauseMs');
  for (const id of Object.keys(s.profiles)) s.profiles[id].model = $(id).value.trim() || DEFAULTS.profiles[id].model;
  await saveSettings(s);
  return s;
}

$('save').onclick = async () => {
  await save();
  $('saved').textContent = 'Saved.';
  $('saved').className = 'ok';
  setTimeout(() => { $('saved').textContent = ''; }, 3000);
};

const SAMPLE = {
  title: 'How LLM agents use tools', site: 'example.com', words: 600,
  text: 'An LLM agent runs in a loop. The model picks a tool, the program runs it, and the result goes back to the model. Limiting the number of steps keeps costs under control, and checking each tool result catches most errors.'
};

for (const button of document.querySelectorAll('[data-test]')) {
  button.onclick = async () => {
    const id = button.dataset.test;
    const out = $(`${id}-result`);
    const s = await save();
    button.disabled = true;
    out.className = '';
    out.textContent = s.profiles[id].provider === 'ollama' ? 'Testing. The first call loads the model, so allow a few minutes...' : 'Testing...';
    try {
      const r = await judgePage(s.profiles[id], s, SAMPLE);
      out.className = r.valid ? 'ok' : 'bad';
      out.textContent = r.valid ? `Works. Valid JSON in ${secs(r.totalMs)}.` : `Connected, but the JSON was invalid: ${r.attempts.at(-1).errors[0]}`;
    } catch (e) {
      out.className = 'bad';
      out.textContent = e.message;
    } finally {
      button.disabled = false;
    }
  };
}
