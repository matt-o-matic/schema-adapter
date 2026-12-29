import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { acceptProposal, applyMapping, approveMapping, proposeSchema, readDocument, suggestMapping, validateSchema } from '@matt-o-matic/schema-adapter';
import { workbook } from './helpers.js';

const bytes = (content, fileName) => ({ bytes: new TextEncoder().encode(content), fileName });
const columns = table => Object.fromEntries(table.columns.map(({ evidence, confidence, name, ...rest }) => [name, rest]));
const accept = proposal => acceptProposal(proposal, { acceptOpenQuestions: true });

test('SQL Server, PostgreSQL and MySQL definitions', async () => {
  const server = await proposeSchema({ sql: `
    SET ANSI_NULLS ON
    GO
    CREATE TABLE [dbo].[Member List](
      [Id] [int] IDENTITY(1,1) NOT NULL,
      [Member No] [nvarchar](20) NOT NULL, -- keep leading zeros
      [Joined] [datetime2](7) NULL,
      [Active] [bit] NOT NULL CONSTRAINT [DF_a] DEFAULT ((1)),
      [Fee] [decimal](10, 2) NULL,
      [Age] AS (datediff(year,[Joined],getdate())),
      [Photo] [varbinary](max) NULL,
      CONSTRAINT [PK] PRIMARY KEY CLUSTERED ([Id] ASC)
    ) ON [PRIMARY]` });
  assert.deepEqual([server.source, server.tables[0].name, server.questions], ['sql', 'Member List', []]);
  assert.deepEqual(columns(server.tables[0]), {
    'Member No': { type: 'string', required: true, maxLength: 20, description: 'keep leading zeros' }, Joined: { type: 'datetime' }, Active: { type: 'boolean' }, Fee: { type: 'number' }
  });
  assert.deepEqual(server.leftOut.map(item => item.column), ['Id', 'Age', 'Photo']);

  const postgres = await proposeSchema(bytes(`
    CREATE TYPE mood AS ENUM ('sad', 'it''s ok');
    CREATE TABLE public.person (
      id uuid DEFAULT gen_random_uuid() PRIMARY KEY, code character varying(8) NOT NULL, feeling mood,
      state text CHECK (state IN ('open', 'closed')), kind text, amount numeric(12,2) NOT NULL DEFAULT 0, count numeric(9), born date, tags text[],
      created_at timestamp with time zone DEFAULT now() NOT NULL, odd weird_type, UNIQUE (code), CHECK (kind = ANY (ARRAY['a'::text, 'b'::text]))
    );
    COMMENT ON TABLE public.person IS 'People; all of them';
    COMMENT ON COLUMN public.person.born IS 'Birth date';`, 'schema.sql'));
  const person = columns(postgres.tables[0]);
  assert.equal(postgres.tables[0].description, 'People; all of them');
  assert.deepEqual([person.code, person.feeling, person.state, person.kind], [{ type: 'string', maxLength: 8, required: true }, { type: 'enum', values: ['sad', "it's ok"] }, { type: 'enum', values: ['open', 'closed'] }, { type: 'enum', values: ['a', 'b'] }]);
  assert.deepEqual([person.amount, person.count.type, person.born], [{ type: 'number' }, 'integer', { type: 'date', description: 'Birth date' }]);
  assert.deepEqual(postgres.leftOut.map(item => item.column), ['id', 'created_at']);
  assert.deepEqual(postgres.questions.map(item => item.column), ['tags', 'odd']);

  const mysql = await proposeSchema({ sql: "CREATE TABLE IF NOT EXISTS `t` (`id` bigint unsigned NOT NULL AUTO_INCREMENT, `size` enum('S','M') DEFAULT 'S' COMMENT 'Shirt size', `ok` tinyint(1) NOT NULL, `n` int(11) NOT NULL, `key` varchar(5), PRIMARY KEY (`id`), KEY `x` (`n`)) ENGINE=InnoDB;" });
  assert.deepEqual(columns(mysql.tables[0]), { size: { type: 'enum', values: ['S', 'M'], description: 'Shirt size' }, ok: { type: 'boolean', required: true }, n: { type: 'integer', required: true }, key: { type: 'string', maxLength: 5 } });
  for (const sql of ['SELECT 1', 'CREATE TABLE t (a int', "CREATE TABLE t (a varchar(5) DEFAULT 'x)", 'CREATE TABLE t (id serial)', 'CREATE VIEW v AS SELECT 1']) await assert.rejects(proposeSchema({ sql }), { code: 'INVALID_DEFINITION' }, sql);
});

