// spec-511 t-9 (dec-4): how a retired name becomes a call to its replacement.
// The server's per-alias test proves each translation passes the replacement's
// schema; this file pins the translation rules and the notice wording offline.

import { describe, expect, it } from 'vitest';
import { resolveRetiredCall } from './retired-tool-names.js';

const DECISION = 'acme/main/specs/spec-4/decisions/dec-3';

describe('resolveRetiredCall (spec-511 t-9)', () => {
  it('a live or unknown name is not retired', () => {
    expect(resolveRetiredCall('get_doc', { ref: 'acme/main/specs/spec-4' })).toBeNull();
    expect(resolveRetiredCall('totally_made_up', {})).toBeNull();
  });

  it('a pure rename passes the arguments through untouched', () => {
    expect(resolveRetiredCall('update_task_status', { ref: 'r', status: 'complete' })).toEqual({
      kind: 'dispatch',
      tool: 'update_task',
      verb: 'update',
      arguments: { ref: 'r', status: 'complete' },
      notice: 'update_task_status is now update_task — this name keeps working for now.',
    });
  });

  it('an implied argument is injected over what the caller sent, and shown in the notice', () => {
    const call = resolveRetiredCall('list_standards', { memex: 'acme/main', docType: 'spec' });
    expect(call).toMatchObject({
      tool: 'list_docs',
      arguments: { memex: 'acme/main', docType: 'standard' },
      notice: 'list_standards is now list_docs(docType: "standard") — this name keeps working for now.',
    });
  });

  it('a renamed argument moves to its new name', () => {
    const call = resolveRetiredCall('promote_task', { ref: 'acme/main/specs/spec-4/tasks/t-2', title: 'T' });
    expect(call).toMatchObject({
      tool: 'create_doc',
      arguments: { promoteFromTaskRef: 'acme/main/specs/spec-4/tasks/t-2', title: 'T', docType: 'spec' },
    });
    expect(call?.kind === 'dispatch' && 'ref' in call.arguments).toBe(false);
  });

  it('a decision ref becomes a standards search for its handle in its own Memex', () => {
    expect(resolveRetiredCall('affected_by_decision', { ref: DECISION })).toMatchObject({
      tool: 'search_memex',
      arguments: { memex: 'acme/main', query: 'dec-3', kind: 'standard' },
    });
  });

  it('a child ref becomes its parent document ref', () => {
    expect(resolveRetiredCall('get_decision_impact', { ref: DECISION })).toMatchObject({
      tool: 'get_doc',
      arguments: { ref: 'acme/main/specs/spec-4' },
    });
  });

  it('a ref that is not canonical is left for the replacement to reject', () => {
    expect(resolveRetiredCall('affected_by_decision', { ref: 'dec-3' })).toMatchObject({
      arguments: { ref: 'dec-3', kind: 'standard' },
    });
  });

  it("an alias to a verb tool carries ITS verb, over whatever verb the caller sent", () => {
    expect(resolveRetiredCall('rename_tag', { tag: 'bug', newTag: 'kind::bug', verb: 'create' })).toMatchObject({
      tool: 'tag',
      verb: 'rename',
      arguments: { tag: 'bug', newTag: 'kind::bug', verb: 'rename' },
      notice: 'rename_tag is now tag(verb: "rename") — this name keeps working for now.',
    });
  });

  // spec-511 t-11: notify picks its operation by `destination` (its verbArg), so an
  // alias injects THAT argument and the notice names it — never a `verb` the
  // tool's schema does not have.
  it("an alias to a tool whose verb argument is not `verb` injects and names that argument", () => {
    expect(resolveRetiredCall('memex__send_discord_message', { text: 'hi', verb: 'x' })).toMatchObject({
      tool: 'notify',
      verb: 'discord',
      arguments: { text: 'hi', verb: 'x', destination: 'discord' },
      notice: 'memex__send_discord_message is now notify(destination: "discord") — this name keeps working for now.',
    });
  });

  it('a tombstone answers honestly and names no tool', () => {
    const call = resolveRetiredCall('find_symbol', { repoRef: 'x', query: 'y' });
    expect(call?.kind).toBe('removed');
    const message = call?.kind === 'removed' ? call.message : '';
    expect(message).toMatch(/^`find_symbol` was removed\. /);
    expect(message).not.toMatch(/list_symbols|get_symbol|get_repo|get_file/);
  });
});
