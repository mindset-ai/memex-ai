// spec-590 t-35 (ac-54) — the shared modal keyboard contract behind PromptButton's copy
// dialog and TagDialogShell, tested through the hook's own interface. The review's
// L3 and L8 points:
//   - the trap's first and last stops are the controls a keyboard can actually reach,
//     so a hidden, inert, tabindex="-1" or not-rendered control never becomes the
//     "last" one that Tab is meant to wrap from;
//   - the keydown listener is added once per open, not once per render, and Escape
//     still calls the newest onClose.

import { useRef, type ReactNode } from 'react';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { useDialogFocusTrap } from './useDialogFocusTrap';

const AC54 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-54';

function Panel({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocusTrap(ref, onClose);
  return (
    <div ref={ref} role="dialog" aria-label="Panel" tabIndex={-1}>
      {children}
    </div>
  );
}

function renderPanel(extra: ReactNode, onClose: () => void = () => {}) {
  return render(
    <div>
      <button type="button">Before on the page</button>
      <Panel onClose={onClose}>
        <button type="button">First</button>
        <button type="button">Last</button>
        {extra}
      </Panel>
      <button type="button">After on the page</button>
    </div>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useDialogFocusTrap skips controls a keyboard cannot reach (spec-590 ac-54, review L3)', () => {
  const unreachable: Array<[string, ReactNode]> = [
    ['the hidden attribute', <button key="x" type="button" hidden>Ghost</button>],
    ['inert', <div key="x" inert><button type="button">Ghost</button></div>],
    ['tabindex="-1"', <button key="x" type="button" tabIndex={-1}>Ghost</button>],
    ['display: none', <button key="x" type="button" style={{ display: 'none' }}>Ghost</button>],
    ['a display: none ancestor', <div key="x" style={{ display: 'none' }}><button type="button">Ghost</button></div>],
  ];

  it.each(unreachable)('a trailing control behind %s is not the last stop', async (_why, ghost) => {
    tagAc(AC54);
    const user = userEvent.setup();
    const { getByRole } = renderPanel(ghost);
    const first = getByRole('button', { name: 'First' });
    const last = getByRole('button', { name: 'Last' });

    last.focus();
    await user.tab();
    expect(document.activeElement).toBe(first);

    first.focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(last);
  });
});

describe('useDialogFocusTrap listens once per open (spec-590 ac-54, review L8)', () => {
  it('adds one keydown listener across re-renders, and Escape calls the newest onClose', async () => {
    tagAc(AC54);
    const user = userEvent.setup();
    const add = vi.spyOn(document, 'addEventListener');
    const closes = [vi.fn(), vi.fn(), vi.fn()];

    const { rerender } = render(
      <Panel onClose={closes[0]}>
        <button type="button">Only</button>
      </Panel>,
    );
    for (const onClose of closes.slice(1)) {
      rerender(
        <Panel onClose={onClose}>
          <button type="button">Only</button>
        </Panel>,
      );
    }
    expect(add.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(1);

    await user.keyboard('{Escape}');
    expect(closes[2]).toHaveBeenCalledTimes(1);
    expect(closes[0]).not.toHaveBeenCalled();
    expect(closes[1]).not.toHaveBeenCalled();
  });
});
