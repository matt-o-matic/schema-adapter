// The one place that calls a provider. It checks consent options before the call and the
// shape of the answer after it. It does not retry.
import { AdapterError, throwIfAborted } from './errors.js';
import { hasOnlyKnownWords, hideOtherWords, normalizeName, readsLikeColumnName } from './names.js';
import type { JsonSchema, ModelProvider, ModelRequest, ModelResponse, Share } from './types.js';

export function requireProvider(provider: unknown): asserts provider is ModelProvider {
  const value = provider as ModelProvider | undefined;
  if (!value || typeof value.complete !== 'function' || typeof value.name !== 'string' || !value.name) throw new AdapterError('INVALID_INPUT', 'A provider needs a name and a complete(request) function.');
}

export function resolveShare(provider: ModelProvider | undefined, share: Share | undefined): Share {
  if (share !== undefined && !['nothing', 'masked', 'raw'].includes(share)) throw new AdapterError('INVALID_INPUT', "Use 'nothing', 'masked' or 'raw' for share.");
  if (!provider) return 'nothing';
  requireProvider(provider);
  return share ?? 'masked';
}

/** Checks a value against the part of JSON Schema that this package uses. Returns the first problem. */
export function checkShape(value: unknown, schema: JsonSchema, path = '$'): string | null {
  const types = ([] as unknown[]).concat(schema.type ?? []);
  const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  const fits = types.some(type => type === actual || (type === 'integer' && Number.isInteger(value)));
  if (types.length && !fits) return `${path} is ${actual} and not ${types.join(' or ')}`;
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return `${path} is not one of the allowed values`;
  if (actual === 'number' && !Number.isFinite(value)) return `${path} is not a finite number`;
  if (Array.isArray(value) && schema.items) {
    for (const [index, item] of value.entries()) {
      const problem = checkShape(item, schema.items as JsonSchema, `${path}[${index}]`);
      if (problem) return problem;
    }
  }
  if (actual === 'object' && schema.properties) {
    const properties = schema.properties as Record<string, JsonSchema>;
    for (const name of Object.keys(value as object)) if (!Object.hasOwn(properties, name)) return `${path} has an unknown property`;
    for (const name of schema.required as string[] ?? []) if (!Object.hasOwn(value as object, name)) return `${path}.${name} is missing`;
    for (const [name, item] of Object.entries(value as object)) {
      const problem = checkShape(item, properties[name]!, `${path}.${name}`);
      if (problem) return problem;
    }
  }
  return null;
}

/** An object schema in the strict form that model services accept: every property is required. */
export const object = (properties: Record<string, JsonSchema>): JsonSchema => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
export const listOf = (items: JsonSchema): JsonSchema => ({ type: 'array', items });

/** Stops waiting on cancellation, even if the provider does not. */
function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(signal.reason);
    work.catch(() => {}); // a late failure has nobody left to tell
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    return undefined;
  });
}

export async function ask<T>(provider: ModelProvider, request: ModelRequest): Promise<{ output: T; usage: ModelResponse['usage'] }> {
  throwIfAborted(request.signal);
  let response: ModelResponse;
  try {
    response = await untilAborted(provider.complete(request), request.signal);
  } catch (cause) {
    throwIfAborted(request.signal);
    throw new AdapterError('PROVIDER_FAILED', `The provider "${provider.name}" failed. ${cause instanceof Error ? cause.message : ''}`.trim(), { cause });
  }
  throwIfAborted(request.signal);
  const problem = checkShape(response?.output, request.responseSchema);
  if (problem) throw new AdapterError('PROVIDER_INVALID_RESPONSE', `The provider "${provider.name}" returned a response with the wrong shape: ${problem}.`);
  return { output: response.output as T, usage: response.usage };
}

/** Keeps the shape of a value and hides its content, in every script. */
export function maskValue(value: string): string {
  return value.normalize('NFC').replace(/\p{Lu}/gu, 'A').replace(/\p{N}/gu, '9').replace(/[\p{L}\p{M}]/gu, letter => letter === 'A' ? 'A' : 'a').replace(/[^\x20-\x7e]/gu, '?');
}

/**
 * The column name that a masked request can show. The name of an added section column comes from a
 * title between the rows, so it can hold a value such as a customer. It goes out only if its words
 * are common column words or stand in the schema or the header.
 */
export function maskedLabel(label: string, sectionColumn: string | undefined, others: string[]): string {
  return label !== sectionColumn || hasOnlyKnownWords(label, new Set(others.flatMap(name => normalizeName(name).split(' ')))) ? label : 'Section';
}

/** "Main board Footprint" next to "Main board Value" is "Footprint": the shared words are the title of a group of columns. */
function withoutGroup(label: string, index: number, labels: string[]): string {
  const words = label.split(' ');
  const shared = [labels[index - 1], labels[index + 1]].map(other => {
    const others = other?.split(' ') ?? [];
    let same = 0;
    while (same < words.length - 1 && words[same] === others[same]) same += 1;
    return same;
  });
  return words.slice(Math.max(...shared)).join(' ');
}

/**
 * The column names that a masked request can show if the header row could be data. If most of the
 * names read like names of columns, their common words go out and the rest is masked. Else all of it is masked.
 */
export function maskedHeader(labels: string[], schemaNames: string[]): string[] {
  const known = new Set(schemaNames.flatMap(name => normalizeName(name).split(' ')));
  const words = labels.map(withoutGroup).filter(label => /\p{L}/u.test(label));
  const names = words.filter(label => readsLikeColumnName(label) || hasOnlyKnownWords(label.replace(/\p{N}+/gu, ' '), known));
  const isHeader = names.length >= 3 && names.length * 2 >= words.length;
  return labels.map(label => isHeader ? hideOtherWords(label, known, maskValue) : maskValue(label));
}
