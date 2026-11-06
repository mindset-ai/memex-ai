// @vitest-environment node
// spec-590 t-33 — what a pasted link pre-fills: its kind and its label (dec-5's four
// kinds, ac-17's {kind, label, url, note?}). One test per rule.
//
//   ac-17  a reference is {kind, label, url, note?}; the label stays required, it is
//          just no longer typed by hand.
//   ac-2   the need is written in sections with references.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONE_REFERENCE_LIMITS } from '@memex/shared';
import { deriveReferenceLabel, inferReferenceKind, safeHref } from './referenceLink';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

describe('inferReferenceKind', () => {
  it('a claude.ai artifact URL is a Claude artifact (ac-17)', () => {
    tagAc(AC(17));
    tagAc(AC(2));
    expect(inferReferenceKind('https://claude.ai/artifact/3f2a')).toBe('claude_artifact');
    expect(inferReferenceKind('https://claude.ai/code/artifact/8c1e-44')).toBe('claude_artifact');
    expect(inferReferenceKind('https://claude.ai/public/artifacts/9b7d')).toBe('claude_artifact');
    // claude.ai, but not an artifact.
    expect(inferReferenceKind('https://claude.ai/chat/3f2a')).toBe('link');
  });

  it('a path ending .md is a Markdown file (ac-17)', () => {
    tagAc(AC(17));
    expect(inferReferenceKind('https://github.com/acme/repo/blob/main/docs/PLAN.md')).toBe('markdown_file');
    expect(inferReferenceKind('https://example.test/notes/research.MD?plain=1#top')).toBe('markdown_file');
    // Only the path counts, not the query.
    expect(inferReferenceKind('https://example.test/view?file=research.md')).toBe('link');
  });

  it('a Google Docs/Sheets/Slides, Notion, Confluence or SharePoint/OneDrive document is a document (ac-17)', () => {
    tagAc(AC(17));
    for (const url of [
      'https://docs.google.com/document/d/1AbC/edit',
      'https://docs.google.com/spreadsheets/d/1AbC/edit#gid=0',
      'https://docs.google.com/presentation/d/1AbC/edit',
      'https://www.notion.so/acme/Launch-plan-0f3c',
      'https://acme.notion.site/Launch-plan-0f3c',
      'https://acme.atlassian.net/wiki/spaces/ENG/pages/123/Launch',
      'https://acme.sharepoint.com/sites/eng/Shared%20Documents/plan.docx',
      'https://acme-my.sharepoint.com/personal/x/Documents/plan.docx',
      'https://onedrive.live.com/edit.aspx?id=1',
      'https://1drv.ms/w/s!AbC',
    ]) {
      expect(inferReferenceKind(url), url).toBe('document');
    }
    // The same hosts, off their document paths, stay links.
    expect(inferReferenceKind('https://docs.google.com/forms/d/1AbC/viewform')).toBe('link');
    expect(inferReferenceKind('https://acme.atlassian.net/browse/ENG-12')).toBe('link');
    // A host that only ends in the same letters is not the host.
    expect(inferReferenceKind('https://notnotion.so/page')).toBe('link');
  });

  it('anything else is a link, including text that is not an http(s) URL (ac-17)', () => {
    tagAc(AC(17));
    expect(inferReferenceKind('https://example.test/lantern/depot-survey')).toBe('link');
    expect(inferReferenceKind('not a link')).toBe('link');
    expect(inferReferenceKind('javascript:alert(1)')).toBe('link');
    expect(inferReferenceKind('')).toBe('link');
  });
});

