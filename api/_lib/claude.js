// One Claude client for every endpoint, plus the server-side agent loop.
import Anthropic from '@anthropic-ai/sdk';

const RAW_KEY = process.env.ANTHROPIC_API_KEY || '';
// Tolerate copy-paste mistakes: spaces, line breaks, quotes, or "ANTHROPIC_API_KEY=" pasted into the value.
export const KEY = RAW_KEY.trim().replace(/^ANTHROPIC_API_KEY\s*=\s*/i, '').replace(/^["'`]+|["'`]+$/g, '').trim();
export const keyHint = () => '(key in Vercel starts with "' + KEY.slice(0, 10) + '…", ' + KEY.length + ' characters)';
const WS = (process.env.ANTHROPIC_WORKSPACE_ID || '').trim();
export const client = new Anthropic({ apiKey: KEY || 'missing', ...(WS ? { defaultHeaders: { 'anthropic-workspace-id': WS } } : {}) });
export { Anthropic };

// Same call the chat uses: Opus with the server-side fallback, or Haiku for quick turns.
export function createMessage(params, quick) {
  return quick
    ? client.messages.create(params)
    : client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
}

// The agent loop, on the server: Claude picks tools, the server runs them and hands back the results,
// until Claude is done or maxSteps is reached. Works with the app closed.
//   tools: [{ name, description, input_schema, run: async input => result }]
//   extraTools: server tools that Anthropic runs itself (e.g. web_search)
export async function runAgent({ system, prompt, tools = [], extraTools = [], maxSteps = 8, effort = 'low', model = 'claude-opus-5-5' }) {
  const byName = new Map(tools.map(t => [t.name, t]));
  const defs = tools.map(({ name, description, input_schema }) => ({ name, description, input_schema }));
  const messages = [{ role: 'user', content: prompt }];
  const calls = [];
  let text = '';
  for (let step = 0; step < maxSteps; step++) {
    const msg = await createMessage({
      model, max_tokens: 8000, system, messages,
      tools: [...defs, ...extraTools],
      output_config: { effort }
    }, false);
    const content = Array.isArray(msg.content) ? msg.content : [];
    messages.push({ role: 'assistant', content });
    const t = content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
    if (t) text = t;
    if (msg.stop_reason === 'pause_turn') continue;
    if (msg.stop_reason !== 'tool_use') break;
    const uses = content.filter(b => b.type === 'tool_use');
    if (!uses.length) break;
    const results = [];
    for (const u of uses) {
      const tool = byName.get(u.name);
      let out, isError = false;
      try {
        if (!tool) throw new Error('Unknown tool');
        out = await tool.run(u.input || {});
      } catch (e) { out = String((e && e.message) || e); isError = true; }
      calls.push({ tool: u.name, input: u.input, ok: !isError });
      results.push({ type: 'tool_result', tool_use_id: u.id, ...(isError ? { is_error: true } : {}), content: JSON.stringify(out === undefined ? { ok: true } : out).slice(0, 20000) });
    }
    messages.push({ role: 'user', content: results });
  }
  return { text, calls };
}
