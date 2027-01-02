// Counts the tokens of every provider call. Each public function wraps its provider one time, so a
// call that fails, or whose answer cannot be used, counts like every other call.
import { AdapterError } from './errors.js';
import type { CallUsage, ModelProvider, TokenUsage, Usage, UsageTotals } from './types.js';

export type OnUsage = (call: CallUsage) => void;

const PARTS = ['cachedInputTokens', 'cacheWriteTokens', 'reasoningTokens'] as const;
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const noTotals = (): UsageTotals => ({ calls: 0, unreported: 0, inputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 });
const COUNTS = Object.keys(noTotals()) as (keyof UsageTotals)[];

/** The numbers come from outside. One that is not a count would spoil every total, so it counts as not reported. */
function tokensOf(value: unknown): TokenUsage | null {
  const given = value as TokenUsage | null | undefined;
  if (!isCount(given?.inputTokens) || !isCount(given.outputTokens)) return null;
  const tokens: TokenUsage = { inputTokens: given.inputTokens, outputTokens: given.outputTokens };
  for (const part of PARTS) if (isCount(given[part])) tokens[part] = given[part];
  return tokens;
}

function addTotals(to: UsageTotals, from: UsageTotals): void {
  for (const key of COUNTS) to[key] += from[key];
}

function totalsOf({ model, tokens }: CallUsage): Usage['models'][number] {
  return { model, ...noTotals(), calls: 1, unreported: tokens ? 0 : 1, ...tokens };
}

/** Adds the usage of several results, for example of `readDocument` and `suggestMapping` for the same file. It also adds the calls that `onUsage` got. */
export function sumUsage(...parts: (Usage | CallUsage)[]): Usage {
  const total = noTotals(), byModel = new Map<string, Usage['models'][number]>();
  for (const own of parts.flatMap(part => 'models' in part ? part.models : [totalsOf(part)])) {
    if (!byModel.has(own.model)) byModel.set(own.model, { model: own.model, ...noTotals() });
    addTotals(total, own);
    addTotals(byModel.get(own.model)!, own);
  }
  return { ...total, models: [...byModel.values()] };
}

export class Meter {
  private usage = sumUsage();
  constructor(private readonly onUsage?: OnUsage) {
    if (onUsage !== undefined && typeof onUsage !== 'function') throw new AdapterError('INVALID_INPUT', 'onUsage must be a function.');
  }

  get total(): Usage { return sumUsage(this.usage); }

  /** Takes the calls of another meter too, if one public function calls another one. */
  readonly add = (call: CallUsage): void => {
    this.usage = sumUsage(this.usage, call);
    this.onUsage?.(call);
  };

  wrap(provider: ModelProvider): ModelProvider {
    const count = (task: CallUsage['task'], source: unknown): void => {
      const { usage, model } = (source ?? {}) as { usage?: unknown; model?: unknown };
      this.add({ task, provider: provider.name, model: typeof model === 'string' && model ? model : provider.name, tokens: tokensOf(usage) });
    };
    return {
      name: provider.name,
      complete: async request => {
        let response;
        try { response = await provider.complete(request); } catch (error) { count(request.task, error); throw error; }
        count(request.task, response);
        return response;
      }
    };
  }
}
