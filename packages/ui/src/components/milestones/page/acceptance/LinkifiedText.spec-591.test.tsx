// spec-591 t-12 — evidence notes are plain text, with http(s) links made clickable
// (s-3 § Security; dec-7):
//
//   ac-30  a person adds evidence notes "with links": only http(s) URLs become links, each
//          opening in a new tab with rel="noopener noreferrer"; nothing in a note is ever
//          rendered as HTML or markdown.

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import { LinkifiedText, splitLinks } from './LinkifiedText';

const AC30 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-30';

describe('LinkifiedText', () => {
  it('turns an https link into a new-tab link with noopener (ac-30)', () => {
    tagAc(AC30);
    render(<LinkifiedText text="Added by Pat Example, 21 Oct: Demo at https://example.test/run/1." />);
    const link = screen.getByRole('link', { name: 'https://example.test/run/1' });
    expect(link).toHaveAttribute('href', 'https://example.test/run/1');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    // The trailing full stop stays text, not part of the link.
    expect(screen.getByText(/Demo at/).textContent).toBe('Added by Pat Example, 21 Oct: Demo at https://example.test/run/1.');
  });

  it('links plain http too, and several links in one note (ac-30)', () => {
    tagAc(AC30);
    render(<LinkifiedText text="See http://a.test/x and (https://b.test/y)" />);
    expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['http://a.test/x', 'https://b.test/y']);
  });

  it('never links another scheme (ac-30)', () => {
    tagAc(AC30);
    render(<LinkifiedText text="javascript:alert(1) data:text/html,hi ftp://c.test/z mailto:a@b.test" />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(splitLinks('javascript:alert(1)')).toEqual([{ kind: 'text', text: 'javascript:alert(1)' }]);
  });

  it('renders markup as the characters typed, never as HTML (ac-30)', () => {
    tagAc(AC30);
    const { container } = render(<LinkifiedText text={'<img src=x onerror=alert(1)> <b>bold</b> **md**'} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(container.textContent).toBe('<img src=x onerror=alert(1)> <b>bold</b> **md**');
  });

  it('does not let a quote or angle bracket ride into a link (ac-30)', () => {
    tagAc(AC30);
    render(<LinkifiedText text={'https://d.test/a"onmouseover="x <https://e.test/b>'} />);
    expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['https://d.test/a', 'https://e.test/b']);
  });

  it('never links a URL whose shown host is not where it goes (userinfo) (ac-30)', () => {
    tagAc(AC30);
    render(<LinkifiedText text="Log in at https://bank.test@evil.test/login now" />);
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('drops invisible format characters from a link, so its text cannot be reordered (ac-30)', () => {
    tagAc(AC30);
    const rlo = String.fromCharCode(0x202e);
    render(<LinkifiedText text={`Get https://x.test/a${rlo}fdp.exe`} />);
    const link = screen.getByRole('link');
    expect(link.textContent).toBe('https://x.test/afdp.exe');
    expect(link.textContent).not.toContain(rlo);
  });

  it('keeps balanced parentheses inside a link, and drops an unbalanced closing one (ac-30)', () => {
    tagAc(AC30);
    render(<LinkifiedText text="See https://w.test/wiki/Foo_(bar) and (https://w.test/x)" />);
    expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual(['https://w.test/wiki/Foo_(bar)', 'https://w.test/x']);
  });

  it('lays a link out left to right, so a bidi override before it cannot reverse it (ac-30)', () => {
    tagAc(AC30);
    const rlo = String.fromCharCode(0x202e);
    render(<LinkifiedText text={`See ${rlo}https://x.test/report.pdf`} />);
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('dir', 'ltr');
    expect(link.textContent).toBe('https://x.test/report.pdf');
  });

  it('drops control characters from a link too (ac-30)', () => {
    tagAc(AC30);
    const bell = String.fromCharCode(0x07);
    render(<LinkifiedText text={`https://x.test/a${bell}b`} />);
    expect(screen.getByRole('link').textContent).toBe('https://x.test/ab');
  });
});
