// For an application that has its own parser. The adapter only moves the original cells to your
// fields, and your code decides what each value means and whether the row is correct.
import { fileURLToPath } from 'node:url';
import { approveMapping, moveColumns, readDocument, suggestMapping } from '@matt-o-matic/schema-adapter';

const schema = {
  name: 'enrollments',
  columns: [
    { name: 'employee', type: 'string', required: true, aliases: ['Member #'] },
    { name: 'born', type: 'string', aliases: ['DOB'] },
    { name: 'status', type: 'string', aliases: ['Is Active'] }
  ]
};

// Your rules. The adapter knows nothing about them.
function toEnrollment({ employee, born, status }) {
  const [month, day, year] = String(born ?? '').split('/').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new Error(`"${born}" is not a date.`);
  return { employee, born: date.toISOString().slice(0, 10), covered: status === 'Y' };
}

const { tables: [table] } = await readDocument(fileURLToPath(new URL('files/march.csv', import.meta.url)));
const mapping = await suggestMapping({ schema, table });
const approved = approveMapping({ schema, table, mapping, reviewed: schema.columns.map(column => column.name) });
const moved = await moveColumns({ schema, table, approved });

const accepted = [], refused = [];
for (const { row, values, problem, errors } of moved.records) {
  try {
    if (problem || errors.length) throw new Error(problem ?? errors[0].reason);
    accepted.push(toEnrollment(values));
  } catch (error) { refused.push({ row, reason: error.message }); }
}
console.log({ accepted, refused });
