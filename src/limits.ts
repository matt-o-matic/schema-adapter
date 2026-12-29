import { AdapterError } from './errors.js';
import type { Limits } from './types.js';

export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  maxInputBytes: 25 * 1024 * 1024,
  maxMarkdownBytes: 4 * 1024 * 1024,
  maxPages: 200,
  maxCells: 5_000_000,
  maxRows: 200_000,
  maxColumns: 512,
  maxArchiveEntries: 4096,
  maxExpandedBytes: 512 * 1024 * 1024,
  maxXmlBytes: 400 * 1024 * 1024,
  maxMemoryMb: 2048,
  timeoutMs: 60_000
});

export function resolveLimits(overrides: Partial<Limits> = {}): Limits {
  const limits = { ...DEFAULT_LIMITS };
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) continue;
    if (!Object.hasOwn(DEFAULT_LIMITS, name) || !Number.isSafeInteger(value) || value <= 0) throw new AdapterError('INVALID_LIMIT', `The limit "${name}" is unknown or is not a positive whole number.`);
    limits[name as keyof Limits] = value;
  }
  return limits;
}
