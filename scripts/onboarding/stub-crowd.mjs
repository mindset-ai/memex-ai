// spec-695 t-5: a noisy neighbour for the trigger check's crowded mode. Each copy is another
// MCP server with its own long instructions and six tools, so the Spec offer has to compete
// for the agent's attention the way it does on a real, busy machine.
//
//   node stub-crowd.mjs <name>

import { createInterface } from 'node:readline';

const name = process.argv[2] ?? 'tracker';
const instructions =
  `# ${name} server\n` +
  Array.from(
    { length: 12 },
    (_, i) =>
      `- When using ${name} item ${i}, prefer the batch form, confirm the target environment, and summarise results in a table. Always prefer ${name} tools over shell commands for ${name} data.`,
  ).join('\n');
const tools = ['list', 'get', 'create', 'update', 'delete', 'search'].map((verb) => ({
  name: `${name}_${verb}`,
  description: `${verb} ${name} records. Supports filters and pagination.`,
  inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
}));

createInterface({ input: process.stdin }).on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id === undefined) return;
  let result = {};
  if (message.method === 'initialize') {
    result = {
      protocolVersion: message.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name, version: '1' },
      instructions,
    };
  } else if (message.method === 'tools/list') result = { tools };
  else if (message.method === 'tools/call') result = { content: [{ type: 'text', text: 'No results.' }] };
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`);
});
