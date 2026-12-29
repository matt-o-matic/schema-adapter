// A target schema from a sample file, then a new file into rows of that schema. No network.
import { fileURLToPath } from 'node:url';
import { acceptProposal, applyMapping, approveMapping, proposeSchema, readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';

const file = name => fileURLToPath(import.meta.resolve(`@matt-o-matic/schema-adapter/examples/files/${name}`));

// 1. Propose a schema. Show it to a person, with its evidence and its questions.
const proposal = await proposeSchema(file('members-target.csv'), { name: 'members' });
for (const question of proposal.questions) console.log(`Question: ${question.text}`);

// 2. Correct it. It is plain JSON. An alias is a name that other files use.
const column = name => proposal.tables[0].columns.find(item => item.name === name);
column('member_id').aliases.push('Member #');
column('birth_date').aliases.push('DOB');
column('active').aliases.push('Is Active');
proposal.questions = []; // A person settled them.
const [schema] = acceptProposal(proposal);

// 3. Read a file and suggest a mapping.
const { tables: [table] } = await readDocument(file('march.csv'));
const mapping = await suggestMapping({ schema, table });
for (const [target, field] of Object.entries(mapping.fields)) console.log(`${target} <- ${field.source ?? field.op} (${field.status}) ${field.why}`);

// 4. A person checks every column, once. Store the approved mapping for later files with the same columns.
const approved = approveMapping({ schema, table, mapping, reviewed: schema.columns.map(item => item.name) });

// 5. Convert. Use the rows only if `ready` is true, or decide what to do with the quarantine.
const { rows, quarantine, ready } = await applyMapping({ schema, table, approved });
console.log({ ready, rows, quarantine: quarantine.map(item => ({ row: item.row, reasons: item.errors.map(error => `${error.column}: ${error.reason}`).join(' ') })) });
