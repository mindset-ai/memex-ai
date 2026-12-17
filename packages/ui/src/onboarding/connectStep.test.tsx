import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import { CreateSpecStep } from '../components/home/CreateSpecStep';

// spec-502 ac-9: the connect step honours std-34 — it provides a COPYABLE
// coding-agent handoff (the install command is a copy-to-clipboard block), never
// prose the user must transcribe. The wizard reuses this exact component (ac-15),
// so verifying it here verifies the wizard's connect gate honours the boundary.
//
// Rendered in `preview` mode so it does not poll journey-state (no network).
const AC_COPYABLE = 'mindset-prod/memex-building-itself/specs/spec-502/acs/ac-9';

describe('spec-502 ac-9: the reused connect step is copyable (std-34)', () => {
  it('renders the agent-install instructions with a copy affordance', () => {
    tagAc(AC_COPYABLE);
    render(<CreateSpecStep preview />);
    // spec-642: the shared install picker; for Claude Code (spec-695) a one-paste command
    // with its own Copy button...
    expect(screen.getByTestId('agent-install-picker')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy command' })).toBeInTheDocument();
    // ...and a coding-agent picker (claude-code is a first-class path). spec-695: the picker
    // is a group of radios, Claude Code chosen first.
    expect(screen.getByRole('group', { name: 'Your coding agent' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Claude Code' })).toBeChecked();
  });
});