test('a foreign key makes line items a child, and other tables stay separate', async () => {
  const proposal = await proposeSchema({ sql: `
    CREATE TABLE products (sku varchar(9) PRIMARY KEY, title text);
    CREATE TABLE invoices (id serial PRIMARY KEY, invoice_number varchar(30) NOT NULL, vendor text NOT NULL, total numeric(12,2) NOT NULL);
    CREATE TABLE invoice_lines (id serial PRIMARY KEY, invoice_id int NOT NULL REFERENCES invoices(id), sku varchar(9) REFERENCES products(sku), description text NOT NULL, amount numeric(12,2));
    CREATE TABLE payments (id serial, invoice_id int, paid numeric(9,2));
    ALTER TABLE ONLY payments ADD CONSTRAINT fk FOREIGN KEY (invoice_id) REFERENCES invoices(id);` });
  assert.deepEqual(proposal.tables.map(table => table.name), ['products', 'invoices', 'payments']);
  const [child] = proposal.tables[1].children;
  assert.deepEqual([child.name, child.link, child.columns.map(column => column.name)], ['invoice_lines', { column: 'invoice_id', references: 'id' }, ['sku', 'description', 'amount']]);
  assert.match(proposal.questions[0].text, /line items/);
  assert.throws(() => acceptProposal(proposal), { code: 'OPEN_QUESTIONS' });
  proposal.questions = [];
  const schemas = acceptProposal(proposal);
  assert.deepEqual(schemas.flatMap(validateSchema), []);
  assert.equal('evidence' in schemas[1].children[0].columns[0], false);
});

test('JSON Schema, with references, nested lists and nullable types', async () => {
  const proposal = await proposeSchema({ definition: {
    $schema: 'https://json-schema.org/draft/2020-12/schema', title: 'order', type: 'object', required: ['number', 'when'],
    properties: { number: { type: 'string', maxLength: 10 }, when: { $ref: '#/$defs/day' }, state: { enum: ['a', 'b', null] }, total: { anyOf: [{ type: 'number' }, { type: 'null' }] }, ship: { type: 'object', properties: {} }, tags: { type: 'array', items: { type: 'string' } }, mixed: { type: ['string', 'number'] }, lines: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, qty: { type: 'integer' } } } } },
    $defs: { day: { type: 'string', format: 'date' } }
  } });
  assert.deepEqual(columns(proposal.tables[0]), { number: { type: 'string', maxLength: 10, required: true }, when: { type: 'date', required: true }, state: { type: 'enum', values: ['a', 'b'] }, total: { type: 'number' }, mixed: { type: 'string' } });
  assert.deepEqual([proposal.tables[0].children[0].name, proposal.leftOut.map(item => item.column), proposal.questions.map(item => item.column)], ['lines', ['ship', 'tags'], ['mixed']]);
  await assert.rejects(proposeSchema({ definition: { type: 'object', properties: { a: { $ref: 'http://x/y' } } } }), { code: 'INVALID_DEFINITION' });
  await assert.rejects(proposeSchema({ definition: { type: 'object', properties: { a: { $ref: '#/properties/a' } } } }), { code: 'INVALID_DEFINITION' });
  await assert.rejects(proposeSchema({ definition: [1] }), { code: 'INVALID_DEFINITION' });
  const own = { name: 'x', columns: [{ name: 'a', type: 'string', aliases: ['A 1'] }], requireOneOf: [['a']] };
  assert.deepEqual(acceptProposal(await proposeSchema({ definition: own })), [own]);
});

