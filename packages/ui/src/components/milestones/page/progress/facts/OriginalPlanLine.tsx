// spec-590 t-17 — the original plan line (dec-1, ac-12): "Original plan · recorded
// <date>, when the milestone started · N Specs · N ACs · target <date>", exactly as the
// server wrote it into `originalPlan.text`. It is never shown bare: with no original plan
// there is no line at all, never the label alone.

import type { MilestoneOriginalPlan } from '../../../../../api/milestones';

export function OriginalPlanLine({ plan }: { plan: MilestoneOriginalPlan | null }) {
  if (!plan) return null;
  return (
    <p data-testid="milestone-original-plan" className="text-sm text-secondary">
      {plan.text}
    </p>
  );
}
