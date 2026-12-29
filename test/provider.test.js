// The settings that the built-in provider sends. No network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { openai } from '@matt-o-matic/schema-adapter/openai';

const sent = async options => {
  let body;
  const provider = openai({ apiKey: 'sk-test', ...options, fetch: async (url, request) => { body = JSON.parse(request.body); return new Response(JSON.stringify({ status: 'completed', output: [{ content: [{ type: 'output_text', text: '{}' }] }] }), { status: 200 }); } });
  await provider.complete({ task: 'suggest-mapping', instructions: 'x', input: 'y', responseSchema: { type: 'object' } });
  return body;
};

test('the built-in provider asks for high reasoning, and a caller can change or leave out this setting', async () => {
  assert.deepEqual((await sent({})).reasoning, { effort: 'high' });
  assert.deepEqual((await sent({ reasoningEffort: 'xhigh' })).reasoning, { effort: 'xhigh' });
  assert.equal('reasoning' in await sent({ reasoningEffort: '' }), false);
});
