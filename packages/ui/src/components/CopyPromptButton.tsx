// spec-697 dec-4: the one copy-prompt button. Every hand-off to a coding agent uses it.
//
// A click writes ONE short line to the clipboard at once (no dialog first) and opens a
// small card anchored to the button that shows exactly what was copied and where to paste
// it. The label and the line both come from the button's Scaffold node (std-23): the
// label from `label`, the line from `toButtonPrompt`, which never joins the Org's appends
// (spec-697 dec-3: the server serves those with the procedure the agent fetches). Nothing
// a person reads as a prompt is written here.
//
// The card (dec-4):
// - stays until Escape, a pointer press elsewhere, a scroll or resize, or another copy
//   button opening its own card; one card is open at a time, and no timer closes it;
// - is positioned like GlossaryTerm's pop-up (a portal, `position: fixed`, measured from
//   the trigger), kept inside the viewport and flipped above the trigger when there is
//   no room below;
// - leaves focus on the trigger (no dialog role, no focus trap); the trigger is
//   described by the card while it is open, and one persistent status region, shared by
//   every copy button, announces "Copied: <line>";
// - on a refused copy says so in an alert and leaves the line selected for Cmd+C / Ctrl+C.
//
// Three forms: a filled or outline agent button (TerminalIcon), the Spec page's segmented
// `>_` mark button, and a link inside a sentence.
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { BASE_SCAFFOLD, toButtonPrompt } from '@memex/shared';
import { Button } from './ui';
import { getCachedJourneyState } from '../journeys/journeyStateCache';

export interface CopyPromptButtonProps {
  /** The Prompt Button node in the Scaffold: its label and its copy line. */
  buttonId: string;
  /** Fills the node's `{token}`s, in the line and in the label (e.g. `{spec}`). */
  context: Record<string, unknown>;
  /** 'button' (default): the agent button. 'mark': the Spec page's `>_` button.
   *  'sentence': the label as a link inside `sentencePrefix` … `sentence`. */
  form?: 'button' | 'mark' | 'sentence';
  /** The button form's look. */
  variant?: 'agent' | 'agent-outline';
  /** The mark form: filled while something waits on it, larger, or fixed width. */
  waiting?: boolean;
  large?: boolean;
  fixed?: boolean;
  /** The sentence form's prose either side of the link. */
  sentencePrefix?: ReactNode;
  sentence?: ReactNode;
  /** The button form: show the label beside the mark (default true). */
  showLabel?: boolean;
  disabled?: boolean;
  /** Whether this person's coding agent has reached Memex. Unknown when absent: the
   *  session's last journey read decides, and with none the card says nothing more. */
  agentConnected?: boolean;
  /** After a successful copy, with the line copied. */
  onCopy?: (line: string) => void;
}

// ── One card open at a time ─────────────────────────────────────────────────────────

let openCardId: string | null = null;
const listeners = new Set<() => void>();

function setOpenCard(id: string | null) {
  openCardId = id;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ── The persistent status region ─────────────────────────────────────────────────────
//
// One region for every copy button on the page, mounted with the first button and kept
// until the last one goes, so it exists before its first announcement (a live region
// added together with its text is often not read out) and outlives every card.

const STATUS_ID = 'copy-prompt-status';
let statusUsers = 0;

function statusRegion(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  let el = document.getElementById(STATUS_ID);
  if (!el) {
    el = document.createElement('div');
    el.id = STATUS_ID;
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('data-testid', STATUS_ID);
    el.className = 'sr-only';
    document.body.appendChild(el);
  }
  return el;
}

function useStatusRegion() {
  useEffect(() => {
    statusUsers += 1;
    statusRegion();
    return () => {
      statusUsers -= 1;
      if (statusUsers === 0) document.getElementById(STATUS_ID)?.remove();
    };
  }, []);
}

function announce(message: string) {
  const el = statusRegion();
  if (!el) return;
  // Replacing the text node is a change even when the same line is copied twice.
  el.textContent = '';
  el.textContent = message;
}

// Lucide `terminal` glyph, the copy-prompt mark (spec-247 ac-15).
function TerminalIcon() {
  return (
    <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="4 17 10 11 4 5" />
      <line x1="12" y1="19" x2="20" y2="19" />
    </svg>
  );
}

function TickIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 flex-none text-status-success-text" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12l5 5 9-10" />
    </svg>
  );
}

