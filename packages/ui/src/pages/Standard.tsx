import { useEffect, useState, useCallback, useMemo } from 'react';
import { useParams, Link } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import rehypeHighlight from 'rehype-highlight';
import {
  fetchDoc,
  fetchDocComments,
  NotFoundError,
} from '../api/client';
import type { Comment, DocSection, DocWithGraph } from '../api/types';
import { Spinner } from '../components/Spinner';
import { useDocChangeStream } from '../hooks/useDocChangeStream';
import { DecisionLink } from '../components/DecisionLink';
import { TagChip } from '../components/TagChip';
import { PromptButton } from '../components/PromptButton';
import { rehypeRefLinkifier } from '../components/chat/refLinkifier';
import { specRefComponents } from '../components/specRef/specRefAnchor';
import { rehypeSpecRefLinkifier } from '../components/chat/specRefLinkifier';
import { tenantPath } from '../utils/tenantUrl';
import { ChatPanel } from '../components/ChatPanel';
import { ResizableChatRail } from '../components/chat/ResizableChatRail';
import { OpeningStandardsController } from '../components/chat/OpeningStandardsController';
import { AskButton } from '../components/chat/AskButton';
import { useStandardNavigation } from './useStandardNavigation';
import { ClauseStatusDot } from '../components/ClauseStatusDot';
import { FacetPills } from '../components/FacetPills';
import {
  fetchClauseCoverage,
  type StandardClauseCoverage,
  type ClauseWithVerification,
} from '../api/clause-coverage';

/**
 * Single-standard view (per dec-17 / dec-18 / dec-28).
 *
 * Renders one standard as scrollable markdown sections, with `[per dec-N]`
 * references inlined as clickable `<DecisionLink>` buttons that navigate to
 * the source decision's parent spec.
 *
 * Drift surfaces in two places:
 *   1. A red dot on any section header that has ≥1 OPEN `commentType='drift'`
 *      comment — the per-section staleness signal from t-13's drift scan.
 *   2. A summary badge in the page header showing the total open drift count
 *      across the standard (mirrors the per-card badge on StandardList).
 *
 * Both update live via `useDocChangeStream(standardId)` — t-13's
 * `flagDrift` → `addComment` → `emitDocChange` chain emits standard
 * `{entity: "comment", action: "created"}` SSE events, so subscribing here
 * triggers a refetch and the indicators flip immediately.
 */
