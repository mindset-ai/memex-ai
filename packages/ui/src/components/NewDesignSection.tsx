import { setNewDesignOn, useNewDesign } from '../design/newDesign';
import { useTelemetry } from '../hooks/useTelemetry';

// spec-578 t-1 — the opt-in switch for the new design, on the personal settings page
// (dec-12: Memex settings is administrators-only, and the choice is this browser's,
// not one Memex's). Turning it on changes only what this user sees in this browser
// (dec-8 / dec-9). Every change is counted (dec-11, std-35): the new state and the
// surface, nothing else, so adoption and turn-backs can be read before step 2.
export function NewDesignSection() {
  const on = useNewDesign();
  const { track } = useTelemetry(true);

  const onToggle = () => {
    const next = !on;
    setNewDesignOn(next);
    track('new_design.toggled', { state: next ? 'on' : 'off', surface: 'profile' });
  };

  return (
    <section className="space-y-4" data-testid="new-design">
      <div className="flex items-start justify-between gap-6">
        <div>
          <h3 id="new-design-heading" className="text-sm font-semibold text-heading">
            New design
          </h3>
          <p className="text-sm text-secondary mt-1">
            Try the new look: new typography everywhere, and Spec pages that open at their
            current phase with a map of decisions, criteria, tasks and issues. It changes
            Memex only for you, in this browser, and you can turn it off at any time.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby="new-design-heading"
          onClick={onToggle}
          data-testid="new-design-toggle"
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-border transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent ${
            on ? 'bg-accent' : 'bg-muted'
          }`}
        >
          <span
            aria-hidden="true"
            className={`inline-block h-4 w-4 rounded-full bg-surface shadow-sm transition-transform ${
              on ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </div>
    </section>
  );
}
