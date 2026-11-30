// spec-660 — the Spec's assets on the page: the designs, screenshots, diagrams and links
// an agent attached. They sit inside the sheet, beneath the title and before the first
// section, because they are part of the document; with none attached nothing renders.
//
// The page shows assets and never changes them (dec-4): adding one is the agent's job, so
// the list carries an "Attach to spec-N" copy prompt instead of an upload control (std-34).
//
// Images render only through <img> (an SVG's script never runs), from a short-lived signed
// URL the assets read hands out. When one expires the image errors and the list is read
// again, once per render of that URL.
import { useCallback, useRef, useState } from 'react';
import type { Asset } from '../api/assets';
import { TagDialogShell } from '../components/TagDialogShell';
import { Row, sectionTitle } from './SpecBlocks';
import { promptLabel, promptText } from './prompts';
import { useSpecPage } from './pageContext';

function kindWord(a: Asset): string {
  if (a.kind === 'link') return 'Link';
  if (a.kind === 'diagram') return a.contentType === 'image/svg+xml' ? 'SVG diagram' : 'Mermaid diagram';
  return 'Image';
}

/** An SVG diagram as an <img> source: rendered as an image, never inlined into the page. */
function svgDataUrl(text: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
}

function KindIcon({ kind }: { kind: Asset['kind'] }) {
  const common = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
  if (kind === 'link') {
    return (
      <svg {...common}>
        <path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5" />
        <path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5" />
      </svg>
    );
  }
  if (kind === 'diagram') {
    return (
      <svg {...common}>
        <rect x="3" y="3" width="7" height="6" rx="1.5" />
        <rect x="14" y="15" width="7" height="6" rx="1.5" />
        <path d="M6.5 9v4a2 2 0 0 0 2 2H14" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="9" cy="10" r="1.8" />
      <path d="m21 16-5-5-8 8" />
    </svg>
  );
}

function Thumb({ asset: a, onExpired }: { asset: Asset; onExpired: () => void }) {
  const box = 'flex h-9 w-12 shrink-0 items-center justify-center overflow-hidden rounded-sm border border-edge-subtle';
  if (a.kind === 'image' && a.status === 'ready' && a.readUrl) {
    return (
      <span className={`${box} bg-white`}>
        <img src={a.readUrl} alt="" loading="lazy" className="h-full w-full object-cover" onError={onExpired} />
      </span>
    );
  }
  // A diagram is drawn for a light page: show it on white so its lines and text read.
  if (a.kind === 'diagram' && a.contentType === 'image/svg+xml' && a.text) {
    return (
      <span className={`${box} bg-white`}>
        <img src={svgDataUrl(a.text)} alt="" className="h-full w-full object-contain p-0.5" />
      </span>
    );
  }
  return (
    <span className={`${box} bg-surface text-muted`}>
      <KindIcon kind={a.kind} />
    </span>
  );
}

function statusNote(a: Asset): string | null {
  if (a.status === 'pending') return 'Upload on its way';
  if (a.status === 'missing') return "Upload didn't arrive";
  if (a.kind === 'link' && a.mayNeedSignIn) return 'may need sign-in';
  return null;
}

function AssetRow({
  asset: a,
  sectionLabel,
  onOpen,
  onExpired,
}: {
  asset: Asset;
  sectionLabel: string | null;
  onOpen: (a: Asset) => void;
  onExpired: () => void;
}) {
  // One quiet line under the title: where it lives, then why to open it.
  const source = a.kind === 'link' ? (a.host ?? 'Link') : kindWord(a);
  const note = statusNote(a);
  const body = (
    <>
      <Thumb asset={a} onExpired={onExpired} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium leading-snug text-heading">{a.title}</span>
        <span className="block truncate text-[13px] leading-snug text-muted">
          {source}
          {a.purpose && <> · {a.purpose}</>}
          {note && <span className={a.status === 'missing' ? 'text-status-warning-text' : ''}> · {note}</span>}
        </span>
      </span>
    </>
  );
  const rowClass =
    'flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-1.5 text-left no-underline transition-colors hover:bg-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1';
  return (
    <li id={a.handle} data-testid="asset-row" title={a.handle} className="flex scroll-mt-24 items-center gap-2">
      {a.kind === 'link' && a.url ? (
        <a href={a.url} target="_blank" rel="noopener noreferrer" className={rowClass} aria-label={`${a.title} (opens in a new tab)`}>
          {body}
        </a>
      ) : a.status === 'ready' ? (
        <button type="button" className={rowClass} onClick={() => onOpen(a)} aria-label={`Open ${a.title}`}>
          {body}
        </button>
      ) : (
        <span className={rowClass}>{body}</span>
      )}
      {a.section && (
        <a href={`#${a.section}`} className="hidden shrink-0 pr-2 text-xs text-accent no-underline hover:underline sm:block">
          {sectionLabel ?? a.section}
        </a>
      )}
    </li>
  );
}

/** A quiet text button that copies the Scaffold's attach prompt (std-23), in place of the
 *  full Copy prompt button: the list is part of the document, not a step to act on. */
function AttachPrompt() {
  const page = useSpecPage();
  const vars = { itemHandle: page.model.doc.handle };
  const label = promptLabel('spec-attach-asset', vars);
  const copy = async () => {
    const text = promptText(page.model.doc, 'spec-attach-asset', vars, page.orgBlocks);
    try {
      await navigator.clipboard.writeText(text);
      page.toast(page.agentConnected ? 'Prompt copied — paste it into your coding agent' : 'Prompt copied. Connect your coding agent first, then paste it there.');
    } catch {
      page.showPrompt(text);
    }
  };
  return (
    <button
      type="button"
      onClick={() => void copy()}
      aria-label={`Copy prompt: ${label}`}
      className="inline-flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 font-mono text-xs text-muted hover:bg-surface hover:text-secondary"
    >
      <span aria-hidden="true">&gt;_</span>
      <span className="font-sans">{label}</span>
    </button>
  );
}

function AssetViewer({ asset: a, onClose, onExpired }: { asset: Asset; onClose: () => void; onExpired: () => void }) {
  const [showSource, setShowSource] = useState(a.kind === 'diagram' && a.contentType !== 'image/svg+xml');
  const footer = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {a.kind === 'diagram' && a.contentType === 'image/svg+xml' && (
        <button type="button" className="spec-ghost" onClick={() => setShowSource((v) => !v)}>
          {showSource ? 'Show diagram' : 'Show source'}
        </button>
      )}
      {a.kind === 'image' && a.readUrl && (
        <a href={a.readUrl} target="_blank" rel="noopener noreferrer" className="spec-ghost">
          Open original
        </a>
      )}
    </div>
  );
  return (
    <TagDialogShell title={a.title} testId="asset-viewer" onClose={onClose} footer={footer} width="wide">
      {a.purpose && <p className="m-0 mb-3 text-sm text-secondary">{a.purpose}</p>}
      {a.kind === 'image' && a.readUrl && (
        <img src={a.readUrl} alt={a.title} className="max-h-[70vh] w-full rounded-md border border-edge object-contain" onError={onExpired} />
      )}
      {a.kind === 'diagram' && a.text && !showSource && (
        <img src={svgDataUrl(a.text)} alt={a.title} className="max-h-[70vh] w-full rounded-md border border-edge bg-white object-contain p-2" />
      )}
      {a.kind === 'diagram' && a.text && showSource && (
        <pre className="m-0 max-h-[60vh] overflow-auto rounded-md border border-edge bg-surface p-3 text-[13px] leading-relaxed text-secondary">
          <code>{a.text}</code>
        </pre>
      )}
    </TagDialogShell>
  );
}