const people = [['Emp #', 'Name', 'Hired', 'Rate', 'Active', 'Region', 'Empty']];
for (let index = 1; index <= 40; index++) people.push([String(index).padStart(5, '0'), `Person ${String.fromCharCode(65 + index % 26)}`, `2026-01-${String(index % 28 + 1).padStart(2, '0')}`, 10 + index / 4, index % 2 ? 'Y' : 'N', index % 3 ? 'East' : 'West', null]);

test('a data workbook goes from proposal to converted rows', async () => {
  const file = { bytes: workbook({ Members: people }), fileName: 'members.xlsx' };
  const proposal = await proposeSchema(file);
  const [table] = proposal.tables;
  assert.deepEqual([proposal.source, proposal.engine, table.name], ['workbook', 'rules', 'members']);
  const found = columns(table);
  assert.deepEqual([found.emp_number, found.hired.type, found.rate.type, found.active.type, found.region], [{ type: 'string', required: true, aliases: ['Emp #'] }, 'date', 'number', 'boolean', { type: 'enum', values: ['East', 'West'], required: true, aliases: ['Region'] }]);
  assert.match(table.columns[0].evidence, /40 of 40 rows filled.*leading zeros/);
  assert.deepEqual([proposal.leftOut[0].column, proposal.questions.map(item => item.column)], ['Empty', ['region']]);
  table.columns.find(column => column.name === 'region').values.push('North');
  proposal.questions = [];
  const [schema] = acceptProposal(proposal);
  const [source] = (await readDocument(file)).tables;
  const mapping = await suggestMapping({ schema, table: source });
  assert.ok(Object.values(mapping.fields).every(field => field.status === 'ok'), JSON.stringify(mapping.fields));
  const { rows, ready } = await applyMapping({ schema, table: source, approved: approveMapping({ schema, table: source, mapping, reviewed: Object.keys(mapping.fields) }) });
  assert.deepEqual([rows.length, ready, rows[0].emp_number], [40, true, '00001']);
});

const dictionary = [['Table', 'Field Name', 'Data Type', 'Required', 'Description', 'Allowed Values'], ['staff', 'emp_id', 'varchar(5)', 'Yes', 'Keep zeros', null], [null, 'region', 'Dropdown', 'No', null, 'East; West'], [null, 'rate', 'Whole number', 'Yes', null, null], ['sites', 'site_code', 'Text', 'X', null, null], [null, 'opened', 'Date', null, null, null]];

test('a data dictionary gives one table for each group, and data that disagrees gives a question', async () => {
  const alone = await proposeSchema({ bytes: workbook({ Dictionary: dictionary }), fileName: 'spec.xlsx' });
  assert.deepEqual(alone.tables.map(table => [table.name, table.columns.length]), [['staff', 3], ['sites', 2]]);
  assert.deepEqual(columns(alone.tables[0]), { emp_id: { type: 'string', maxLength: 5, required: true, description: 'Keep zeros' }, region: { type: 'enum', values: ['East', 'West'] }, rate: { type: 'integer', required: true } });
  assert.deepEqual([alone.tables[1].columns[0].required, alone.questions], [true, []]);
  const data = [['Emp ID', 'Region', 'Rate'], ...people.slice(1).map(row => [row[0], row[5] === 'West' ? 'Wst' : 'East', row[3]])];
  const both = await proposeSchema({ bytes: workbook({ Dictionary: dictionary.slice(0, 4), Data: data }), fileName: 'spec.xlsx' });
  assert.deepEqual([both.tables.length, both.questions.map(item => item.column)], [1, ['region', 'rate']]);
  assert.match(both.questions[0].text, /Wst/);
});

