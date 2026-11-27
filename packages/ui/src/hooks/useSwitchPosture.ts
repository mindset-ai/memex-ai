// spec-651: per-Spec roles are gone, so there is no posture to switch. An INERT shim
// kept only because the Spec page files (pages/DocDocument*, spec-map/*), which
// spec-645 rebuilds, still import it; deleted with its last caller.
import type { DocRole } from './useDocRole';

const NOOP = async (_target: DocRole): Promise<void> => undefined;

export function useSwitchPosture(_docId: string): (target: DocRole) => Promise<void> {
  return NOOP;
}
