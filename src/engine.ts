import { sourcesOf, suggestByModel } from './ai-mapping.js';
import { DEFAULT_LIMITS } from './limits.js';
import { requireTable, type RunOptions } from './mapping.js';
import { runTask } from './pool.js';
import { resolveShare } from './provider.js';
import { requireSchema } from './schema.js';
import type { ColumnProfile } from './profile.js';
import type { Mapping, ModelProvider, Share, Table, TableSchema, Usage } from './types.js';
import { Meter, type OnUsage } from './usage.js';

export interface SuggestOptions extends RunOptions {
  schema: TableSchema;
  table: Table;
  /** Without a provider, local rules make the suggestion and nothing leaves the process. */
  provider?: ModelProvider;
  /** What the provider can see. The default is `masked`. */
  share?: Share;
  /** Gets the tokens of each provider call when it ends, also if this function throws later. It must not throw. */
  onUsage?: OnUsage;
}

const run = <T>(task: string, input: unknown, { timeoutMs, maxMemoryMb, signal }: RunOptions): Promise<T> =>
  runTask<T>(task, input, { timeoutMs: timeoutMs ?? DEFAULT_LIMITS.timeoutMs, maxMemoryMb: maxMemoryMb ?? DEFAULT_LIMITS.maxMemoryMb, signal });

/** A provider can name a column "Price" that holds quantities. The name is a guess, so a person looks at each field that reads it. */
function doubtProposals(table: Table, fields: Mapping['fields']): void {
  for (const field of Object.values(fields)) {
    const names = sourcesOf(field).filter(source => table.proposedNames?.includes(source));
    if (names.length) Object.assign(field, { status: 'review', confidence: Math.min(field.confidence ?? 0, 0.6), why: `${field.why ?? ''} The file has no name for the column ${names.map(name => JSON.stringify(name)).join(' and ')}. A provider proposed it.`.trim() });
  }
}

/** Suggests how to fill each schema column from the table. A person reviews the result. */
export async function suggestMapping({ schema, table, provider, share, onUsage, ...options }: SuggestOptions): Promise<Mapping & { usage: Usage }> {
  requireSchema(schema);
  requireTable(table);
  const sees = resolveShare(provider, share);
  const meter = new Meter(onUsage);
  const { mapping, profiles } = await run<{ mapping: Mapping; profiles: ColumnProfile[] }>('suggest', { schema, table }, options);
  const suggested = provider && sees !== 'nothing' ? await suggestByModel(schema, table, profiles, mapping, { provider: meter.wrap(provider), share: sees, signal: options.signal }) : mapping;
  doubtProposals(table, suggested.fields);
  const used = new Set(Object.values(suggested.fields).flatMap(sourcesOf));
  return { ...suggested, unusedColumns: profiles.filter(profile => profile.filled && !used.has(profile.label)).map(profile => profile.label), usage: meter.total };
}

/** Orders tables by how well their columns match the schema. The best match is first. */
export async function rankTables(schema: TableSchema, tables: Table[], options: RunOptions = {}): Promise<{ table: Table; score: number }[]> {
  requireSchema(schema);
  tables.forEach(requireTable);
  const ranked = [];
  for (const table of tables) {
    const { mapping } = await run<{ mapping: Mapping }>('suggest', { schema, table: { ...table, rows: table.rows.slice(0, 1000) } }, options);
    const total = Object.values(mapping.fields).reduce((sum, field) => sum + (field.confidence ?? 0), 0);
    ranked.push({ table, score: Math.round((total / schema.columns.length) * 100) / 100 });
  }
  return ranked.sort((a, b) => b.score - a.score);
}
