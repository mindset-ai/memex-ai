import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { rehypeRefLinkifier } from './chat/refLinkifier';
import { specRefComponents } from './specRef/specRefAnchor';
import { rehypeSpecRefLinkifier } from './chat/specRefLinkifier';

// A decision's context or resolution, as markdown: GFM, both ref syntaxes linkified, a
// bare `spec-N` as the live pill, headings scaled down to sit inside a card. One renderer
// for the tabbed DecisionPanel and the new Spec page's Detail (spec-578 t-15), so the
// two never render the same prose differently.
const rehypePlugins = [rehypeRefLinkifier, rehypeSpecRefLinkifier];

// spec-666 (ac-6/ac-8): the Spec page's decision card reads calmer than the other
// surfaces. Inside it, and only inside it, inline code is a neutral outline (not the
// prose default's green text), and a spec ref's phase is plain muted text in brackets
// rather than the coloured chip. Scoped by the `card` variant so the tabbed
// DecisionPanel and the spec-map's ItemContent keep rendering as they did. Every
// colour is a shipped `--ch-*` token through its Tailwind theme class (std-49).
const CARD_VARIANT = [
  '[&_:not(pre)>code]:!bg-surface',
  '[&_:not(pre)>code]:!text-heading',
  '[&_:not(pre)>code]:border',
  '[&_:not(pre)>code]:border-edge',
  '[&_:not(pre)>code]:!px-1',
  '[&_:not(pre)>code]:!py-0',
  '[&_:not(pre)>code]:!text-[0.88em]',
  '[&_[data-testid=spec-ref-pill]>span+span]:!border-0',
  '[&_[data-testid=spec-ref-pill]>span+span]:!bg-transparent',
  '[&_[data-testid=spec-ref-pill]>span+span]:!p-0',
  '[&_[data-testid=spec-ref-pill]>span+span]:!text-muted',
  '[&_[data-testid=spec-ref-pill]>span+span]:!font-normal',
  '[&_[data-testid=spec-ref-pill]>span+span]:!text-[0.85em]',
  "[&_[data-testid=spec-ref-pill]>span+span]:before:content-['(']",
  "[&_[data-testid=spec-ref-pill]>span+span]:after:content-[')']",
].join(' ');

export function DecisionMarkdown({
  children,
  dimmed = false,
  variant = 'default',
}: {
  children: string;
  dimmed?: boolean;
  /** `card`: the Spec page decision card's neutral code and plain spec-ref state. */
  variant?: 'default' | 'card';
}) {
  return (
    <div
      data-variant={variant === 'card' ? 'card' : undefined}
      className={`prose-dark prose-sm mt-0.5 *:my-1 [&_h1]:text-sm [&_h2]:text-sm [&_h3]:text-xs [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-medium ${
        dimmed ? 'opacity-80' : ''
      } ${variant === 'card' ? CARD_VARIANT : ''}`}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={rehypePlugins} components={specRefComponents}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