export function Standard() {
  const { id } = useParams<{ id: string }>();
  const [doc, setDoc] = useState<DocWithGraph | null>(null);
  const [coverage, setCoverage] = useState<StandardClauseCoverage | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [commentsBySection, setCommentsBySection] = useState<
    Record<string, Comment[]>
  >({});

  const applyComments = useCallback(
    (result: Awaited<ReturnType<typeof fetchDocComments>>) => {
      const sMap: Record<string, Comment[]> = {};
      for (const entry of result.sections) {
        sMap[entry.section.id] = entry.comments;
      }
      setCommentsBySection(sMap);
    },
    [],
  );

  const load = useCallback(() => {
    if (!id) return;
    fetchDoc(id)
      .then((d) => {
        setDoc(d);
        fetchDocComments(d.id).then(applyComments).catch(console.error);
        // The clause-coverage read drives the per-clause verification dots + facet pills.
        // It's an enhancement: a failure falls back to the section's prose (setCoverage
        // null → StandardSection renders section.content instead of clause lines).
        if (d.docType === 'standard') {
          fetchClauseCoverage(d.id)
            .then(setCoverage)
            .catch(() => setCoverage(null));
        }
      })
      .catch((err) => {
        if (err instanceof NotFoundError) setNotFound(true);
        else setError(err.message);
      })
      .finally(() => setLoading(false));
  }, [id, applyComments]);

  useEffect(() => {
    load();
  }, [load]);

  // Live updates from t-13's drift scan + any other agent/MCP/REST mutations.
  useDocChangeStream(doc?.id ?? null, load);

  // Per-section open-drift counts, used both for the section red dot and the
  // header badge total. Resolved drift comments are explicitly excluded — once
  // a human re-validates the rule, the indicator must clear.
  const driftCountsBySection = useMemo<Record<string, number>>(() => {
    const out: Record<string, number> = {};
    for (const [sectionId, comments] of Object.entries(commentsBySection)) {
      out[sectionId] = comments.filter(
        (c) => c.commentType === 'drift' && !c.resolvedAt,
      ).length;
    }
    return out;
  }, [commentsBySection]);

  const totalDriftCount = useMemo(
    () => Object.values(driftCountsBySection).reduce((a, b) => a + b, 0),
    [driftCountsBySection],
  );

  // The Standards agent's "show you where" opens a Standard and highlights a clause.
  useStandardNavigation(doc?.handle ?? id, !loading && coverage !== null);

  if (loading) {
    return (
      <div className="flex justify-center items-center min-h-[50vh]">
        <Spinner />
      </div>
    );
  }

  if (notFound) {
    return (
      <div className="max-w-3xl mx-auto px-6 py-12">
        <Link
          to={tenantPath('/standards')}
          className="text-sm text-secondary hover:text-primary mb-8 inline-block"
        >
          &larr; Back to standards
        </Link>
        <div className="text-secondary text-center py-16 border border-edge rounded-lg bg-panel">
          Standard not found
        </div>
      </div>
    );
  }

  if (error || !doc) {
    return (
      <div className="max-w-3xl mx-auto px-6 py-12">
        <Link
          to={tenantPath('/standards')}
          className="text-sm text-secondary hover:text-primary mb-8 inline-block"
        >
          &larr; Back to standards
        </Link>
        <div className="bg-status-danger-bg border border-status-danger-border rounded-lg p-4 text-status-danger-text">
          Failed to load standard: {error}
        </div>
      </div>
    );
  }

  const sortedSections = [...doc.sections].sort((a, b) => a.seq - b.seq);

  // Group the coverage rows under their owning section. Every phrase in a standard is a
  // clause, so a section's clauses ARE its content — we render them, not a duplicated
  // prose blob. A section with no clauses (legacy / not-yet-decomposed) falls back to its
  // markdown content inside StandardSection.
  const clausesBySection = new Map<string, ClauseWithVerification[]>();
  for (const row of coverage?.clauses ?? []) {
    const list = clausesBySection.get(row.clause.sectionId) ?? [];
    list.push(row);
    clausesBySection.set(row.clause.sectionId, list);
  }

  return (
    // spec-130: the Standard view renders bare inside AppShell's
    // `overflow-hidden` <main> (it is not a doc-page route), so without a scroll
    // container here any content past the first viewport is clipped and
    // unreachable. Mirror the single-document reading view (DocumentShell's
    // `h-full overflow-y-auto`) so the whole standard scrolls as one column.
    // The Standards agent docks here as on the list, so a conversation that opens a
    // Standard ("show you where") carries on beside it instead of vanishing.
    <div className="flex h-full min-h-0">
      <OpeningStandardsController />
      <ResizableChatRail
        agent="standards"
        storageKey="standards-chat-width"
        testId="standards-assistant-panel"
        handleTestId="standards-chat-resize"
      >
        <ChatPanel />
      </ResizableChatRail>
    <div className="flex-1 min-w-0 h-full overflow-y-auto" data-testid="standard-scroll">
      <div className="px-6 py-4 max-w-4xl">
        {/* Header */}
        <div className="mb-6 flex items-start justify-between gap-4">
          <div>
            <Link
              to={tenantPath('/standards')}
              className="text-xs text-secondary hover:text-primary mb-2 inline-block"
            >
              &larr; Standards
            </Link>
            <h1 className="text-2xl font-bold text-heading">{doc.title}</h1>
            <div className="flex items-center gap-3 mt-2 text-sm text-muted">
              {/* spec-449 dec-1: Standards have no draft/approved lifecycle —
                  a Standard is a rule in force, not a doc moving through a
                  pipeline — so no status badge renders here (or on the list /
                  map). Ratification lives in the Drift Inbox, not on a badge. */}
              <span className="font-mono">{doc.handle}</span>
              <span>{doc.docType}</span>
              {totalDriftCount > 0 && (
                <Link
                  to={`${tenantPath('/drift')}?doc=${doc.handle}`}
                  className="text-xs font-medium px-2 py-0.5 rounded-full bg-status-danger-bg text-status-danger-text border border-status-danger-border hover:opacity-90"
                  data-testid="standard-total-drift-count"
                  title={`${totalDriftCount} open drift comment${totalDriftCount === 1 ? '' : 's'} — view in the Drift Inbox`}
                >
                  {totalDriftCount} drift
                </Link>
              )}
              {/*
                spec-544 dec-5 — which repositories this Standard binds. Chips are
                READ-ONLY (`TagChip` without `onRemove`): the write lives MCP-side,
                and std-34 cl-5 forbids a control on this surface whose input would
                be silently dropped. The handoff below is cl-2's required companion.

                Same assumption as the list: today a Standard's only tags ARE its
                attribution, so "no tags" reads as unattributed.
              */}
              {(doc.tags ?? []).length > 0 ? (
                (doc.tags ?? []).map((t) => <TagChip key={t.id} tag={t} />)
              ) : doc.memexDefault ? (
                // spec-634: a Standard Memex seeded says where it came from.
                <span
                  data-testid="standard-memex-default"
                  className="italic opacity-60 text-xs"
                  title="Seeded by Memex when this Memex was created. Edit or delete it like any Standard; until it is attributed to a repo it applies to every repo."
                >
                  Memex default
                </span>
              ) : (
                <span
                  data-testid="standard-unattributed"
                  className="italic opacity-60 text-xs"
                  title="No repo attribution yet — under fail-open this Standard binds every repo, which is not the same as being deliberately attributed to all of them."
                >
                  unattributed
                </span>
              )}
            </div>
            {/*
              cl-2: a surface whose next step is MCP-only carries an explicit
              handoff. cl-4 puts the ACTION in the link text and the handover
              instruction outside it; the prompt body lives in the Scaffold
              (std-23), so no tool name appears in the copy around it (cl-1).
            */}
            <div className="mt-3" data-testid="standard-attribution-handoff">
              <PromptButton
                buttonId="attribute-standard"
                context={{
                  handle: doc.handle,
                  title: doc.title,
                  url: window.location.href,
                }}
                // cl-4 exactly: the ACTION is the highlighted link, the handover
                // instruction trails it unhighlighted. That is what the sentence
                // form renders, so it is used rather than the default label.
                linkText="Attribute this Standard to a repo"
                sentence="by pasting this prompt into your coding agent — the web can show attribution but not set it."
              />
            </div>
          </div>
          <AskButton agent="standards" />
        </div>

        {/* Sections */}
        <div className="space-y-6">
          {sortedSections.map((section, idx) => (
            <StandardSection
              key={section.id}
              section={section}
              sectionNumber={idx + 1}
              driftCount={driftCountsBySection[section.id] ?? 0}
              clauses={clausesBySection.get(section.id)}
            />
          ))}
        </div>
      </div>
    </div>
    </div>
  );
}

