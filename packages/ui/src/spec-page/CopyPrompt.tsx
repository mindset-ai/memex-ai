// spec-page redesign — the one Copy prompt button. Every hand-off to the coding agent
// uses it, so it is recognisable at a glance: the prompt mark, then what the prompt
// does. Filled when something is waiting on it (an open decision or comment, a failing
// criterion, a phase ready to move); outline when nothing is, or Memex cannot tell.
// After a copy it reads "Copied" for a moment, and the page's toast says where to paste.
import { useEffect, useRef, useState } from 'react';
import { useSpecPage } from './pageContext';
import { promptLabel, promptText, type PromptKey, type PromptVars } from './prompts';

/** A Scaffold prompt (by node id), filled for this Spec and item, as a Copy prompt button. */
export function ItemPrompt({ k, vars, waiting, fixed, large }: { k: PromptKey; vars?: PromptVars; waiting?: boolean; fixed?: boolean; large?: boolean }) {
  const page = useSpecPage();
  return <CopyPrompt label={promptLabel(k, vars)} text={promptText(page.model.doc, k, vars, page.orgBlocks)} waiting={waiting} fixed={fixed} large={large} />;
}

export function CopyPrompt({
  label,
  text,
  waiting = false,
  large = false,
  fixed = false,
}: {
  label: string;
  /** The exact text placed on the clipboard. */
  text: string;
  waiting?: boolean;
  large?: boolean;
  /** One width for every button in a column, so a list of steps lines up. */
  fixed?: boolean;
}) {
  const page = useSpecPage();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1400);
      page.toast(page.agentConnected ? 'Prompt copied — paste it into your coding agent' : 'Prompt copied. Connect your coding agent first, then paste it there.');
    } catch {
      page.showPrompt(text);
    }
  };
  return (
    <button
      type="button"
      data-testid="copy-prompt"
      aria-label={`Copy prompt: ${label}`}
      title={text}
      onClick={() => void copy()}
      className={`spec-cp ${waiting ? 'spec-cp-need' : ''} ${large ? 'spec-cp-lg' : ''} ${fixed ? 'spec-cp-fixed' : ''} ${copied ? 'spec-cp-copied' : ''}`}
    >
      <span className="spec-cp-g" aria-hidden="true">
        &gt;_
      </span>
      <span className="spec-cp-l">{copied ? 'Copied' : label}</span>
    </button>
  );
}
