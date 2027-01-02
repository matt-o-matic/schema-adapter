// The review page. Each screen has one task. All text from files goes in as text, never as HTML.
const screen = document.getElementById('screen');
const message = document.getElementById('message');
const busy = document.getElementById('busy');
const usageBox = document.getElementById('usage');
const STEPS = ['Schema source', 'Schema', 'File', 'Mapping', 'Result'];
const TYPES = ['string', 'integer', 'number', 'boolean', 'date', 'datetime', 'enum'];
const app = { model: null, proposal: null, schemas: [], schema: null, table: null, file: null };

function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name in node && name !== 'list') node[name] = value;
    else if (value !== undefined && value !== false) node.setAttribute(name, value);
  }
  node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false).map(child => child instanceof Node ? child : String(child)));
  return node;
}

function show(step, title, ...content) {
  message.hidden = true;
  document.getElementById('steps').replaceChildren(...STEPS.map((name, index) => el('li', index === step ? { 'aria-current': 'step' } : {}, name)));
  screen.replaceChildren(el('h1', {}, title), ...content.flat().filter(Boolean));
  screen.focus();
  scrollTo(0, 0);
}

async function call(name, body, query = {}) {
  const isFile = body instanceof Blob;
  const response = await fetch(`/api/${name}?${new URLSearchParams(query)}`, { method: 'POST', headers: { 'x-schema-adapter': '1' }, body: isFile ? body : JSON.stringify({ ...body, opened: app.openId }) });
  const result = await response.json().catch(() => ({ message: 'The page lost its connection. Start it again in the terminal.' }));
  if (!response.ok) throw new Error(result.message);
  // The answers belong to the file that this page opened last.
  if (result.opened) app.openId = result.opened;
  return result;
}

const TASKS = { read: 'Reading pages', split: 'Finding records', extract: 'Reading records' };
async function run(text, work) {
  message.hidden = true;
  busy.textContent = text;
  busy.hidden = false;
  const locked = [...screen.querySelectorAll('button, input, select')].filter(node => !node.disabled);
  locked.forEach(node => { node.disabled = true; });
  const timer = setInterval(async () => {
    const { progress, usage } = await call('state').catch(() => ({}));
    showUsage(usage);
    if (progress) busy.textContent = `${TASKS[progress.stage]}: ${progress.done} of ${progress.total}`;
  }, 1000);
  try { await work(); } catch (error) { message.textContent = error.message; message.hidden = false; } finally {
    clearInterval(timer);
    await call('state').then(({ usage }) => showUsage(usage), () => {});
    busy.hidden = true;
    locked.forEach(node => { node.disabled = false; });
  }
}

const options = (values, current) => values.map(value => { const [id, label] = Array.isArray(value) ? value : [value, value]; return el('option', { value: id, selected: id === current }, label); });
const select = (values, current, onchange, label) => el('select', { onchange: event => onchange(event.target.value), 'aria-label': label }, options(values, current));
const grid = (heads, rows, label) => el('div', { class: 'scroll', tabIndex: 0, role: 'region', 'aria-label': label }, el('table', {}, el('thead', {}, el('tr', {}, heads.map(head => el('th', { scope: 'col' }, head)))), el('tbody', {}, rows)));
const cell = value => value === null || value === undefined ? el('td', { class: 'quiet' }, 'blank') : el('td', {}, String(value));
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

const USAGE = [['calls', 'Calls'], ['inputTokens', 'Input'], ['cachedInputTokens', 'Input from the cache'], ['cacheWriteTokens', 'Input written to the cache'], ['outputTokens', 'Output'], ['reasoningTokens', 'Output for reasoning']];
/** The tokens since the page was started in the terminal. The line itself stays, so it keeps the focus of the keyboard. */
function showUsage(usage) {
  if (!usage?.calls) return;
  const number = value => value.toLocaleString('en-US');
  const heads = usage.unreported ? [...USAGE, ['unreported', 'Calls without numbers']] : USAGE;
  usageBox.hidden = false;
  const [line, details] = usageBox.children;
  line.textContent = `Tokens used: ${number(usage.inputTokens)} input, ${number(usage.outputTokens)} output, in ${plural(usage.calls, 'model call')}`;
  details.replaceChildren(grid(['Model', ...heads.map(([, name]) => name)], usage.models.map(item => el('tr', {}, el('td', {}, item.model), heads.map(([key]) => el('td', {}, number(item[key]))))), 'Tokens for each model'));
}

