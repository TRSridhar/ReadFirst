// Ask -> stream -> validate -> retry once with the exact errors.
import { callModel } from './providers.js';
import { checkReply, pagePrompt, retryPrompt, systemPrompt } from './schema.js';

export async function judgePage(profile, settings, page, { interests = settings.interests, native = true, signal, onText, onStage = () => {} } = {}) {
  const messages = [
    { role: 'system', content: systemPrompt(interests) },
    { role: 'user', content: pagePrompt({ ...page, text: page.text.slice(0, settings.maxChars) }) }
  ];
  const attempts = [];
  for (let n = 1; n <= 2; n++) {
    onStage(n, attempts.at(-1)?.errors);
    const reply = await callModel(profile, settings, messages, { onText, signal, native });
    const { data, errors } = checkReply(reply.text, reply.truncated);
    attempts.push({ ...reply, errors });
    if (data || n === 2) return summarise(data, attempts);
    messages.push(
      { role: 'assistant', content: reply.text || '(empty reply)' },
      { role: 'user', content: retryPrompt(errors) }
    );
  }
}

function summarise(data, attempts) {
  const sum = (f) => attempts.reduce((t, a) => t + f(a), 0);
  return {
    data,
    attempts,
    validFirst: attempts[0].errors.length === 0,
    valid: data !== null,
    ttftMs: attempts[0].ttftMs,
    totalMs: sum((a) => a.totalMs), // includes the retry when there was one
    usage: { in: sum((a) => a.usage.in), out: sum((a) => a.usage.out) }
  };
}

// Loads an Ollama model into memory so loading time is not counted as latency.
export async function warmUp(profile, settings, interests, signal) {
  if (profile.provider !== 'ollama') return;
  await callModel(profile, settings, [
    { role: 'system', content: systemPrompt(interests) },
    { role: 'user', content: 'Ready?' }
  ], { signal, maxTokens: 1 });
}
