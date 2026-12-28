// One streaming adapter per provider. Both return the same shape:
// { text, truncated, usage: {in, out}, ttftMs, totalMs }
import { SCHEMA } from './schema.js';

export class ApiError extends Error {
  constructor(message, { status = 0, retryAfterMs = 0, daily = false } = {}) {
    super(message);
    Object.assign(this, { status, retryAfterMs, daily });
  }
}

const IDLE_MS = { gemini: 60_000, ollama: 300_000 }; // a slow CPU may need minutes before the first token

// Calls onLine for every complete line. Works however the network splits the bytes.
async function readLines(body, onLine, onActivity) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    onActivity();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = done ? '' : lines.pop();
    for (const line of lines) if (line.trim()) onLine(line);
    if (done) return;
  }
}

// Combines the Stop button with a timer that restarts whenever data arrives.
function watchdog(signal, ms) {
  const ctrl = new AbortController();
  let timer;
  let timedOut = false;
  const stop = () => ctrl.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop);
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, ms);
  };
  touch();
  return {
    signal: ctrl.signal,
    touch,
    timedOut: () => timedOut,
    end: () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
  };
}

export async function callModel(profile, settings, messages, { onText = () => {}, signal, native = true, maxTokens = 500 } = {}) {
  const dog = watchdog(signal, IDLE_MS[profile.provider]);
  const started = performance.now();
  const out = { text: '', truncated: false, usage: { in: 0, out: 0 }, ttftMs: null, totalMs: 0 };
  const add = (piece) => {
    if (!piece) return;
    out.ttftMs ??= performance.now() - started;
    out.text += piece;
    onText(out.text);
  };
  try {
    const run = profile.provider === 'gemini' ? gemini : ollama;
    await run({ profile, settings, messages, native, maxTokens, dog, add, out });
  } catch (e) {
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    if (dog.timedOut()) throw new ApiError(`No data from ${profile.label} for ${IDLE_MS[profile.provider] / 1000} seconds.`);
    if (e instanceof TypeError) {
      throw new ApiError(profile.provider === 'ollama'
        ? 'Could not reach Ollama. Check that it is running, and that OLLAMA_ORIGINS is set to chrome-extension://* (then restart Ollama).'
        : 'Could not reach Gemini. Check your internet connection.');
    }
    throw e;
  } finally {
    dog.end();
  }
  out.totalMs = performance.now() - started;
  return out;
}

/* ---------- Gemini: server-sent events ---------- */

const geminiShape = new Map(); // remembers which request format each model accepted

function geminiConfig(shape, model, native, maxTokens) {
  const cfg = { maxOutputTokens: maxTokens + 1500 }; // thinking tokens count towards this limit
  if (shape.thinking) cfg.thinkingConfig = { thinkingLevel: /lite/.test(model) ? 'MINIMAL' : 'LOW' };
  if (native && shape.format === 'new') {
    cfg.responseFormat = { text: { mimeType: 'APPLICATION_JSON', schema: SCHEMA } };
  } else if (native) {
    cfg.responseMimeType = 'application/json';
    cfg.responseJsonSchema = SCHEMA;
  }
  return cfg;
}

const GEMINI_SHAPES = [
  { format: 'new', thinking: true },
  { format: 'old', thinking: true },
  { format: 'new', thinking: false },
  { format: 'old', thinking: false }
];