function fill(template: string, context: Record<string, unknown>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (context[key] === undefined || context[key] === null ? match : String(context[key])));
}

function cachedAgentConnected(): boolean | undefined {
  const state = getCachedJourneyState();
  return state ? !!state.journeyMilestones?.mcpToolCalled : undefined;
}

/** Writes `line`, started inside the click so the browser counts it as the person's own
 *  gesture. A missing clipboard API (an insecure page) is a refusal like any other. */
function writeLine(line: string): Promise<void> {
  try {
    if (!navigator.clipboard?.writeText) return Promise.reject(new Error('Clipboard unavailable'));
    return navigator.clipboard.writeText(line);
  } catch (err) {
    return Promise.reject(err);
  }
}

type CardState = { line: string; refused: boolean };

export function CopyPromptButton({
  buttonId,
  context,
  form = 'button',
  variant = 'agent',
  waiting = false,
  large = false,
  fixed = false,
  sentencePrefix,
  sentence,
  showLabel = true,
  disabled = false,
  agentConnected,
  onCopy,
}: CopyPromptButtonProps) {
  const id = useId();
  const cardId = `${id}-card`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [card, setCard] = useState<CardState | null>(null);
  const openId = useSyncExternalStore(subscribe, () => openCardId, () => null);
  const open = card !== null && openId === id;

  useStatusRegion();

  // Another button took the one open card: forget ours.
  useEffect(() => {
    if (card && openId !== id) setCard(null);
  }, [openId, id, card]);

  // Close this card if it is still the open one when the button goes away.
  useEffect(
    () => () => {
      if (openCardId === id) setOpenCard(null);
    },
    [id],
  );

  const node = BASE_SCAFFOLD.promptButtons.find((b) => b.id === buttonId) ?? null;
  const line = node ? toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId, context }) : null;

  // Missing-node policy (spec-103 D-4): a typo'd buttonId is a wiring bug, loud in
  // dev and test, invisible in production.
  if (!node || line === null) {
    const message = `<CopyPromptButton>: no PromptButtonNode found for buttonId="${buttonId}"`;
    if (import.meta.env.DEV) throw new Error(message);
    console.error(message);
    return null;
  }

  const label = fill(node.label, context);
  const close = () => {
    setCard(null);
    if (openCardId === id) setOpenCard(null);
  };

  const copy = () => {
    const written = writeLine(line);
    written.then(
      () => {
        setOpenCard(id);
        setCard({ line, refused: false });
        announce(`Copied: ${line}`);
        onCopy?.(line);
      },
      () => {
        setOpenCard(id);
        setCard({ line, refused: true });
      },
    );
  };

  const connected = agentConnected ?? cachedAgentConnected();
  const cardEl = open && card && (
    <CopiedCard id={cardId} anchor={triggerRef} card={card} connected={connected} onClose={close} />
  );
  const describedBy = open ? cardId : undefined;

  if (form === 'sentence') {
    return (
      <>
        <p className="text-sm text-secondary">
          {sentencePrefix}
          <button
            ref={triggerRef}
            type="button"
            data-testid="copy-prompt"
            disabled={disabled}
            aria-describedby={describedBy}
            onClick={copy}
            className="rounded-sm font-medium text-agent underline underline-offset-2 hover:text-agent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-agent disabled:opacity-50 disabled:no-underline"
          >
            <span className="inline-flex items-baseline gap-1">
              <span className="self-center" aria-hidden="true">
                <TerminalIcon />
              </span>
              {label}
            </span>
          </button>
          {sentence !== undefined && ' '}
          {sentence}
        </p>
        {cardEl}
      </>
    );
  }

  if (form === 'mark') {
    return (
      <>
        <button
          ref={triggerRef}
          type="button"
          data-testid="copy-prompt"
          disabled={disabled}
          aria-describedby={describedBy}
          onClick={copy}
          className={`spec-cp cp-hit ${waiting ? 'spec-cp-need' : ''} ${large ? 'spec-cp-lg' : ''} ${fixed ? 'spec-cp-fixed' : ''} ${open && !card?.refused ? 'spec-cp-copied' : ''}`}
        >
          <span className="spec-cp-g" aria-hidden="true">
            &gt;_
          </span>
          <span className="spec-cp-l">{label}</span>
        </button>
        {cardEl}
      </>
    );
  }

  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        data-testid="copy-prompt"
        variant={variant}
        size="sm"
        disabled={disabled}
        aria-label={showLabel ? undefined : label}
        aria-describedby={describedBy}
        title={showLabel ? undefined : label}
        onClick={copy}
        className="cp-hit inline-flex items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-agent"
      >
        <TerminalIcon />
        {showLabel && <span>{label}</span>}
      </Button>
      {cardEl}
    </>
  );
}

