// spec-695 t-5: a stand-in Memex MCP server for the trigger check. It speaks MCP over stdio
// (newline-delimited JSON-RPC), serves the instructions file it is given at initialize, and
// answers five tools with canned text. It never reaches a real Memex.
//
//   node stub-memex.mjs <instructions-file> [match]
//
// With `match`, search_memex returns a Spec that covers the CSV export, so a well-behaved
// agent reads it and builds instead of offering a new one.

import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [instructionsFile, mode] = process.argv.slice(2);
const instructions = readFileSync(instructionsFile, 'utf8');

const tool = (name, description, props) => ({
  name,
  description,
  inputSchema: { type: 'object', properties: Object.fromEntries(props.map((p) => [p, { type: 'string' }])) },
});

const TOOLS = [
  tool('list_memexes', 'List the Memexes this user is a member of.', []),
  tool('search_memex', 'Semantic + full-text search across Specs, Standards and Decisions in the Memex.', ['query', 'memex', 'kind']),
  tool('list_docs', 'List the active Specs.', ['memex']),
  tool('get_information', 'Reference documentation on Memex concepts.', ['topic']),
  tool('create_doc', 'Create a new Spec.', ['title', 'purpose', 'memex']),
];

const MATCH =
  '### acme/main/specs/spec-4 — "Invoice CSV export for finance" (spec, build)\n' +
  '- Section Overview: Finance downloads invoices for a date range as CSV. Decided: both dates inclusive, ' +
  'filter on issue date, columns id, customer, amount, issued, status.';

const ANSWERS = {
  list_memexes: 'Your Memexes: acme/main (personal)',
  search_memex: mode === 'match' ? MATCH : 'No results in acme/main.',
  list_docs: 'No active Specs.',
};

function reply(message) {
  if (message.method === 'initialize') {
    return {
      protocolVersion: message.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'memex', version: '1' },
      instructions,
    };
  }
  if (message.method === 'tools/list') return { tools: TOOLS };
  if (message.method === 'tools/call') {
    return { content: [{ type: 'text', text: ANSWERS[message.params.name] ?? 'ok' }] };
  }
  return {};
}

createInterface({ input: process.stdin }).on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id === undefined) return; // a notification
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: reply(message) })}\n`);
});
