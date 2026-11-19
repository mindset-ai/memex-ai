// spec-630: the Features section of Memex settings. It lists every feature and why it is
// on. Admins can switch optional features; everyone else sees the same list read-only.

import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  MEMEX_FEATURE_DEFINITIONS,
  MEMEX_FEATURE_SLUGS,
  isFeatureOn,
  type MemexFeatureSlug,
  type MemexFeatureState,
} from '@memex/shared';
import { setMemexFeature } from '../../api/memexFeatures';
import { useHiddenFeatures } from '../../hooks/useIsFeatureHidden';
import { useMemexFeatures } from '../features/MemexFeatures';
import { useMilestonesSwitch } from '../milestones/MilestonesSwitch';
import { Alert } from '../ui/Alert';
import { MilestonesSettings } from './MilestonesSettings';

const ALWAYS_ON = [
  { label: 'Specs', description: 'The work you and your coding agent are doing.' },
  { label: 'Standards', description: 'The rules your work follows.' },
];

function reasonFor(state: MemexFeatureState | null, slug: MemexFeatureSlug): string {
  if (!isFeatureOn(state, slug)) return 'Off';
  switch (state?.features[slug]?.via) {
    case 'used':
      return 'On · came on when it was first used';
    case 'unlocked':
      return 'On · unlocked by your progress';
    case 'manual':
      return 'On · turned on by an administrator';
    default:
      return 'On';
  }
}

function Row({
  label,
  description,
  status,
  control,
  testId,
}: {
  label: string;
  description: string;
  status: string;
  control?: React.ReactNode;
  testId: string;
}) {
  return (
    <li className="flex items-center justify-between gap-6 p-3 rounded-lg border border-edge bg-card" data-testid={testId}>
      <div className="text-sm min-w-0">
        <span className="font-medium text-primary">{label}</span>
        <span className="block text-secondary">{description}</span>
        <span className="block text-xs text-muted mt-0.5" data-testid={`${testId}-status`}>
          {status}
        </span>
      </div>
      {control}
    </li>
  );
}

function FeatureSwitch({
  label,
  on,
  busy,
  onToggle,
  slug,
}: {
  label: string;
  on: boolean;
  busy: boolean;
  onToggle: () => void;
  slug: MemexFeatureSlug;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-busy={busy}
      aria-disabled={busy || undefined}
      onClick={onToggle}
      data-testid={`feature-switch-${slug}`}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-border transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent aria-disabled:opacity-50 aria-disabled:cursor-wait ${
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
  );
}

export function FeaturesSettings({ canManage }: { canManage: boolean }) {
  const { status, state, namespace, memex, memexId, replaceState } = useMemexFeatures();
  const milestones = useMilestonesSwitch();
  const hidden = useHiddenFeatures();
  const { hash } = useLocation();
  const sectionRef = useRef<HTMLElement>(null);
  const [pending, setPending] = useState<MemexFeatureSlug | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (hash === '#features' && status === 'ready') sectionRef.current?.scrollIntoView?.();
  }, [hash, status]);

  const toggle = async (slug: MemexFeatureSlug) => {
    if (pending || !namespace || !memex || !memexId) return;
    setPending(slug);
    setError(null);
    try {
      replaceState(await setMemexFeature(namespace, memex, memexId, slug, !isFeatureOn(state, slug)));
    } catch {
      setError(`Could not change ${MEMEX_FEATURE_DEFINITIONS[slug].label}. Try again.`);
    } finally {
      setPending(null);
    }
  };

  const slugs = MEMEX_FEATURE_SLUGS.filter((slug) => slug !== 'milestones' && !hidden.includes(slug));

  return (
    <section ref={sectionRef} id="features" className="space-y-4 border-t border-edge pt-6" data-testid="features-settings">
      <div>
        <h3 className="text-sm font-semibold text-heading">Features</h3>
        <p className="text-sm text-secondary mt-1">
          Choose what appears in this Memex's sidebar. Turning a feature off hides it and deletes nothing.
          {!canManage && ' An administrator of this Memex can change these.'}
        </p>
      </div>
      {status === 'unavailable' && (
        <Alert variant="danger" size="md">
          Could not read this Memex's features. Reload the page to try again.
        </Alert>
      )}
      {error && (
        <Alert variant="danger" size="md">
          {error}
        </Alert>
      )}
      {status === 'ready' && (
        <ul className="space-y-2">
          {ALWAYS_ON.map(({ label, description }) => (
            <Row
              key={label}
              label={label}
              description={description}
              status="Always on"
              testId={`feature-row-${label.toLowerCase()}`}
            />
          ))}
          {slugs.map((slug) => {
            const definition = MEMEX_FEATURE_DEFINITIONS[slug];
            return (
              <Row
                key={slug}
                label={definition.label}
                description={definition.description}
                status={reasonFor(state, slug)}
                testId={`feature-row-${slug}`}
                control={
                  canManage ? (
                    <FeatureSwitch
                      slug={slug}
                      label={definition.label}
                      on={isFeatureOn(state, slug)}
                      busy={pending === slug}
                      onToggle={() => void toggle(slug)}
                    />
                  ) : undefined
                }
              />
            );
          })}
          {!canManage && (
            <Row
              label={MEMEX_FEATURE_DEFINITIONS.milestones.label}
              description={MEMEX_FEATURE_DEFINITIONS.milestones.description}
              status={milestones.enabled ? 'On' : 'Off'}
              testId="feature-row-milestones"
            />
          )}
        </ul>
      )}
      {/* The existing switch, with its check dialog and tag group, moves here unchanged. */}
      {canManage && memexId && <MilestonesSettings memexId={memexId} />}
    </section>
  );
}
