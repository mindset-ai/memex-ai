// spec-591 t-11 — Specs left and Out of scope (Design & UX § Sign off; dec-11, dec-12).
//
// Specs left is spec-590's SpecRow list: every member Spec not Done, in board order, as the
// server sends it, with the phase pill. A paused one also carries the Paused pill and its
// "paused by <name>, <date>: <reason>" line (dec-11); a Verify one reads "Waiting on
// verify" (the server's `detail`). Every row offers Won't do and Move to milestone, to a
// writer only. With nothing left, the server's "All Specs are Done.".
//
// Out of scope lists, struck through below it, the Specs marked won't do, moved out,
// removed by a plain tag removal (dec-15) and archived elsewhere, each with the server's
// line ("Won't do: <reason>", "Moved to <milestone>: <reason>", "Removed: <reason>",
// "Archived by <name>: <reason>"). Those rows are drawn in SpecRow's
// shape rather than by SpecRow: the read carries no phase for them (the Spec has left the
// work), and SpecRow's pill is the phase. The kind takes the pill's place instead.

import type { ReactNode, RefObject } from 'react';
import type { MilestoneLeftoverSpec, MilestoneOutOfScopeSpec } from '../../../../api/milestones';
import { MapGlyph } from '../../../../spec-map/MapGlyph';
import { tenantPath } from '../../../../utils/tenantUrl';
import { Button } from '../../../ui/Button';
import { SectionHeading } from '../SectionHeading';
import { SpecRow } from '../SpecRow';
import { PausedPill } from './SignOffBits';

export type LeftoverAct = 'wontDo' | 'move';

export interface SpecsLeftProps {
  leftovers: readonly MilestoneLeftoverSpec[];
  outOfScope: readonly MilestoneOutOfScopeSpec[];
  nothingLeftText: string | null;
  canWrite: boolean;
  onAct: (act: LeftoverAct, spec: MilestoneLeftoverSpec) => void;
  /** The section, focused after a leftover is settled (its row may be gone). */
  sectionRef: RefObject<HTMLElement | null>;
}

const OUT_KIND: Record<MilestoneOutOfScopeSpec['kind'], string> = {
  wont_do: "Won't do",
  archived: 'Archived',
  moved: 'Moved',
  removed: 'Removed',
};

/** The row's muted note: the Paused pill and its line (dec-11), and "Waiting on verify". */
function leftoverDetail(spec: MilestoneLeftoverSpec): ReactNode {
  const lines = [spec.paused?.text, spec.detail].filter((l): l is string => Boolean(l));
  if (!spec.paused && lines.length === 0) return undefined;
  return (
    <>
      {spec.paused && <PausedPill />}
      {spec.paused && lines.length > 0 && ' '}
      {lines.join(' · ')}
    </>
  );
}

function LeftoverActions({ spec, onAct }: { spec: MilestoneLeftoverSpec; onAct: SpecsLeftProps['onAct'] }) {
  return (
    <span className="flex flex-none gap-1.5">
      <Button type="button" variant="secondary" size="sm" aria-label={`Won't do: ${spec.handle}`} onClick={() => onAct('wontDo', spec)}>
        Won't do
      </Button>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        aria-label={`Move to milestone: ${spec.handle}`}
        onClick={() => onAct('move', spec)}
      >
        Move to milestone
      </Button>
    </span>
  );
}

function OutOfScopeRow({ spec }: { spec: MilestoneOutOfScopeSpec }) {
  return (
    <li
      data-testid={`signoff-out-${spec.handle}`}
      data-handle={spec.handle}
      className="flex items-center gap-3 rounded-lg border border-edge-subtle bg-page px-3 py-2.5 opacity-75"
    >
      <MapGlyph kind="spec" state="ghost" size={18} />
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted wrap-break-word">
          <span className="font-mono">{spec.handle}</span>
          {' · '}
          {spec.text}
        </p>
        <p data-testid="signoff-out-title" className="truncate text-sm text-secondary line-through">
          {spec.title}
        </p>
      </div>
      <span className="flex-none rounded-full border border-edge-subtle px-2 py-0.5 text-[11px] font-medium text-muted">
        {OUT_KIND[spec.kind]}
      </span>
    </li>
  );
}

export function SpecsLeft({ leftovers, outOfScope, nothingLeftText, canWrite, onAct, sectionRef }: SpecsLeftProps) {
  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-labelledby="signoff-specs-left-heading"
      className="space-y-2 focus:outline-hidden"
    >
      <SectionHeading id="signoff-specs-left-heading">
        Specs left
      </SectionHeading>
      {leftovers.length > 0 ? (
        <ul aria-labelledby="signoff-specs-left-heading" className="space-y-1.5">
          {leftovers.map((spec) => (
            <SpecRow
              key={spec.id}
              testId={`signoff-leftover-${spec.handle}`}
              handle={spec.handle}
              title={spec.title}
              phase={spec.phase}
              linkTo={tenantPath(`/specs/${spec.handle}`)}
              detail={leftoverDetail(spec)}
              actions={canWrite ? <LeftoverActions spec={spec} onAct={onAct} /> : undefined}
            />
          ))}
        </ul>
      ) : (
        nothingLeftText && <p className="text-sm text-secondary">{nothingLeftText}</p>
      )}
      {outOfScope.length > 0 && (
        <div className="space-y-1.5 pt-2">
          <h3 id="signoff-out-of-scope-heading" className="text-xs font-semibold text-muted">
            Out of scope
          </h3>
          <ul aria-labelledby="signoff-out-of-scope-heading" className="space-y-1.5">
            {outOfScope.map((spec) => (
              <OutOfScopeRow key={spec.id} spec={spec} />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
