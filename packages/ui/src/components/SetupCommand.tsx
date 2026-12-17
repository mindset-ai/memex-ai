// spec-693 dec-1 / spec-695 dec-3: the Claude Code one-paste command, wherever an install step
// is shown (Getting Started, Settings, the connect steps), rendered by AgentInstallPicker.
//
// It is shown in full with the token masked; Copy mints a setup token and copies the real
// command. Copying again mints again, which replaces an unused token on the server. The real
// token never stays on screen: it is shown only when the clipboard refused it, selected, so
// the person can copy it by hand.

import { useEffect, useRef, useState } from 'react';
import { fetchSetupCommand } from '../api/firstRunHome';
import { TOKEN_MASK, maskedSetupCommand, mcpUrl, type SetupShell } from '../utils/mcpUrl';
import { Button } from './ui';

const COPIED_MS = 2000;

const SHELLS: { id: SetupShell; label: string }[] = [
  { id: 'unix', label: 'macOS / Linux' },
  { id: 'windows', label: 'Windows' },
];

function thisComputersShell(): SetupShell {
  return typeof navigator !== 'undefined' && /^Win/i.test(navigator.platform ?? '') ? 'windows' : 'unix';
}

/**
 * Writes text that is still being fetched. Where the browser can take a pending clipboard
 * item, the write starts inside the click, so Safari does not refuse it once the mint returns.
 */
async function writeClipboard(text: Promise<string>): Promise<void> {
  const clipboard = navigator.clipboard;
  if (typeof ClipboardItem !== 'undefined' && typeof clipboard?.write === 'function') {
    const blob = text.then((value) => new Blob([value], { type: 'text/plain' }));
    await clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
    return;
  }
  await clipboard.writeText(await text);
}

function CopyIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15V5a2 2 0 0 1 2-2h10" />
    </svg>
  );
}

function TickIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12l5 5 9-10" />
    </svg>
  );
}

type CopyState = 'idle' | 'minting' | 'copied' | 'failed' | 'error';

export function SetupCommand({ onCopied }: { onCopied: () => void }) {
  const [shell, setShell] = useState<SetupShell>(thisComputersShell);
  const [command, setCommand] = useState<string | null>(null);
  const [state, setState] = useState<CopyState>('idle');
  const codeRef = useRef<HTMLElement | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const [before, after] = maskedSetupCommand(mcpUrl, shell).split(TOKEN_MASK);

  // A failed clipboard write leaves the real command selected, ready for the person to copy.
  useEffect(() => {
    if (state !== 'failed' || !codeRef.current) return;
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(codeRef.current);
    selection.removeAllRanges();
    selection.addRange(range);
  }, [state, command]);

  const chooseShell = (id: SetupShell) => {
    window.clearTimeout(timer.current);
    setShell(id);
    setCommand(null);
    setState('idle');
  };

  const copy = async () => {
    window.clearTimeout(timer.current);
    setState('minting');
    const minted = fetchSetupCommand().then((response) =>
      shell === 'windows' ? response.windowsCommand : response.command,
    );
    // Started inside the click, before the mint returns (see writeClipboard).
    const written = writeClipboard(minted);
    written.catch(() => undefined);
    try {
      setCommand(await minted);
    } catch {
      setState('error');
      return;
    }
    try {
      await written;
      setState('copied');
      onCopied();
      timer.current = window.setTimeout(() => setState('idle'), COPIED_MS);
    } catch {
      setState('failed');
    }
  };

  // The real command (and its token) is on screen only while the person has to copy it by hand.
  const shown = state === 'failed' ? command : null;
  const label =
    state === 'minting' ? 'Copying…' : state === 'copied' ? 'Copied' : state === 'failed' ? 'Select and copy' : 'Copy command';

  return (
    <div className="overflow-hidden rounded-xl border border-edge bg-zinc-900 p-4 sm:p-5" data-testid="home-setup-command">
      <code
        ref={codeRef}
        // Wraps at spaces; only an unbroken run longer than the line (a token) breaks inside.
        className="block whitespace-pre-wrap font-mono text-sm leading-relaxed text-zinc-100 [overflow-wrap:anywhere]"
        data-testid="home-setup-command-text"
        data-state={shown ? 'real' : 'masked'}
      >
        {shown ?? (
          <>
            {before}
            <span className="text-violet-300" title="Your personal sign-in token is added when you copy.">
              {TOKEN_MASK}
            </span>
            {after}
          </>
        )}
      </code>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Your computer" className="flex items-center gap-4 text-sm">
          {SHELLS.map(({ id, label: name }) => (
            <button
              key={id}
              type="button"
              aria-pressed={shell === id}
              disabled={state === 'minting'}
              onClick={() => chooseShell(id)}
              className={`inline-flex min-h-11 items-center rounded-sm underline-offset-4 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent ${
                shell === id ? 'text-zinc-100 underline' : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              {name}
            </button>
          ))}
        </div>
        <Button
          type="button"
          onClick={() => void copy()}
          disabled={state === 'minting'}
          className="inline-flex min-h-11 items-center gap-2 px-4"
        >
          {state === 'copied' ? <TickIcon /> : <CopyIcon />}
          <span aria-live="polite">{label}</span>
        </Button>
      </div>
      {state === 'error' && (
        <p role="alert" className="mt-3 text-sm text-red-300">
          We couldn't make your command. Try again in a few minutes.
        </p>
      )}
      {state === 'failed' && (
        <p className="mt-3 text-xs text-zinc-400">
          Your browser blocked the copy. The command is selected: copy it with your keyboard. It carries your
          personal sign-in token.
        </p>
      )}
    </div>
  );
}
