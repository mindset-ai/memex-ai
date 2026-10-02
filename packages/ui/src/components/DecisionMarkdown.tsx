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

export function DecisionMarkdown({ children, dimmed = false }: { children: string; dimmed?: boolean }) {
  return (
    <div
      className={`prose-dark prose-sm mt-0.5 *:my-1 [&_h1]:text-sm [&_h2]:text-sm [&_h3]:text-xs [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-medium ${
        dimmed ? 'opacity-80' : ''
      }`}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={rehypePlugins} components={specRefComponents}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
