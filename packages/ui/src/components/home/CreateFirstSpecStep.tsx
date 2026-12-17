// spec-421 — step 2 "Create your first spec". Split out from CreateSpecStep's Stage 2
// (spec-336/372). Completes on hasSpec. Simplified: no method/starting-point toggles;
// a blue CTA navigates to the Specs page with ?new=1 to open the New Spec dialog.
// spec-697 removed the collapsible sample-prompt helper: its long prompt lived outside the
// Scaffold (std-23), and this step is parked with the Home Canvas (unrouted).
import { useEffect, useRef, useState } from 'react';
import { StepDoneBadge } from './StepDoneBadge';
import { fetchJourneyStateApi } from '../../api/journey';
import { getCachedJourneyState } from '../../journeys/journeyStateCache';

export function CreateFirstSpecStep({
  preview = false,
  onComplete,
  onCreateInApp,
  onCtaClick,
}: {
  preview?: boolean;
  onComplete?: () => void;
  onCreateInApp?: () => void;
  onCtaClick?: (target: string) => void;
} = {}) {
  // spec-421 issue-2 — assess "done" BEFORE draw from the shared in-memory journey-state
  // (same read RootRedirect warmed at landing). A revisiting user who already has a spec
  // sees "Created your first spec" on the FIRST paint instead of the not-done card flipping
  // to done after an after-mount fetch (the in-Home flicker). doneRef/initRef start seeded
  // so the effect treats this as "already known, do not advance" (mirrors its first-read
  // revisiting branch). Cold (no cached assessment) → false, i.e. today's behaviour.
  const seededDone = !preview && !!getCachedJourneyState()?.journeyMilestones?.hasSpec;
  const [done, setDone] = useState(seededDone);
  const doneRef = useRef(seededDone);
  const initRef = useRef(seededDone);

  useEffect(() => {
    if (preview) return;
    let alive = true;
    const tick = async () => {
      try {
        const s = await fetchJourneyStateApi();
        if (!alive) return;
        const hasSpec = !!s.journeyMilestones?.hasSpec;
        // First read: if spec already exists the user is revisiting — show done but
        // do NOT advance (spec-336 dec-6: viewing never bumps you forward).
        if (!initRef.current) {
          initRef.current = true;
          if (hasSpec) {
            doneRef.current = true;
            setDone(true);
          }
          return;
        }
        if (hasSpec && !doneRef.current) {
          doneRef.current = true;
          setDone(true);
          setTimeout(() => onComplete?.(), 1400);
        }
      } catch {
        /* best-effort */
      }
    };
    void tick();
    const id = setInterval(() => void tick(), 4000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [preview, onComplete]);

  return (
    <div data-testid="journey-step-create-first-spec" className="animate-[panelIn_0.35s_ease] max-w-3xl">
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <h2 className="onboarding-heading">
            {done ? 'Created your first spec' : 'Create your first spec'}
          </h2>
        </div>
        {done && <StepDoneBadge label="Created" testId="create-first-spec-done" />}
      </div>

      {done ? (
        <p className="mb-6 text-xl font-medium leading-snug text-primary">
          Nice work — your first spec is in Memex. You&apos;re all set.
        </p>
      ) : (
        <>
          <p className="mb-8 text-xl font-medium leading-snug text-primary">
            Draft your first spec with your coding agent, or create it here in the app.
          </p>

          {/* Primary CTA — opens New Spec dialog on the Specs page via ?new=1 (dec-4). */}
          <button
            type="button"
            data-testid="create-first-spec-btn"
            onClick={() => {
              onCtaClick?.('create_spec');
              onCreateInApp?.();
            }}
            className="mb-8 inline-flex items-center gap-2 rounded-xl bg-accent px-6 py-3.5 text-base font-bold text-on-accent shadow-lg transition hover:bg-accent-hover"
          >
            Create your first spec
            <span aria-hidden>→</span>
          </button>

          <div className="mt-5" data-testid="create-first-spec-status">
            <div className="flex items-center gap-2.5 text-sm text-muted">
              <span className="h-2.5 w-2.5 flex-none animate-pulse rounded-full bg-accent" />
              Waiting for your agent to create the spec — this advances the moment it does.
            </div>
          </div>
        </>
      )}
    </div>
  );
}
