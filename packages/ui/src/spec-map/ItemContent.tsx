// spec-578 t-15 — what an item IS, in the new Spec page's Detail panel: the content the
// tabbed page's panels show for it, beside the map's own facts (handle, state, links).
//
//   decision (ac-47)  its context, every option with its trade-offs (the chosen one
//                     marked), its resolution, the ACs it spawned with their state, its
//                     facet pills — for every reader. An editor picks among the options
//                     in "What you can do here" (ItemActions), which then carries them:
//                     they are listed here only when that picker is absent, so no option
//                     reads twice.
//
// Every field is already in the view model; nothing is fetched here.
import type { ReactNode } from 'react';
import type { AcWithVerification } from '../api/acs';
import type { Decision } from '../api/types';
import { DecisionAcStrip } from '../components/DecisionAcStrip';
import { DecisionMarkdown } from '../components/DecisionMarkdown';
import { FacetPills } from '../components/FacetPills';
import { MarkdownText } from '../components/chat/MarkdownText';
import { decisionPickable, type ActionTarget } from './ItemActions';

interface Props {
  target: ActionTarget;
  /** The Spec's ACs: a decision's spawned ones are read from their parents. */
  acs: AcWithVerification[];
  gateOverrides?: number;
  reopens?: number;
  canEdit: boolean;
  /** Open another item (a spawned AC) on the map. */
  onOpenItem: (id: string) => void;
}

export function ItemContent({ target, acs, gateOverrides, reopens, canEdit, onOpenItem }: Props) {
  if (target.kind !== 'decision') return null;
  return (
    <DecisionContent
      decision={target.decision}
      acs={acs}
      gateOverrides={gateOverrides}
      reopens={reopens}
      showOptions={!decisionPickable(target.decision, canEdit)}
      onOpenItem={onOpenItem}
    />
  );
}

function DecisionContent({
  decision,
  acs,
  gateOverrides,
  reopens,
  showOptions,
  onOpenItem,
}: {
  decision: Decision;
  acs: AcWithVerification[];
  gateOverrides?: number;
  reopens?: number;
  showOptions: boolean;
  onOpenItem: (id: string) => void;
}) {
  const options = decision.options ?? [];
  const chosen = decision.status === 'resolved' ? decision.chosenOptionIndex : null;
  return (
    <div className="mt-3 space-y-3 text-sm">
      <FacetPills facetKeys={decision.facetKeys} />
      {decision.context && (
        <Block label="Context" testid="decision-context">
          <DecisionMarkdown>{decision.context}</DecisionMarkdown>
        </Block>
      )}
      {decision.resolution && (
        <Block label="Decision" testid="decision-resolution">
          <DecisionMarkdown>{decision.resolution}</DecisionMarkdown>
        </Block>
      )}
      {showOptions && options.length > 0 && (
        <Block label="Options">
          <ul className="space-y-1.5">
            {options.map((opt, idx) => (
              <li
                key={idx}
                data-testid="decision-option"
                data-chosen={idx === chosen ? 'true' : undefined}
                className={`rounded-md border px-2 py-1.5 ${idx === chosen ? 'border-edge-strong bg-overlay' : 'border-edge-subtle'}`}
              >
                <p className="text-primary">
                  {opt.label}
                  {idx === chosen && <span className="ml-1.5 text-xs text-muted">· chosen</span>}
                </p>
                {opt.trade_offs && (
                  <MarkdownText inline={false} className="item-md mt-0.5 text-xs text-muted">
                    {opt.trade_offs}
                  </MarkdownText>
                )}
              </li>
            ))}
          </ul>
        </Block>
      )}
      <DecisionAcStrip
        acs={acs}
        decisionId={decision.id}
        gateOverrides={gateOverrides}
        reopens={reopens}
        onJumpToAc={onOpenItem}
      />
    </div>
  );
}

function Block({ label, testid, children }: { label: string; testid?: string; children: ReactNode }) {
  return (
    <section data-testid={testid}>
      <h4 className="map-colhead font-game">{label}</h4>
      {children}
    </section>
  );
}
