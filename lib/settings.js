export const DEFAULTS = {
  interests: 'AI agents and LLMs, web development, personal finance, evidence-based health',
  maxChars: 1500,
  active: 'gemini',
  geminiPauseMs: 5000,
  geminiBase: 'https://generativelanguage.googleapis.com',
  ollamaBase: 'http://127.0.0.1:11434',
  geminiKey: '',
  profiles: {
    gemini: { label: 'Gemini (free)', provider: 'gemini', model: 'gemini-3.5-flash-lite' },
    ollama: { label: 'Ollama (local)', provider: 'ollama', model: 'llama3.2:3b' },
    spare: { label: 'Ollama spare', provider: 'ollama', model: 'qwen3:4b' }
  }
};

export async function loadSettings() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  const merged = { ...DEFAULTS, ...settings, profiles: {} };
  for (const id of Object.keys(DEFAULTS.profiles)) {
    merged.profiles[id] = { ...DEFAULTS.profiles[id], ...(settings.profiles?.[id] || {}) };
  }
  return merged;
}

export const saveSettings = (settings) => chrome.storage.local.set({ settings });

// Google's paid list prices, USD per 1M tokens (checked 26 Dec 2026). The free tier itself costs $0.
export function listPrice(profile, date = new Date()) {
  if (profile.provider === 'ollama') return { in: 0, out: 0 };
  const from2027 = date >= new Date('2027-01-01T00:00:00Z');
  const flash = from2027 ? { in: 1.5, out: 7.5 } : { in: 0.75, out: 3.75 };
  return {
    'gemini-3.8-flash': flash,
    'gemini-3.6-flash': flash,
    'gemini-3.5-flash-lite': { in: 0.3, out: 2.5 },
    'gemini-3.1-flash-lite': { in: 0.25, out: 1.5 }
  }[profile.model] || null;
}

export function listCost(profile, usage) {
  const p = listPrice(profile);
  return p ? (usage.in * p.in + usage.out * p.out) / 1e6 : null;
}
