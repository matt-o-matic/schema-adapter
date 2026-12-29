// The built-in provider. It uses the OpenAI Responses API with a strict response schema.
import { AdapterError } from '../errors.js';
import type { ModelProvider, ModelRequest, ModelResponse } from '../types.js';

export interface OpenAIOptions {
  /** This package never reads the key from the environment. */
  apiKey: string;
  model?: string;
  baseUrl?: string;
  /** Time for one request. The default is 10 minutes, because a model that thinks more needs more time. */
  timeoutMs?: number;
  /** How much the model thinks before it answers. The default is 'high'. Pass '' for a model that does not take this setting. */
  reasoningEffort?: string;
  /** Replaces the global fetch, for a proxy or a test. */
  fetch?: typeof fetch;
}

const base64 = (data: Uint8Array): string => Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64');

export function openai({ apiKey, model = 'gpt-6-luna', baseUrl = 'https://api.openai.com/v1', timeoutMs = 600_000, reasoningEffort = 'high', fetch: send = globalThis.fetch }: OpenAIOptions): ModelProvider {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new AdapterError('INVALID_INPUT', 'openai() needs an apiKey.');
  return {
    name: model,
    async complete({ task, instructions, input, images = [], responseSchema, signal }: ModelRequest): Promise<ModelResponse> {
      const timeout = AbortSignal.timeout(timeoutMs);
      const response = await send(`${baseUrl.replace(/\/$/, '')}/responses`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey.trim()}`, 'content-type': 'application/json' },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        body: JSON.stringify({
          model, instructions,
          store: false,
          input: [{ role: 'user', content: [{ type: 'input_text', text: input }, ...images.flatMap(({ mediaType, data }, index) => [...(images.length > 1 ? [{ type: 'input_text', text: `Image ${index + 1}:` }] : []), { type: 'input_image', detail: 'high', image_url: `data:${mediaType};base64,${base64(data)}` }])] }],
          ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
          text: { format: { type: 'json_schema', name: task.replace(/-/g, '_'), strict: true, schema: responseSchema } }
        })
      });
      const body = await response.json().catch(() => null) as any;
      // An error message from the service can quote a part of the key.
      if (!response.ok) throw new Error(`The service answered ${response.status}. ${String(body?.error?.message ?? '').replace(/sk-\S+/g, '[key]').slice(0, 500)}`.trim());
      if (body?.status !== 'completed') throw new Error(`The answer is not complete: ${body?.incomplete_details?.reason ?? body?.status ?? 'unknown'}.`);
      const parts = (body.output ?? []).flatMap((item: any) => item?.content ?? []);
      const text = parts.find((part: any) => part?.type === 'output_text')?.text;
      if (typeof text !== 'string') throw new Error(parts.some((part: any) => part?.type === 'refusal') ? 'The model refused the request.' : 'The answer has no text.');
      return { output: JSON.parse(text), ...(body.usage ? { usage: { inputTokens: body.usage.input_tokens, outputTokens: body.usage.output_tokens } } : {}) };
    }
  };
}