test('a sheet of headers and a sheet of lines are linked by the key they share', async () => {
  const quotes = [['Quote Number', 'Customer', 'Total'], ...Array.from({ length: 6 }, (_, i) => [`Q-${i}`, `Customer ${i}`, 10.5 * i])];
  const items = [['Quote Number', 'Description', 'Amount'], ...Array.from({ length: 12 }, (_, i) => [`Q-${i % 6}`, `Item ${i}`, 5.25])];
  const proposal = await proposeSchema({ bytes: workbook({ Quotes: quotes, 'Quote Items': items }), fileName: 'quotes.xlsx' });
  assert.equal(proposal.tables.length, 1);
  assert.deepEqual([proposal.tables[0].children[0].name, proposal.tables[0].children[0].link], ['quote_items', { column: 'quote_number', references: 'quote_number' }]);
  assert.deepEqual(accept(proposal).flatMap(validateSchema), []);
});

const spy = columns => { const requests = []; return { name: 'fake', requests, async complete(request) { requests.push(request); return { output: { columns: columns.map(entry => ({ name: null, description: null, type: null, question: null, ...entry })) } }; } }; };

test('a provider can rename, describe and ask, and cannot go against the data', async () => {
  const provider = spy([
    { table: 't1', column: 'c1', name: 'Employee Number', description: 'The number on the badge.', type: 'integer' }, { table: 't1', column: 'c4', type: 'integer', question: 'Is this per hour?' },
    { table: 't1', column: 'c2', name: 'hired' }, { table: 't1', column: 'c9', name: 'extra' }, { table: 't7', column: 'c1', name: 'x' }
  ]);
  const proposal = await proposeSchema({ bytes: workbook({ Members: people }), fileName: 'members.xlsx' }, { provider });
  const names = proposal.tables[0].columns.map(column => column.name);
  assert.deepEqual([names, proposal.engine], [['employee_number', 'name', 'hired', 'rate', 'active', 'region'], 'fake']);
  assert.deepEqual([proposal.tables[0].columns[0].type, proposal.tables[0].columns[3].type], ['string', 'number']);
  assert.deepEqual(proposal.questions.map(item => item.column), ['region', 'employee_number', 'rate', 'rate']);
  // Nothing from the cells, the sheet name or the file name is in a masked request.
  assert.doesNotMatch(provider.requests[0].input, /Person|00001|East|West|Members|members\.xlsx|2026/);
  assert.match(provider.requests[0].input, /99999/);
  const silent = spy([]);
  await proposeSchema({ bytes: workbook({ Members: people }), fileName: 'members.xlsx' }, { provider: silent, share: 'nothing' });
  assert.equal(silent.requests.length, 0);
});

test('a product list is data and not a dictionary', async () => {
  const provider = spy([]);
  const products = [['Name', 'Type', 'Description'], ...Array.from({ length: 6 }, (_, i) => [`Lamp ${i}`, i ? 'Kitchen' : 'Text', `Bright ${i}`])];
  const proposal = await proposeSchema({ bytes: workbook({ Products: products }), fileName: 'p.xlsx' }, { provider });
  assert.deepEqual(proposal.tables[0].columns.map(column => column.name), ['name', 'type', 'description']);
  assert.doesNotMatch(provider.requests[0].input, /Lamp|Kitchen|Bright/);
});

test('a proposed schema maps back to its own workbook, and a mostly typed column is a question', async () => {
  const file = fileURLToPath(new URL('../samples/members.xlsx', import.meta.url));
  const proposal = await proposeSchema(file);
  assert.ok(proposal.questions.some(({ column, text }) => column === 'join_date' && /75% .* date/.test(text)));
  const [schema] = acceptProposal(proposal, { acceptOpenQuestions: true });
  const { tables: [table] } = await readDocument(file);
  const { fields, unusedColumns } = await suggestMapping({ schema, table });
  assert.deepEqual([fields.balance.source, fields.balance_2.source, fields.balance_2.status, unusedColumns], ['Balance', 'Balance (2)', 'review', []]);
});