function save(name, value) {
  const link = el('a', { href: URL.createObjectURL(new Blob([`${JSON.stringify(value, null, 2)}\n`], { type: 'application/json' })), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

const consentBox = text => app.model ? el('label', { class: 'inline' }, el('input', { type: 'checkbox', id: 'send' }), text) : null;
const shareBox = () => app.model ? el('label', {}, `What ${app.model} can see`, el('select', { id: 'share' }, options([['masked', 'Column names and masked samples'], ['raw', 'Column names and real samples'], ['nothing', 'Nothing. Use local rules only']], 'masked'))) : null;
const isImage = name => /\.(?:png|jpe?g|webp)$/i.test(name);
const imageHint = () => app.model ? `To read a table in an image, agree to send it to ${app.model}.` : 'A table in an image needs a model. Stop the page and start it with --ai openai.';
const chosen = id => document.getElementById(id);

// 1. Schema source
function sourceScreen() {
  const file = el('input', { type: 'file', id: 'file', accept: '.xlsx,.xlsm,.csv,.tsv,.sql,.ddl,.json,.docx,.pdf,.html,.md,.png,.jpg,.jpeg' });
  show(0, 'Choose a file that shows your target table',
    el('p', { class: 'quiet' }, 'Use a workbook with sample data, a data dictionary, SQL CREATE TABLE statements, a JSON Schema, or a saved schema.'),
    el('label', {}, 'File', file), shareBox(), consentBox(`Send images and scanned pages to ${app.model}`),
    el('div', { class: 'actions' }, el('button', { class: 'main', onclick: () => run('Reading the file', async () => {
      if (!file.files[0]) throw new Error('Choose a file first.');
      if (isImage(file.files[0].name) && !chosen('send')?.checked) throw new Error(imageHint());
      app.proposal = await call('propose', file.files[0], { name: file.files[0].name, share: chosen('share')?.value ?? 'nothing', send: Boolean(chosen('send')?.checked) });
      schemaScreen();
    }) }, 'Propose a schema')));
}

// 2. Schema
function columnRows(table, redraw, parent) {
  return table.columns.map((column, index) => el('tr', {},
    el('td', {}, el('input', { value: column.name, 'aria-label': `Name of column ${index + 1}`, onchange: event => { rename(table, column, event.target.value.trim(), parent); redraw(); } })),
    el('td', {}, select(TYPES, column.type, value => { column.type = value; if (value === 'enum' && !column.values?.length) column.values = []; }, `Type of ${column.name}`)),
    el('td', {}, el('input', { type: 'checkbox', checked: Boolean(column.required), 'aria-label': `${column.name} is required`, onchange: event => { if (event.target.checked) column.required = true; else delete column.required; } })),
    el('td', {}, el('input', { value: column.values?.join(', ') ?? '', 'aria-label': `Allowed values of ${column.name}`, onchange: event => { const values = event.target.value.split(',').map(item => item.trim()).filter(Boolean); if (values.length) column.values = values; else delete column.values; } })),
    el('td', { class: column.confidence < 0.7 ? 'warn' : '' }, `${Math.round(column.confidence * 100)}%${column.confidence < 0.7 ? ', check' : ''}`),
    el('td', { class: 'wide quiet' }, column.evidence),
    el('td', {}, el('button', { onclick: () => { table.columns.splice(index, 1); changeUses(table, column.name, null, parent); app.proposal.questions = app.proposal.questions.filter(item => item.table !== table.name || item.column !== column.name); redraw(); }, 'aria-label': `Remove ${column.name}` }, 'Remove'))));
}

function rename(table, column, name, parent) {
  const old = column.name;
  column.name = name;
  for (const question of app.proposal.questions) if (question.table === table.name && question.column === old) question.column = name;
  changeUses(table, old, name, parent);
}

/** Changes the rules that name a column. With null, the column is gone, and a rule that needs it goes too. */
function changeUses(table, old, name, parent) {
  if (table.requireOneOf) table.requireOneOf = table.requireOneOf.map(group => group.flatMap(item => item !== old ? [item] : name === null ? [] : [name])).filter(group => group.length);
  for (const child of table.children ?? []) if (child.link?.references === old) { if (name === null) delete child.link; else child.link.references = name; }
  if (table.link?.column === old && name !== null) table.link.column = name;
  const owner = parent ?? table;
  const [from, to] = [old, name].map(item => parent && item !== null ? `${table.name}.${item}` : item);
  const same = item => item.replace(/^-/, '') === from;
  if (owner.checks && name === null) owner.checks = owner.checks.filter(check => !same(check.equals) && !check.sum.some(same));
  else for (const check of owner.checks ?? []) { if (check.equals === from) check.equals = to; check.sum = check.sum.map(item => same(item) ? `${item.startsWith('-') ? '-' : ''}${to}` : item); }
}

function schemaScreen() {
  const { proposal } = app;
  const heads = ['Column', 'Type', 'Required', 'Allowed values', 'Confidence', 'Where it comes from', ''];
  const settled = new Set();
  const open = el('span', { class: 'quiet', id: 'open' });
  const accept = el('button', { class: 'main', onclick: () => run('Checking the schema', async () => {
    app.schemas = await call('accept', { proposal: { ...proposal, questions: proposal.questions.filter(item => !settled.has(item.id)) } });
    app.schema = app.schemas[0];
    fileScreen();
  }) }, 'Accept schema');
  const update = () => { const left = proposal.questions.filter(item => !settled.has(item.id)).length; accept.disabled = left > 0; open.textContent = left ? `${plural(left, 'question')} to settle` : ''; };
  show(1, 'Check the proposed schema',
    proposal.warnings.map(text => el('p', { class: 'warn' }, text)),
    proposal.questions.length ? [el('h2', {}, 'Questions'), el('p', { class: 'quiet' }, 'Correct the schema if necessary, then mark each question as settled.'), el('ul', { class: 'plain' }, proposal.questions.map(item => el('li', {}, el('label', { class: 'inline' }, el('input', { type: 'checkbox', onchange: event => { settled[event.target.checked ? 'add' : 'delete'](item.id); update(); } }), `${[item.table, item.column].filter(Boolean).join('.')}: ${item.text}`))))] : null,
    proposal.tables.flatMap(table => [
      el('h2', {}, table.name), grid(heads, columnRows(table, schemaScreen), `Columns of ${table.name}`),
      ...(table.children ?? []).flatMap(child => [el('h2', {}, `${child.name}, the lines of ${table.name}`), grid(heads, columnRows(child, schemaScreen, table), `Columns of ${child.name}`)])
    ]),
    proposal.leftOut.length ? el('details', {}, el('summary', {}, `${plural(proposal.leftOut.length, 'column')} left out`), el('ul', {}, proposal.leftOut.map(item => el('li', {}, `${item.table}.${item.column}: ${item.reason}`)))) : null,
    el('div', { class: 'actions' }, accept, el('button', { onclick: sourceScreen }, 'Back'), open));
  update();
}

// 3. File
function fileScreen() {
  const { schema } = app;
  const lines = Boolean(schema.children?.length);
  const file = el('input', { type: 'file', id: 'file' });
  const blocked = lines && !app.model;
  show(2, lines ? 'Choose a receipt, quote or invoice' : 'Choose a file to convert',
    app.schemas.length > 1 ? el('label', {}, 'Target table', select(app.schemas.map(item => item.name), schema.name, value => { app.schema = app.schemas.find(item => item.name === value); fileScreen(); })) : null,
    el('label', {}, 'File', file),
    lines ? null : shareBox(), consentBox(lines ? `Send the text and the pages of this file to ${app.model}` : `Send images and scanned pages to ${app.model}`),
    lines && app.model ? el('label', {}, 'Dates such as 03/04/2026', el('select', { id: 'order' }, options([['', 'Ask me'], ['MDY', 'Month first'], ['DMY', 'Day first']], ''))) : null,
    blocked ? el('p', { class: 'warn' }, 'This schema has lines, so it needs a model. Stop the page and start it with --ai openai.') : null,
    el('div', { class: 'actions' }, el('button', { class: 'main', disabled: blocked, onclick: () => run('Reading the file', async () => {
      const picked = file.files[0];
      if (!picked) throw new Error('Choose a file first.');
      app.file = picked.name;
      app.share = chosen('share')?.value;
      const send = Boolean(chosen('send')?.checked);
      if (lines) {
        if (!send) throw new Error(`To read this file, agree to send it to ${app.model}.`);
        const order = chosen('order').value;
        await call('open', picked, { name: picked.name, read: false });
        return recordsScreen(await call('extract', { schema, sendDocument: send, assume: order ? { dateOrder: order } : {} }));
      }
      const opened = await call('open', picked, { name: picked.name, send });
      if (!opened.tables.length) throw new Error(isImage(picked.name) && !send ? imageHint() : opened.reason);
      const [best] = await call('rank', { schema });
      app.opened = opened;
      await suggest(best);
    }) }, lines ? 'Read the file' : 'Suggest a mapping'),
    el('button', { onclick: () => app.proposal ? schemaScreen() : sourceScreen() }, 'Back'),
    el('button', { onclick: () => save(`${schema.name}.json`, schema) }, 'Download schema')));
}

async function suggest(id) {
  app.table = app.opened.tables.find(table => table.id === id);
  app.mapping = await call('suggest', { schema: app.schema, table: id, share: app.share });
  app.checked = new Set();
  mappingScreen();
}

// 4. Mapping
const VALUE_OPS = { string: 'text', enum: 'text', number: 'number', integer: 'integer', boolean: 'boolean', date: 'date', datetime: 'datetime' };
function mappingScreen() {
  const { schema, table, mapping, checked } = app;
  const count = el('span', { class: 'quiet' });
  const waiting = () => schema.columns.filter(({ name }) => mapping.fields[name].status === 'review' && !checked.has(name));
  const next = el('button', { class: 'main', onclick: () => run('Converting the rows', async () => {
    const input = { schema, table: table.id, mapping, reviewed: schema.columns.map(column => column.name) };
    if (table.review) return valuesScreen(input, await call('preview', input));
    resultScreen(await call('convert', input));
  }) }, 'Approve and convert');
  const update = () => { const left = waiting().length; next.disabled = left > 0; count.textContent = left ? `${plural(left, 'column')} to check` : ''; };
  const rows = schema.columns.map(column => {
    const field = mapping.fields[column.name];
    const change = value => { mapping.fields[column.name] = { ...value, status: 'review', why: 'You changed this.' }; checked.add(column.name); mappingScreen(); };
    const plain = ['text', 'number', 'integer', 'boolean', 'date', 'datetime', 'name'].includes(field.op);
    const special = !plain && field.op !== 'skip';
    const source = select([['', 'Leave blank'], ...(special ? [['*', field.op === 'constant' ? `Always "${field.value}"` : field.op === 'join' ? field.sources.join(' + ') : field.op === 'sum' ? `Sum of ${field.sources.join(' + ')}` : `${field.source}, with replaced values`]] : []), ...table.columns.map((label, index) => [`c${index}`, label])],
      special ? '*' : plain ? `c${table.columns.indexOf(field.source)}` : '', value => { if (value !== '*') change(value === '' ? { op: 'skip' } : { op: VALUE_OPS[column.type], source: table.columns[Number(value.slice(1))] }); }, `Source of ${column.name}`);
    const extra = field.op === 'date' || field.op === 'datetime' ? select([['', 'Clear dates only'], ['MDY', 'Month first'], ['DMY', 'Day first']], field.order ?? '', value => { const { order: _, ...rest } = field; change(value ? { ...rest, order: value } : rest); }, `Date order of ${column.name}`)
      : field.op === 'name' || (field.op === 'text' && /name|prefix|suffix|title|given|first|middle|last|family/i.test(column.name)) ? select([['', 'Complete value'], ['given', 'Given names'], ['first', 'First name'], ['middle', 'Middle name'], ['last', 'Last name'], ['prefix', 'Title, such as Dr.'], ['suffix', 'Suffix, such as Jr.']], field.part ?? '', value => change(value ? { op: 'name', source: field.source, part: value } : { op: 'text', source: field.source }), `Part for ${column.name}`)
      : field.op === 'sum' ? select([['', 'Set aside rows with a blank'], ['zero', 'Count a blank as 0']], field.blankAsZero ? 'zero' : '', value => { const { blankAsZero: _, ...rest } = field; change(value ? { ...rest, blankAsZero: true } : rest); }, `Blank cells in ${column.name}`) : null;
    const at = plain ? table.columns.indexOf(field.source) : -1;
    return el('tr', {},
      el('td', {}, column.name, column.required ? el('span', { class: 'quiet' }, ' (required)') : null), el('td', {}, el('div', { class: 'pair' }, source, extra)),
      el('td', { class: 'quiet' }, at < 0 ? '' : table.sample.map(row => row[at]).filter(value => value !== null).slice(0, 3).join(', ')),
      el('td', { class: 'wide quiet' }, field.why ?? ''),
      el('td', {}, field.status === 'review' ? el('label', { class: 'inline' }, el('input', { type: 'checkbox', checked: checked.has(column.name), onchange: event => { checked[event.target.checked ? 'add' : 'delete'](column.name); update(); } }), 'Checked') : ''));
  });
  const { tables, warnings, skipped } = app.opened;
  show(3, `Check the mapping to ${schema.name}`,
    tables.length > 1 ? el('label', {}, 'Table in the file', select(tables.map(item => [item.id, `${item.label} (${plural(item.count, 'row')})`]), table.id, value => run('Reading the table', () => suggest(value)))) : null,
    table.headerSuspect ? el('p', { class: 'warn' }, 'The first row of this table can be data and not column names. Compare the names with the file.') : null,
    [...warnings, ...(table.notes ?? []), ...skipped.map(item => `${item.label}: ${item.reason}`)].map(text => el('p', { class: 'warn' }, text)),
    grid(['Target', 'Source', 'Samples', 'Reason', ''], rows, 'Mapping'),
    mapping.unusedColumns?.length ? el('p', { class: 'quiet' }, `Not used when the mapping was suggested: ${mapping.unusedColumns.join(', ')}`) : null,
    el('div', { class: 'actions' }, next, el('button', { onclick: fileScreen }, 'Back'), count));
  update();
}

const rowGrid = (columns, rows, label) => grid(columns, rows.map(row => el('tr', {}, columns.map(name => cell(row[name])))), label);
const quarantineView = (items, shown = 100) => items.length ? [el('h2', {}, 'Rows set aside'), grid(['Row', 'Reason'], items.slice(0, shown).map(item => el('tr', {}, el('td', {}, item.page ? `Page ${item.page}, ${item.row}` : item.row), el('td', { class: 'wide' }, item.errors.map(error => `${error.column}: ${error.reason}`).join(' ')))), 'Rows set aside'), items.length > shown ? el('p', { class: 'quiet' }, `The first ${shown} rows. The download has all of them.`) : null] : [];

function valuesScreen(input, preview) {
  show(4, 'Compare the values with the original', [app.table.review.message, ...app.table.notes].map(text => el('p', { class: 'warn' }, text)), rowGrid(app.schema.columns.map(column => column.name), preview.rows, 'Rows'), quarantineView(preview.quarantine, Infinity),
    el('div', { class: 'actions' }, el('button', { class: 'main', onclick: () => run('Converting the rows', async () => resultScreen(await call('convert', { ...input, valuesReviewed: true }))) }, 'Confirm values'), el('button', { onclick: mappingScreen }, 'Back')));
}

// 5. Result
function resultScreen({ approved, result }) {
  const { converted, total, quarantined } = result.stats;
  show(4, `${converted} of ${plural(total, 'row')} converted`,
    quarantined ? el('p', { class: 'warn' }, `${plural(quarantined, 'row')} set aside. Correct the file or the mapping.`) : null,
    result.rows.length ? rowGrid(app.schema.columns.map(column => column.name), result.rows.slice(0, 100), 'Rows') : null,
    result.rows.length > 100 ? el('p', { class: 'quiet' }, 'The first 100 rows. The download has all of them.') : null, quarantineView(result.quarantine),
    el('div', { class: 'actions' }, el('button', { class: 'main', onclick: () => save('rows.json', result) }, 'Download rows'), el('button', { onclick: () => save('mapping.json', approved) }, 'Download mapping'), el('button', { onclick: mappingScreen }, 'Back'), el('button', { onclick: fileScreen }, 'Convert another file')));
}

function recordsScreen(result) {
  const ready = result.records.filter(record => record.ready).length;
  show(4, `${plural(result.records.length, 'record')} found`,
    el('p', { class: ready === result.records.length && result.ready ? 'quiet' : 'warn' }, `${ready} complete, ${result.records.length - ready} to check.`),
    result.failed.map(part => el('p', { class: 'bad' }, `Pages ${part.pages.join(', ')} were not read: ${part.message}`)),
    result.pages.filter(page => !page.records?.length && page.role !== 'blank').map(page => el('p', { class: 'warn' }, `Page ${page.page} is not part of a record (${page.role}).`)),
    result.records.flatMap((record, index) => [
      el('h2', {}, `Record ${index + 1}, page ${record.pages.join(', ')}`),
      record.review.length ? el('ul', { class: 'warn' }, record.review.map(item => el('li', {}, `${item.path || 'Record'}: ${item.message}${item.candidate ? ` The model read: ${item.candidate}` : ''}`))) : null,
      grid(['Field', 'Value', 'Printed on'], app.schema.columns.map(({ name }) => el('tr', {}, el('td', {}, name), cell(record.data[name]), el('td', { class: 'wide quiet' }, record.sources[name] ? `Page ${record.sources[name].page}: ${record.sources[name].text ?? ''}` : ''))), `Record ${index + 1}`),
      ...app.schema.children.filter(child => record.children[child.name]?.length).map(child => rowGrid(child.columns.map(column => column.name), record.children[child.name], `${child.name} of record ${index + 1}`))
    ]),
    el('div', { class: 'actions' }, el('button', { class: 'main', onclick: () => save('records.json', result) }, 'Download records'), el('button', { onclick: fileScreen }, 'Read another file')));
}

call('state').then(({ model, usage }) => { app.model = model; showUsage(usage); sourceScreen(); }, error => { message.textContent = error.message; message.hidden = false; });