interface StandardSectionProps {
  section: DocSection;
  sectionNumber: number;
  driftCount: number;
  /** This section's clauses with verification + facets. When present they ARE the
   *  section's content (rendered as the clause list); when absent (legacy / not-yet-
   *  decomposed) the section falls back to its markdown prose. */
  clauses?: ClauseWithVerification[];
}

/**
 * Encodes any of the three cite forms as a placeholder HTML tag
 * (`<decisionref handle="…" />`) before passing the content to react-markdown.
 * Combined with `rehype-raw` and a `decisionref` component override, this gives
 * us inline React rendering of the reference without rewriting the entire
 * markdown parser.
 *
 * Three accepted forms (per t-7 / dec-2):
 *   - `[per mis-N:dec-M]` — NEW canonical Spec cite (the `mis-` literal predates the b-105 rename)
 *   - `[per doc-N:dec-M]` — legacy qualified
 *   - `[per dec-M]`       — legacy bare
 *
 * The handle round-trips verbatim into the tag attribute (all three shapes are
 * HTML-safe — only `[A-Za-z0-9:-]`). The downstream `<DecisionLink>` component
 * applies the t-7 display upgrade (legacy `doc-N:dec-M` → canonical `mis-N:dec-M`
 * when the parent is a Spec) so source content stays untouched.
 *
 * Encoding happens here (not in DecisionLink) because react-markdown only invokes
 * component overrides for elements that exist in the parsed tree — and the bare
 * `[per dec-N]` syntax produces text nodes by default, which we can't intercept
 * via the `components` map. Pre-converting to a tag is the simplest path that
 * works with the standard plugin chain.
 */
function encodeDecisionRefs(content: string): string {
  return content.replace(
    /\[per ((?:(?:mis|doc)-\d+:)?dec-\d+)\]/g,
    (_match, handle: string) => `<decisionref handle="${handle}" />`,
  );
}

const remarkPlugins = [remarkGfm];
const rehypePlugins = [rehypeRaw, rehypeHighlight, rehypeRefLinkifier, rehypeSpecRefLinkifier];

