// The Standards agent's render_navigate (surface 'standard') lands here. Until this
// hook, no Standards page listened: the tool answered "navigated", the agent told the
// person it had moved them, and the page stayed put.
//
// A ref naming a Standard (`std-N`, alone or inside a canonical ref) opens it; a ref
// naming a clause (`cl-M`) scrolls to that clause and highlights it, on the Standard
// already open or on the one the same ref names.
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useOptionalChat } from '../components/ChatContext';
import { tenantPath } from '../utils/tenantUrl';

const CLAUSE_HASH = /^#cl-(\d+)$/;

export function parseStandardRef(ref: string): { std?: string; clause?: number } {
  const std = /\bstd-(\d+)\b/.exec(ref)?.[1];
  const clause = /\bcl-(\d+)\b/.exec(ref)?.[1];
  return { std: std ? `std-${std}` : undefined, clause: clause ? Number(clause) : undefined };
}

function highlightClause(seq: number): boolean {
  const row = document.querySelector<HTMLElement>(`[data-testid="clause-row-cl-${seq}"]`);
  if (!row) return false;
  row.scrollIntoView({ behavior: 'smooth', block: 'center' });
  row.classList.add('ring-2', 'ring-accent', 'rounded');
  window.setTimeout(() => row.classList.remove('ring-2', 'ring-accent', 'rounded'), 2500);
  return true;
}

/**
 * @param openStandard the handle of the Standard on screen (`std-N`), or undefined on the list.
 * @param ready true once that Standard's clauses have rendered, so a clause can be found.
 */
export function useStandardNavigation(openStandard: string | undefined, ready: boolean): void {
  const navigate = useNavigate();
  const scaffoldNav = useOptionalChat()?.scaffoldNav ?? null;
  const consumed = useRef(scaffoldNav?.seq ?? null);

  useEffect(() => {
    if (!scaffoldNav || scaffoldNav.seq === consumed.current) return;
    consumed.current = scaffoldNav.seq;
    const { surface, ref } = scaffoldNav.target;
    if (surface !== 'standard' || !ref) return;
    const { std, clause } = parseStandardRef(ref);
    const target = std ?? openStandard;
    if (!target) return;
    if (target !== openStandard) {
      navigate(tenantPath(`/standards/${target}`) + (clause ? `#cl-${clause}` : ''));
      return;
    }
    if (clause) highlightClause(clause);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scaffoldNav?.seq]);

  // Arriving with #cl-M (from the list, or a shared link): highlight once the clauses render.
  useEffect(() => {
    if (!ready || !openStandard) return;
    const m = CLAUSE_HASH.exec(window.location.hash);
    if (m) highlightClause(Number(m[1]));
  }, [ready, openStandard]);
}