/** The Assets list: beneath the title, before the first section; nothing when empty. */
export function AssetsList({ assets, canWrite, onExpired }: { assets: Asset[]; canWrite: boolean; onExpired: () => void }) {
  const page = useSpecPage();
  const [open, setOpen] = useState<Asset | null>(null);
  // An image that fails to load has most likely outlived its signed URL: read the list
  // again for a fresh one, but only once per URL, so a broken image never loops.
  const retried = useRef(new Set<string>());
  const expired = useCallback(
    (a: Asset) => {
      if (!a.readUrl || retried.current.has(a.readUrl)) return;
      retried.current.add(a.readUrl);
      onExpired();
    },
    [onExpired],
  );
  if (assets.length === 0) return null;
  const sectionTitles = new Map(page.model.sections.map((sec) => [`s-${sec.seq}`, sectionTitle(sec)]));
  return (
    <section id="assets" aria-label="Assets" className="mt-6 scroll-mt-24">
      <Row>
        <div className="rounded-lg border border-edge-subtle p-1.5">
          <div className="flex items-center justify-between gap-3 px-2 pb-1 pt-0.5">
            <span className="text-xs font-semibold uppercase tracking-[0.06em] text-muted">
              Assets <span className="ml-1 font-normal tabular-nums">{assets.length}</span>
            </span>
            {canWrite && <AttachPrompt />}
          </div>
          <ul className="m-0 list-none p-0">
            {assets.map((a) => (
              <AssetRow key={a.id} asset={a} sectionLabel={a.section ? (sectionTitles.get(a.section) ?? null) : null} onOpen={setOpen} onExpired={() => expired(a)} />
            ))}
          </ul>
        </div>
      </Row>
      {open && <AssetViewer asset={assets.find((a) => a.id === open.id) ?? open} onClose={() => setOpen(null)} onExpired={() => expired(open)} />}
    </section>
  );
}