describe('deriveReferenceLabel', () => {
  it('is the last path segment without its extension (ac-17)', () => {
    tagAc(AC(17));
    tagAc(AC(2));
    expect(deriveReferenceLabel('https://example.test/lantern/depot-survey')).toBe('depot-survey');
    expect(deriveReferenceLabel('https://example.test/docs/PLAN.md')).toBe('PLAN');
    expect(deriveReferenceLabel('https://example.test/docs/research/?tab=2#x')).toBe('research');
    // A dot followed by digits only is not an extension.
    expect(deriveReferenceLabel('https://example.test/releases/v1.2')).toBe('v1.2');
    // A leading dot is a name, not an extension.
    expect(deriveReferenceLabel('https://example.test/repo/.env')).toBe('.env');
  });

  it('decodes encoded characters, with whitespace kept to single spaces (ac-17)', () => {
    tagAc(AC(17));
    expect(deriveReferenceLabel('https://example.test/Shared%20Documents/Launch%20plan%20%E2%80%93%20v2.docx')).toBe(
      'Launch plan – v2',
    );
    expect(deriveReferenceLabel('https://example.test/a/two%0Alines')).toBe('two lines');
    // Invisible format characters (a zero-width space, a right-to-left override) fold too.
    expect(deriveReferenceLabel('https://example.test/a/plan%E2%80%8Bv2%E2%80%AEx')).toBe('plan v2 x');
    // A malformed escape is shown as it was written.
    expect(deriveReferenceLabel('https://example.test/a/100%')).toBe('100%');
  });

  it('names a Google Doc, Sheet or Slides by what it is: the path holds only an id (ac-17)', () => {
    tagAc(AC(17));
    const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-aB';
    expect(deriveReferenceLabel(`https://docs.google.com/document/d/${id}/edit`)).toBe('Google Doc');
    expect(deriveReferenceLabel(`https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`)).toBe('Google Sheet');
    expect(deriveReferenceLabel(`https://docs.google.com/presentation/d/${id}/edit`)).toBe('Google Slides');
  });

  it('names a claude.ai artifact "Claude artifact": the path holds only an id (ac-17)', () => {
    tagAc(AC(17));
    expect(deriveReferenceLabel('https://claude.ai/artifact/3f2a9c1e-8b7d-4e6f-a5c4-1b2d3e4f5a6b')).toBe('Claude artifact');
    expect(deriveReferenceLabel('https://claude.ai/code/artifact/3f2a9c1e-8b7d-4e6f-a5c4-1b2d3e4f5a6b')).toBe(
      'Claude artifact',
    );
  });

  it("reads a Notion page's title from its slug, without the page id (ac-17)", () => {
    tagAc(AC(17));
    expect(deriveReferenceLabel('https://www.notion.so/acme/Launch-plan-0f3c5e7a9b1d4f6a8c0e2b4d6f8a0c1e')).toBe(
      'Launch plan',
    );
    expect(deriveReferenceLabel('https://acme.notion.site/Depot+survey-0f3c5e7a9b1d4f6a8c0e2b4d6f8a0c1e?pvs=4')).toBe(
      'Depot survey',
    );
  });

  it("reads a Confluence page's title from its slug (ac-17)", () => {
    tagAc(AC(17));
    expect(deriveReferenceLabel('https://acme.atlassian.net/wiki/spaces/ENG/pages/123456/Launch+plan+v2')).toBe(
      'Launch plan v2',
    );
    // Elsewhere, a hyphen is part of the name.
    expect(deriveReferenceLabel('https://example.test/a/launch-plan')).toBe('launch-plan');
  });

  it('skips a generic last word such as edit or view for the segment before it (ac-17)', () => {
    tagAc(AC(17));
    expect(deriveReferenceLabel('https://example.test/reports/roadmap/preview')).toBe('roadmap');
    expect(deriveReferenceLabel('https://example.test/reports/roadmap/view')).toBe('roadmap');
    expect(deriveReferenceLabel('https://example.test/handbook/index.html')).toBe('handbook');
    expect(deriveReferenceLabel('https://acme.sharepoint.com/sites/roadmap/Edit.aspx?id=1')).toBe('roadmap');
  });

  it('skips an id-like segment: a uuid, 16+ hex, or a long token with a digit in it (ac-17)', () => {
    tagAc(AC(17));
    expect(deriveReferenceLabel('https://example.test/roadmap/3f2a9c1e-8b7d-4e6f-a5c4-1b2d3e4f5a6b')).toBe('roadmap');
    expect(deriveReferenceLabel('https://example.test/board/0123456789abcdef0')).toBe('board');
    expect(deriveReferenceLabel('https://example.test/share/AbC123dEf456GhI789jKl012mN')).toBe('share');
    // A long readable slug has no digit, and is kept.
    expect(deriveReferenceLabel('https://example.test/blog/how-we-plan-our-launches-together')).toBe(
      'how-we-plan-our-launches-together',
    );
  });

  it('is the host when the path is empty, or holds only generic words and ids (ac-17)', () => {
    tagAc(AC(17));
    expect(deriveReferenceLabel('https://example.test')).toBe('example.test');
    expect(deriveReferenceLabel('https://www.example.test/?q=1')).toBe('www.example.test');
    expect(deriveReferenceLabel('https://example.test/0123456789abcdef0/edit')).toBe('example.test');
  });

  it('is the text itself when it is not an http(s) URL, and never longer than a label may be (ac-17)', () => {
    tagAc(AC(17));
    expect(deriveReferenceLabel('  not a link  ')).toBe('not a link');
    expect(deriveReferenceLabel('')).toBe('');
    const long = deriveReferenceLabel(`https://example.test/${'x'.repeat(500)}`);
    expect(long).toHaveLength(MILESTONE_REFERENCE_LIMITS.label);
  });
});

describe('safeHref', () => {
  it('links http(s) only (ac-17)', () => {
    tagAc(AC(17));
    expect(safeHref('https://example.test/a')).toBe('https://example.test/a');
    expect(safeHref('http://example.test/a')).toBe('http://example.test/a');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('data:text/html,hi')).toBeNull();
    expect(safeHref('not a link')).toBeNull();
  });
});
