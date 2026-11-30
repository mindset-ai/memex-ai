// spec-662: the light/dark switch on "Set up your workspace", where a newcomer gives their
// name and confirms their organisation and Memex (dec-5: not on the sign-in form). It holds no state of its own: it reads and flips ThemeContext, so the
// choice lands in the same per-browser store the sidebar theme button uses and stays
// the app's theme from then on (dec-2).
//
// dec-3: the sidebar's own sun and moon (ThemeIcon) flank a role="switch" track, with a
// visible "Dark mode" label. The icon for the current mode is lit in the accent colour,
// the other muted, so the state reads without the label.
import { useTheme } from './ThemeContext';
import { MoonIcon, SunIcon } from './ThemeIcon';

export function ThemeSwitch({ className = '' }: { className?: string }) {
  const { theme, toggleTheme } = useTheme();
  const isDark = theme === 'dark';

  return (
    <div
      data-testid="theme-switch"
      className={`inline-flex items-center gap-2 rounded-full border border-edge bg-card px-3 py-1.5 shadow-sm ${className}`}
    >
      <span className={isDark ? 'text-muted' : 'text-accent'}>
        <SunIcon />
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={isDark}
        aria-label="Dark mode"
        title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
        onClick={toggleTheme}
        data-testid="theme-switch-toggle"
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-edge transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent ${
          isDark ? 'bg-accent' : 'bg-muted'
        }`}
      >
        <span
          aria-hidden="true"
          className={`inline-block h-4 w-4 rounded-full bg-surface shadow-sm transition-transform ${
            isDark ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </button>
      <span className={isDark ? 'text-accent' : 'text-muted'}>
        <MoonIcon />
      </span>
      <span aria-hidden="true" className="text-xs font-medium text-secondary">
        Dark mode
      </span>
    </div>
  );
}
