// The built-in provider. It uses the OpenAI Responses API with a strict response schema.
import { AdapterError } from '../errors.js';
import type { ModelProvider, ModelRequest, ModelResponse, TokenUsage } from '../types.js';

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

/** The service counts the cached, the written and the reasoning tokens as parts of the input and the output. */
function usageOf(usage: any): { usage?: TokenUsage } {
  if (typeof usage?.input_tokens !== 'number' || typeof usage.output_tokens !== 'number') return {};
  const { cached_tokens: cached, cache_write_tokens: written } = usage.input_tokens_details ?? {}, { reasoning_tokens: reasoning } = usage.output_tokens_details ?? {};
  return { usage: {
    inputTokens: usage.input_tokens, ...(typeof cached === 'number' ? { cachedInputTokens: cached } : {}), ...(typeof written === 'number' ? { cacheWriteTokens: written } : {}),
    outputTokens: usage.output_tokens, ...(typeof reasoning === 'number' ? { reasoningTokens: reasoning } : {})
  } };
}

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
      const used = { ...usageOf(body?.usage), ...(typeof body?.model === 'string' ? { model: body.model as string } : {}) };
      // The service also charges for an answer that is cut or refused.
      const failed = (message: string): Error => Object.assign(new Error(message), used);
      // An error message from the service can quote a part of the key.
      if (!response.ok) throw failed(`The service answered ${response.status}. ${String(body?.error?.message ?? '').replace(/sk-\S+/g, '[key]').slice(0, 500)}`.trim());
      if (body?.status !== 'completed') throw failed(`The answer is not complete: ${body?.incomplete_details?.reason ?? body?.status ?? 'unknown'}.`);
      const parts = (body.output ?? []).flatMap((item: any) => item?.content ?? []);
      const text = parts.find((part: any) => part?.type === 'output_text')?.text;
      if (typeof text !== 'string') throw failed(parts.some((part: any) => part?.type === 'refusal') ? 'The model refused the request.' : 'The answer has no text.');
      let output: unknown;
      try { output = JSON.parse(text); } catch { throw failed('The answer is not valid JSON.'); }
      return { output, ...used };
    }
  };
}