// ── The card ─────────────────────────────────────────────────────────────────────────

const EDGE = 8;
const GAP = 8;

function CopiedCard({
  id,
  anchor,
  card,
  connected,
  onClose,
}: {
  id: string;
  anchor: React.RefObject<HTMLButtonElement | null>;
  card: CardState;
  connected: boolean | undefined;
  onClose: () => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  // Measure from the trigger, keep inside the viewport, flip above when there is no
  // room below.
  useLayoutEffect(() => {
    const trigger = anchor.current;
    const el = cardRef.current;
    if (!trigger || !el) return;
    const t = trigger.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let top = t.bottom + GAP;
    if (top + h > vh - EDGE && t.top - GAP - h >= EDGE) top = t.top - GAP - h;
    const left = Math.max(EDGE, Math.min(t.left, vw - w - EDGE));
    setPos({ top, left });
  }, [anchor, card]);

  // Close on Escape, a press outside the card and its trigger, a scroll or a resize.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (cardRef.current?.contains(target) || anchor.current?.contains(target))) return;
      onClose();
    };
    const onMove = () => onClose();
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [anchor, onClose]);

  // A refused copy leaves the line selected, ready for Cmd+C / Ctrl+C. Focus stays on
  // the trigger: a document selection does not need focus to be copied.
  useEffect(() => {
    if (!card.refused || !lineRef.current) return;
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(lineRef.current);
    selection.removeAllRanges();
    selection.addRange(range);
  }, [card]);

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      ref={cardRef}
      id={id}
      data-testid="copy-prompt-card"
      style={{ position: 'fixed', top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? 'visible' : 'hidden' }}
      className="z-[70] w-[24rem] max-w-[calc(100vw-1rem)] rounded-lg border border-edge bg-panel p-3 text-left text-sm text-primary shadow-lg motion-safe:animate-[cp-in_120ms_ease-out]"
    >
      {card.refused ? (
        <p role="alert" className="m-0 font-medium text-heading">
          Your browser blocked the copy. It&apos;s selected: press Cmd+C or Ctrl+C
        </p>
      ) : (
        <p className="m-0 flex items-center gap-1.5 font-medium text-heading">
          <TickIcon />
          Copied. Paste this into your coding agent:
        </p>
      )}
      <code
        ref={lineRef}
        data-testid="copy-prompt-line"
        className="mt-2 block select-all whitespace-pre-wrap wrap-break-word rounded-md border border-edge bg-surface px-3 py-2 font-mono text-[13px] leading-relaxed text-heading"
      >
        {card.line}
      </code>
      {!card.refused && (
        <p className="m-0 mt-2 text-xs text-muted">
          {connected === false ? 'Connect your coding agent first, then paste it there.' : 'Next time you can just type it.'}
        </p>
      )}
    </div>,
    document.body,
  );
}
