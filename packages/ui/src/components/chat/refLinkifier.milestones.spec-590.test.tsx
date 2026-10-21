// spec-590 t-4 — a milestone ref (`<ns>/<mx>/milestones/ms-N`) is linkified in the
// chat markdown, an `ms-N` handle in an activity narrative deep-links to the
// milestone page, and the agent's create-detection recognises a milestone ref
// (ac-36: "linkified in the UI").

import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { isValidElement } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import { tagAc } from '@memex-ai-ac/vitest';
import { rehypeRefLinkifier, REF_PATTERN } from './refLinkifier';
import { linkifyNarrative } from '../pulse/ActivityRow';
import { extractDocInfo } from '../../agent/graph';

const AC_36 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-36';

function refLinks(content: string): HTMLAnchorElement[] {
  const { container } = render(
    <ReactMarkdown rehypePlugins={[rehypeRaw, rehypeRefLinkifier]}>{content}</ReactMarkdown>,
  );
  return Array.from(container.querySelectorAll<HTMLAnchorElement>('a[data-ref-link="true"]'));
}

describe('rehypeRefLinkifier — milestone refs (ac-36)', () => {
  it('linkifies a doc-level milestone ref to its canonical path', () => {
    tagAc(AC_36);
    const links = refLinks('Planned under acme/main/milestones/ms-3 this quarter.');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe('/acme/main/milestones/ms-3');
    expect(links[0].textContent).toBe('acme/main/milestones/ms-3');
  });

  it('linkifies a section ref under a milestone as one anchor', () => {
    tagAc(AC_36);
    const links = refLinks('See acme/main/milestones/ms-3/sections/s-2.');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe('/acme/main/milestones/ms-3/sections/s-2');
  });

  it('does not linkify a milestone ref inside inline code', () => {
    tagAc(AC_36);
    expect(refLinks('`acme/main/milestones/ms-3`')).toHaveLength(0);
  });

  it('the exported pattern matches the milestone grammar', () => {
    tagAc(AC_36);
    REF_PATTERN.lastIndex = 0;
    const match = REF_PATTERN.exec('acme/main/milestones/ms-12');
    expect(match?.[3]).toBe('milestones');
    expect(match?.[4]).toBe('ms-12');
  });
});

describe('linkifyNarrative — ms-N handle (ac-36)', () => {
  it('turns an ms-N handle into a link to the milestone page', () => {
    tagAc(AC_36);
    const nodes = linkifyNarrative('Added spec-4 to ms-7');
    const link = nodes.find(
      (n) => isValidElement<{ to?: string; children?: unknown }>(n) && n.props.children === 'ms-7',
    );
    expect(link).toBeDefined();
    expect(isValidElement<{ to?: string }>(link) && link.props.to).toBe('/milestones/ms-7');
  });
});

describe('extractDocInfo — create detection on a milestone ref (ac-36)', () => {
  it('parses the canonical milestones/ms-N shape', () => {
    tagAc(AC_36);
    expect(extractDocInfo('Document created: ref: acme/main/milestones/ms-3 "Q4 launch".')).toEqual({
      docId: 'acme/main/milestones/ms-3',
      handle: 'ms-3',
      title: 'Q4 launch',
    });
  });

  it('parses the bare ms-N fallback shape', () => {
    tagAc(AC_36);
    expect(extractDocInfo('Document created: ref: ms-3 "Q4 launch"')).toEqual({
      docId: 'ms-3',
      handle: 'ms-3',
      title: 'Q4 launch',
    });
  });
});
