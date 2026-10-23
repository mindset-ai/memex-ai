// spec-591 t-10 — the `warning` Button variant (Design & UX § Sign-off dialogs, "Severity,
// one rule for every sign-off dialog"): a sign-off dialog that carries a warning confirms
// with a warning-styled button, built from the existing status-warning tokens only — no
// new colour, never the danger styling. Untagged: it is a building block, and the dialogs
// that use it (t-11) carry the AC tags.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Button } from './Button';

const classesOf = (el: HTMLElement) => el.className.split(/\s+/).filter(Boolean);

describe('spec-591 — the warning Button variant', () => {
  it('is built from the status-warning tokens: background, border and text', () => {
    render(<Button variant="warning">Mark done, leaving 2 open</Button>);
    const classes = classesOf(screen.getByRole('button', { name: 'Mark done, leaving 2 open' }));
    expect(classes).toContain('bg-status-warning-bg');
    expect(classes).toContain('text-status-warning-text');
    expect(classes).toContain('border-status-warning-border');
  });

  it('uses no colour outside the status-warning tokens, and nothing of danger', () => {
    render(<Button variant="warning">Won't fix</Button>);
    const classes = classesOf(screen.getByRole('button', { name: "Won't fix" }));
    expect(classes.some((c) => c.includes('danger'))).toBe(false);
    // Every colour utility (bg-, text-, border- with a colour) names a status-warning token.
    const colour = classes.filter((c) => /^(hover:)?(bg|text|border)-(?!(xs|sm|base|lg|xl|\d))/.test(c) && c !== 'border');
    expect(colour.length).toBeGreaterThan(0);
    for (const c of colour) expect(c, c).toMatch(/status-warning-(bg|text|border)/);
  });

  it('keeps the shared base and size classes, so it sits beside the other footer buttons', () => {
    render(<Button variant="warning">Mark won't do</Button>);
    const classes = classesOf(screen.getByRole('button', { name: "Mark won't do" }));
    expect(classes).toEqual(expect.arrayContaining(['font-medium', 'rounded-lg', 'px-3', 'py-1.5', 'text-sm']));
  });
});