function StandardSection({
  section,
  sectionNumber,
  driftCount,
  clauses,
}: StandardSectionProps) {
  const title = section.title ?? capitalize(section.sectionType);
  const encoded = encodeDecisionRefs(section.content);
  const drifted = driftCount > 0;
  const hasClauses = (clauses?.length ?? 0) > 0;

  // react-markdown's component map is typed strictly — using `any` here keeps the
  // `decisionref` override accepted alongside the standard HTML element keys. The
  // ChatMarkdown component does the same.
  const components: Record<string, unknown> = {
    // spec-529: bare `spec-N` → the live pill; other anchors untouched.
    a: specRefComponents.a,
    decisionref: ({ handle }: { handle?: string }) =>
      // b-42 t-2: scope bare-handle resolution to the standard's parent doc so
      // memexes with dec-1 in multiple Specs don't 409 on `[per dec-N]` links.
      handle ? <DecisionLink handle={handle} parentDocId={section.docId} /> : null,
  };

  return (
    <section
      data-testid="standard-section"
      data-section-id={section.id}
      data-drifted={drifted ? 'true' : 'false'}
      className="rounded-lg border border-edge-subtle bg-panel px-5 py-4"
    >
      <div className="flex items-center gap-2 mb-3 pb-2 border-b border-edge">
        {drifted && (
          <span
            data-testid="section-drift-indicator"
            title={`${driftCount} open drift comment${driftCount === 1 ? '' : 's'}`}
            className="inline-block w-2 h-2 rounded-full bg-status-danger-text shrink-0"
            aria-label={`${driftCount} open drift comments`}
          />
        )}
        <h2 className="text-lg font-semibold text-heading flex-1">
          <span className="text-muted mr-3 font-normal tabular-nums">
            {sectionNumber}
          </span>
          {title}
        </h2>
        {/* The per-section drift signal is the red dot alone — the "N drift"
            count + its Drift-Inbox deep link live once, on the page-header badge,
            so a section isn't a second, non-actionable copy of the same number. */}
      </div>
      {hasClauses ? (
        <StandardClauseList clauses={clauses!} parentDocId={section.docId} />
      ) : (
        <div className="prose-dark overflow-hidden">
          <ReactMarkdown
            remarkPlugins={remarkPlugins}
            rehypePlugins={rehypePlugins}
            components={components as never}
          >
            {encoded}
          </ReactMarkdown>
        </div>
      )}
    </section>
  );
}

/**
 * A section's clauses rendered AS its content (no duplicated prose, no coverage shelf):
 * one line per clause — a verification dot, the clause text (markdown, so `[per dec-N]`
 * still linkifies), and the facet keys inline after it like citation markers. Exported so
 * a component test can drive every state + the facets slot without a network round-trip.
 */
export function StandardClauseList({
  clauses,
  parentDocId,
}: {
  clauses: ClauseWithVerification[];
  parentDocId: string | undefined;
}): React.JSX.Element {
  const components: Record<string, unknown> = {
    // spec-529: bare `spec-N` → the live pill; other anchors untouched.
    a: specRefComponents.a,
    decisionref: ({ handle }: { handle?: string }) =>
      handle ? <DecisionLink handle={handle} parentDocId={parentDocId} /> : null,
  };
  return (
    <ul data-testid="standard-clause-list" className="list-none m-0 p-0 space-y-2.5">
      {clauses.map((row) => (
        <li
          key={row.clause.id}
          data-testid={`clause-row-cl-${row.clause.seq}`}
          data-state={row.state}
          data-countable={row.countable ? 'true' : 'false'}
          className="flex items-start gap-2.5"
        >
          <span className="mt-1">
            <ClauseStatusDot state={row.state} countable={row.countable} />
          </span>
          <div className="flex-1 prose-dark overflow-hidden [&_p]:m-0 [&_p]:inline">
            <ReactMarkdown
              remarkPlugins={remarkPlugins}
              rehypePlugins={rehypePlugins}
              components={components as never}
            >
              {encodeDecisionRefs(row.clause.body)}
            </ReactMarkdown>{' '}
            <FacetPills
              facetKeys={row.facetKeys}
              className="ml-0.5"
              pillTitle="The aspect of software this clause governs, e.g. security, testing, or architecture"
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

function capitalize(s: string): string {
  return s
    .replace(/[_-]/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
