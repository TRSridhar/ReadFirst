import { listCost } from './settings.js';

export const median = (list) => {
  const s = list.filter((n) => n != null).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function score(task, result) {
  const d = result.data;
  const categoryOk = !!d && task.expect.category.includes(d.category);
  const verdictOk = !!d && task.expect.verdict.includes(d.verdict);
  return { categoryOk, verdictOk, success: categoryOk && verdictOk };
}

export function summaryRow(profile, rows, total) {
  const answered = rows.filter((r) => !r.error);
  const count = (f) => rows.filter(f).length;
  const costs = answered.map((r) => listCost(profile, r.usage));
  return {
    label: profile.label,
    model: profile.model,
    done: rows.length,
    total,
    errors: rows.length - answered.length,
    success: count((r) => r.success),
    validFirst: count((r) => r.validFirst),
    valid: count((r) => r.valid),
    medianMs: median(answered.map((r) => r.totalMs)),
    medianTtftMs: median(answered.map((r) => r.ttftMs)),
    listCost: costs.includes(null) ? null : costs.reduce((a, b) => a + b, 0)
  };
}

export const secs = (ms) => (ms == null ? '-' : `${(ms / 1000).toFixed(1)} s`);
export const money = (v) => (v == null ? 'unknown' : v === 0 ? '$0' : `$${v.toFixed(4)}`);
export const rate = (n, of) => (of ? `${n}/${of} (${Math.round((100 * n) / of)}%)` : '-');

export const HEADERS = ['Model', 'Success', 'Valid JSON, first try', 'Valid JSON, after retry', 'Median latency', 'Median first token', 'Cost paid', 'Cost at list price'];

export const cells = (s) => [
  `${s.label}: ${s.model}`, rate(s.success, s.done), rate(s.validFirst, s.done), rate(s.valid, s.done),
  secs(s.medianMs), secs(s.medianTtftMs), '$0', money(s.listCost)
];

const mdRow = (list) => `| ${list.map((c) => String(c).replaceAll('|', '\\|').replaceAll('\n', ' ')).join(' | ')} |`;

export function toMarkdown(run, tasks, summaries) {
  const lines = [
    '# ReadFirst benchmark results', '',
    `- Date: ${run.startedAt}`,
    `- Task set: v${run.tasksVersion}, ${run.taskCount} tasks`,
    `- Provider-enforced schema: ${run.native ? 'on' : 'off (prompt only)'}`,
    `- Page text limit: ${run.maxChars} characters`, '',
    mdRow(HEADERS), mdRow(HEADERS.map(() => '---')), ...summaries.map((s) => mdRow(cells(s))), '',
    '**Success** means valid JSON (after at most one retry) with an accepted category and verdict. Latency includes the retry. It excludes model loading and rate-limit waits. "Cost paid" assumes Gemini\'s free tier and ignores electricity for local models.', ''
  ];
  for (const s of summaries) {
    if (s.done < s.total) lines.push(`> Incomplete: ${s.label} finished ${s.done} of ${s.total} tasks.`, '');
    if (s.errors) lines.push(`> ${s.label}: ${s.errors} task(s) failed with an API error and count as unsuccessful.`, '');
  }
  lines.push('## Every task', '', mdRow(['Task', 'Model', 'Expected', 'Got', 'Success', 'Tries', 'Latency']), mdRow(Array(7).fill('---')));
  for (const task of tasks) {
    for (const r of run.rows.filter((x) => x.task === task.id)) {
      lines.push(mdRow([
        task.id, run.models[r.profile].model,
        `${task.expect.category.join('/')} + ${task.expect.verdict.join('/')}`,
        r.data ? `${r.data.category} + ${r.data.verdict}` : r.error || 'invalid JSON',
        r.success ? 'yes' : 'no', r.attempts?.length ?? '-', secs(r.totalMs)
      ]));
    }
  }
  return `${lines.join('\n')}\n`;
}

export function toCsv(run) {
  const quote = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@]/.test(s)) s = `'${s}`; // stops spreadsheets running model text as a formula
    return `"${s.replaceAll('"', '""')}"`;
  };
  const head = ['task', 'profile', 'model', 'success', 'valid_first', 'valid_final', 'category', 'verdict', 'tries', 'first_token_ms', 'latency_ms', 'tokens_in', 'tokens_out', 'error'];
  return [head, ...run.rows.map((r) => [
    r.task, r.profile, run.models[r.profile].model, r.success, r.validFirst, r.valid, r.data?.category, r.data?.verdict,
    r.attempts?.length, r.ttftMs && Math.round(r.ttftMs), r.totalMs && Math.round(r.totalMs), r.usage?.in, r.usage?.out,
    r.error || r.attempts?.at(-1).errors.join('; ')
  ])].map((row) => row.map(quote).join(',')).join('\r\n');
}
