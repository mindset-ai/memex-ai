// spec-662 t-1: the signup light/dark switch, and the one shared sun/moon source.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { ThemeProvider } from './ThemeContext';
import { ThemeSwitch } from './ThemeSwitch';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-662/acs/ac-${n}`;

function renderSwitch() {
  return render(
    <ThemeProvider>
      <ThemeSwitch />
    </ThemeProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = '';
});
afterEach(() => cleanup());

describe('ThemeSwitch', () => {
  it('is a labelled switch whose checked state means dark mode', () => {
    tagAc(AC(10));
    tagAc(AC(5));
    renderSwitch();
    const toggle = screen.getByRole('switch', { name: 'Dark mode' });
    expect(toggle).toHaveAttribute('aria-checked', 'false'); // dec-4: a new user starts light
    expect(screen.getByTestId('theme-switch')).toHaveTextContent('Dark mode');
  });

  it('flips the theme on click, on the page and in the saved store', async () => {
    tagAc(AC(8));
    tagAc(AC(4));
    renderSwitch();
    const toggle = screen.getByRole('switch', { name: 'Dark mode' });
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.classList.contains('light')).toBe(false);
    expect(localStorage.getItem('memex-theme')).toBe('dark');
  });

  it('a saved choice is what the next page load opens in, whichever it is', () => {
    tagAc(AC(8));
    tagAc(AC(4));
    tagAc(AC(12));
    tagAc(AC(11));
    for (const [stored, checked] of [['dark', 'true'], ['light', 'false']] as const) {
      localStorage.setItem('memex-theme', stored);
      const { unmount } = renderSwitch();
      expect(screen.getByRole('switch', { name: 'Dark mode' })).toHaveAttribute('aria-checked', checked);
      expect(document.documentElement.classList.contains(stored)).toBe(true);
      unmount();
    }
  });

  it('with nothing saved, a new user starts in light mode and that is saved', () => {
    tagAc(AC(12));
    tagAc(AC(11));
    renderSwitch();
    expect(document.documentElement.classList.contains('light')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(localStorage.getItem('memex-theme')).toBe('light');
  });

  it('toggles from the keyboard with Space and Enter', async () => {
    tagAc(AC(10));
    tagAc(AC(5));
    renderSwitch();
    const toggle = screen.getByRole('switch', { name: 'Dark mode' });
    toggle.focus();
    await userEvent.keyboard(' ');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await userEvent.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(localStorage.getItem('memex-theme')).toBe('light');
  });
});

// ac-9 / ac-3: the sun and moon live in ThemeIcon.tsx alone, so the sidebar button and the
// signup switch cannot drift apart.
describe('one source for the theme icon', () => {
  const SRC = resolve(__dirname, '..');
  const SUN = 'M12 3v2.25m6.364.386l-1.591 1.591';
  const MOON = 'M21.752 15.002A9.718 9.718 0 0118 15.75';

  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) return sources(p);
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
    });
  }

  it('only ThemeIcon.tsx carries the sun and moon paths', () => {
    tagAc(AC(9));
    tagAc(AC(3));
    const carriers = sources(SRC)
      .filter((p) => {
        const s = readFileSync(p, 'utf8');
        return s.includes(SUN) || s.includes(MOON);
      })
      .map((p) => relative(SRC, p));
    expect(carriers).toEqual(['components/ThemeIcon.tsx']);
  });

  it('the sidebar toggle and the signup switch both import it', () => {
    tagAc(AC(9));
    tagAc(AC(3));
    for (const file of ['components/AppShell.tsx', 'components/ThemeSwitch.tsx']) {
      expect(readFileSync(join(SRC, file), 'utf8')).toMatch(/from '\.\/ThemeIcon'/);
    }
  });
});

// dec-4 (ac-12): before React loads, index.html paints light unless 'dark' is stored, so a
// new user sees no dark flash and a dark-mode user sees no light one.
describe('index.html pre-paint theme', () => {
  const HTML = readFileSync(resolve(__dirname, '../../index.html'), 'utf8');

  function prePaint(stored: string | null): string {
    const tag = HTML.match(/<html[^>]*class="([^"]*)"/);
    const root = { className: tag ? tag[1] : '' } as { className: string };
    const prePaintBlock = HTML.match(/<script data-theme-prepaint>([\s\S]*?)<\/script>/);
    expect(prePaintBlock, 'index.html needs its data-theme-prepaint block').toBeTruthy();
    const prePaintSource = prePaintBlock![1];
    const fakeStorage = { getItem: (k: string) => (k === 'memex-theme' ? stored : null) };
    new Function('localStorage', 'document', prePaintSource)(fakeStorage, { documentElement: root });
    return root.className;
  }

  it('starts light when nothing is stored, and honours a stored theme', () => {
    tagAc(AC(12));
    tagAc(AC(11));
    expect(prePaint(null)).toBe('light');
    expect(prePaint('light')).toBe('light');
    expect(prePaint('dark')).toBe('dark');
  });
});
