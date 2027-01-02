/** A value as the source file holds it. Excel dates are ISO text. A blank cell is null. */
export type Cell = string | number | boolean | null;

export interface Row {
  /** The row number in the source: the sheet row, or the record number in a CSV file. */
  row: number;
  page: number | null;
  /** One value for each entry in `Table.columns`. */
  cells: Cell[];
  /** Why the row cannot be used: it does not line up with the header, or it is a section label or a total. Such a row always goes to quarantine. */
  problem?: string;
  /** Why the section title of the row is not certain. The row goes to quarantine only if the mapping reads a section column. */
  titleProblem?: string;
}

export interface Table {
  id: string;
  label: string;
  kind: 'sheet' | 'delimited' | 'json' | 'document' | 'image' | 'list';
  sheet: string | null;
  headerRow: number | null;
  /** True if the header row could be data. Column names are then masked in a masked request. */
  headerSuspect: boolean;
  /** Lines above the header, such as a report title. */
  titles: string[];
  columns: string[];
  /** The position of each column in the source, from zero. It is -1 for the section column. */
  columnIndexes: number[];
  /** The name of the added column that repeats the section title above each row, if the table has sections. */
  sectionColumn?: string;
  /** The columns that have no name in the file and got one from a provider. A person must check what they hold. */
  proposedNames?: string[];
  rows: Row[];
  notes: string[];
  /** Set if the values need a person's review before use. */
  review: ValueReview | null;
}

export interface ValueReview { reason: 'read-from-image' | 'read-from-list' | 'read-by-rules' | 'two-readings'; message: string }

export type ColumnType = 'string' | 'integer' | 'number' | 'boolean' | 'date' | 'datetime' | 'enum';

export interface SchemaColumn {
  name: string;
  type: ColumnType;
  required?: boolean;
  description?: string;
  /** Other names that this column has in source files. */
  aliases?: string[];
  /** For an enum, the only values allowed. For a string, known values that are not enforced. */
  values?: string[];
  /** The longest text allowed. */
  maxLength?: number;
}

export interface TableSchema {
  name: string;
  description?: string;
  columns: SchemaColumn[];
  /** Each group needs a value in at least one of its columns. */
  requireOneOf?: string[][];
  /** Repeating line items of a document. Only `extractRecords` uses these. */
  children?: ChildSchema[];
  /** Totals that must agree. Only `extractRecords` uses these. */
  checks?: TotalCheck[];
}

export interface ChildSchema extends Omit<TableSchema, 'children' | 'checks'> {
  /** The foreign key to the parent. */
  link?: { column: string; references: string };
}

export interface TotalCheck {
  equals: string;
  /** Parent columns, or `child.column` for the sum over the lines. A leading `-` reduces the sum. */
  sum: string[];
}

export type NamePart = 'given' | 'first' | 'middle' | 'last' | 'prefix' | 'suffix';
export type DateOrder = 'MDY' | 'DMY';
export interface NumberFormat {
  /** The decimal mark of the source. `,` reads `1.234,56` as 1234.56. The default is `.`, but a column of texts such as `8.099` alone is set aside without it. */
  decimal?: '.' | ',';
  /** What `56%` becomes: 56 for `number`, or 0.56 for `fraction`. Without it, a percentage is refused. */
  percent?: 'number' | 'fraction';
}

/** Texts of the source that mean "no value", such as `['sold out', 'Call for price']`. A cell with one of them counts as blank. Letter case is ignored. Each other text that does not fit sets its row aside. */
export interface NoValue { noValue?: string[] }

export type Operation =
  | { op: 'text' | 'boolean'; source: string; fillDown?: boolean } & NoValue
  | { op: 'number' | 'integer'; source: string; fillDown?: boolean } & NumberFormat & NoValue
  | { op: 'date' | 'datetime'; source: string; order?: DateOrder; fillDown?: boolean } & NoValue
  | { op: 'name'; source: string; part: NamePart; fillDown?: boolean }
  | { op: 'join'; sources: string[]; separator?: string }
  /** Adds number columns. A row with a blank in only some of them is set aside, unless `blankAsZero` is true. */
  | { op: 'sum'; sources: string[]; blankAsZero?: boolean } & NumberFormat
  | { op: 'map'; source: string; values: Record<string, string>; default?: string; fillDown?: boolean }
  | { op: 'constant'; value: string | number | boolean }
  | { op: 'skip' };