async function gemini({ profile, settings, messages, native, maxTokens, dog, add, out }) {
  if (!settings.geminiKey) throw new ApiError('Add your Gemini API key in Settings first.');
  const [system, ...turns] = messages;
  const url = `${settings.geminiBase}/v1beta/models/${encodeURIComponent(profile.model)}:streamGenerateContent?alt=sse`;

  let res;
  const known = geminiShape.get(profile.model);
  for (const shape of known ? [known] : GEMINI_SHAPES) {
    res = await fetch(url, {
      method: 'POST',
      signal: dog.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': settings.geminiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system.content }] },
        contents: turns.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        generationConfig: geminiConfig(shape, profile.model, native, maxTokens)
      })
    });
    if (res.ok) { if (native) geminiShape.set(profile.model, shape); break; }
    const error = await geminiError(res, profile.model);
    // Google is replacing some field names, so try the other request format on a format error only.
    if (res.status === 400 && error.formatProblem && !known && shape !== GEMINI_SHAPES.at(-1)) continue;
    throw error;
  }

  await readLines(res.body, (line) => {
    if (!line.startsWith('data:')) return;
    const event = JSON.parse(line.slice(5));
    if (event.error) throw new ApiError(`Gemini: ${event.error.message}`, { status: event.error.code });
    if (event.promptFeedback?.blockReason) throw new ApiError(`Gemini blocked this page (${event.promptFeedback.blockReason}).`, { status: 451 });
    const candidate = event.candidates?.[0];
    for (const part of candidate?.content?.parts || []) if (!part.thought) add(part.text);
    if (candidate?.finishReason === 'MAX_TOKENS') out.truncated = true;
    if (event.usageMetadata) {
      const u = event.usageMetadata;
      out.usage = { in: u.promptTokenCount || 0, out: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) };
    }
  }, dog.touch);
}

async function geminiError(res, model) {
  const body = await res.json().catch(() => ({}));
  const err = (Array.isArray(body) ? body[0] : body)?.error || {};
  const raw = err.message || res.statusText;
  if (/free tier is not available/i.test(raw)) {
    return new ApiError('Google is not offering the free tier to this project. See "Free tier unavailable" in the README, or use an Ollama model.', { status: res.status });
  }
  if (/api key/i.test(raw)) return new ApiError(`Gemini rejected the API key: ${raw}`, { status: res.status });
  if (res.status === 404) return new ApiError(`Gemini model "${model}" was not found. Check the name in Settings.`, { status: 404 });
  if (res.status === 429) {
    const delay = (err.details || []).find((d) => d.retryDelay)?.retryDelay;
    const daily = /PerDay/i.test(JSON.stringify(err.details || '')) || /per day/i.test(raw);
    return new ApiError(daily
      ? 'Gemini daily free limit reached. It resets at midnight Pacific time (12:30 or 1:30 pm in India).'
      : 'Gemini rate limit reached. Wait a minute and try again.',
    { status: 429, daily, retryAfterMs: delay ? parseFloat(delay) * 1000 + 1000 : 30_000 });
  }
  const error = new ApiError(`Gemini error ${res.status}: ${raw}`, { status: res.status, retryAfterMs: res.status >= 500 ? 15_000 : 0 });
  error.formatProblem = /unknown name|cannot find field|response_?(format|json_?schema|mime)|thinking/i.test(raw);
  return error;
}

/* ---------- Ollama: one JSON object per line ---------- */

const OLLAMA_OPTIONS = { temperature: 0, num_ctx: 4096 };
const canThink = (model) => /qwen3|deepseek|gpt-oss|gemma4/i.test(model);

async function ollama({ profile, settings, messages, native, maxTokens, dog, add, out }) {
  const body = {
    model: profile.model,
    messages,
    stream: true,
    keep_alive: '15m',
    options: { ...OLLAMA_OPTIONS, num_predict: maxTokens }
  };
  if (native) body.format = SCHEMA;
  if (canThink(profile.model)) body.think = false; // thinking is very slow on a CPU

  const res = await fetch(`${settings.ollamaBase}/api/chat`, {
    method: 'POST',
    signal: dog.signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const raw = (await res.json().catch(() => ({}))).error || res.statusText;
    if (res.status === 403) throw new ApiError('Ollama refused the extension. Set OLLAMA_ORIGINS to chrome-extension://* and restart Ollama.', { status: 403 });
    if (res.status === 404) throw new ApiError(`Ollama does not have this model. Run: ollama pull ${profile.model}`, { status: 404 });
    throw new ApiError(`Ollama error ${res.status}: ${raw}`, { status: res.status });
  }

  let finished = false;
  await readLines(res.body, (line) => {
    const event = JSON.parse(line);
    if (event.error) throw new ApiError(`Ollama: ${event.error}`);
    add(event.message?.content);
    if (event.done) {
      finished = true;
      out.truncated = event.done_reason === 'length';
      out.usage = { in: event.prompt_eval_count || 0, out: event.eval_count || 0 };
    }
  }, dog.touch);
  if (!finished) throw new ApiError('Ollama stopped before finishing the reply.');
}