export type OperationName = Operation['op'];

export type SuggestedField = Operation & {
  confidence?: number;
  status?: 'ok' | 'review';
  why?: string;
};

export interface Mapping {
  version: 1;
  schema: string;
  /** `rules`, or the name of the provider. */
  engine: string;
  fields: Record<string, SuggestedField>;
  /** Source columns that hold data and that no field used at the time of the suggestion. Show them to the reviewer. */
  unusedColumns?: string[];
}

export interface ApprovedMapping {
  format: 'approved-mapping';
  version: 1;
  schemaFingerprint: string;
  sourceColumns: string[];
  fields: Record<string, Operation>;
  digest: string;
}

export type OutputValue = string | number | boolean | null;
export type OutputRow = Record<string, OutputValue>;

export interface CellError { column: string; value: string; reason: string }
export interface QuarantinedRow { row: number; page: number | null; errors: CellError[] }

export interface MappingResult {
  rows: OutputRow[];
  /** Where each entry in `rows` came from. */
  rowSources: { row: number; page: number | null }[];
  quarantine: QuarantinedRow[];
  stats: { total: number; converted: number; quarantined: number };
  /** True if every row was converted with an approved mapping. */
  ready: boolean;
}

export interface Limits {
  maxInputBytes: number;
  /** Bytes of Markdown. Files that give rows directly are not affected. */
  maxMarkdownBytes: number;
  /** PDF pages or slides. */
  maxPages: number;
  maxCells: number;
  maxRows: number;
  maxColumns: number;
  maxArchiveEntries: number;
  /** Total size of an Office file after decompression. */
  maxExpandedBytes: number;
  /** Total XML that is read from an Office file. */
  maxXmlBytes: number;
  /** Heap of the worker that reads the file. */
  maxMemoryMb: number;
  timeoutMs: number;
}

export type JsonSchema = Record<string, unknown>;

export interface ModelRequest {
  task: 'mapping' | 'schema' | 'read-table' | 'split' | 'extract' | 'look' | 'label';
  instructions: string;
  input: string;
  images?: { mediaType: 'image/png'; data: Uint8Array }[];
  /** The JSON Schema that the output must match. */
  responseSchema: JsonSchema;
  signal?: AbortSignal;
}

/** The tokens of one call. */
export interface TokenUsage {
  /** All input tokens. The cached and the written ones are a part of this number. */
  inputTokens: number;
  /** Input tokens that came from the cache of the service. */
  cachedInputTokens?: number;
  /** Input tokens that the service wrote to its cache. */
  cacheWriteTokens?: number;
  /** All output tokens. The reasoning tokens are a part of this number. */
  outputTokens: number;
  reasoningTokens?: number;
}

export interface UsageTotals extends Required<TokenUsage> {
  /** Every call that ended, also one that failed. */
  calls: number;
  /** Calls without a number of tokens, such as a request that failed. If this is not 0, the real number of tokens can be higher. */
  unreported: number;
}

/** The provider calls of one function. Every number is 0 if it made no call. */
export interface Usage extends UsageTotals {
  /** The same numbers for each model. */
  models: (UsageTotals & { model: string })[];
}

/** One provider call, for `onUsage`. */
export interface CallUsage {
  task: ModelRequest['task'];
  /** The name of the provider. */
  provider: string;
  /** The model that the service reported, or else the name of the provider. */
  model: string;
  /** Null if the provider gave no number of tokens. */
  tokens: TokenUsage | null;
}

export interface ModelResponse {
  /** The parsed JSON. The package validates it. */
  output: unknown;
  usage?: TokenUsage;
  /** The model that answered, if it is not the name of the provider. */
  model?: string;
}

/**
 * The only way this package reaches a model. Wrap it to log, limit or block requests.
 * If a call fails after the model did its work, put `usage` and `model` on the error, so that its tokens count.
 */
export interface ModelProvider {
  name: string;
  complete(request: ModelRequest): Promise<ModelResponse>;
}

/**
 * What a provider can see of a table.
 * - `nothing`: the provider is not called.
 * - `masked`: the schema, column names, statistics, and samples with letters and digits replaced.
 * - `raw`: the same with real sample values.
 */
export type Share = 'nothing' | 'masked' | 'raw';
