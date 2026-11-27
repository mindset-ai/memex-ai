// spec-651: per-Spec roles are gone — everyone who can write a Memex can do everything
// on every Spec in it, so there is no viewer posture to fetch. This is an INERT shim
// kept only because the Spec page files (pages/DocDocument*, spec-map/*), which
// spec-645 rebuilds, still import it: it always answers 'editor', never fetches, and
// is deleted with its last caller. Gate on org write access (canWrite), never on this.

/** The one value left: there is no reviewer posture. */
export type DocRole = 'editor';

export interface UseDocRole {
  myRole: DocRole;
  editors: never[];
  loading: false;
  refetch: () => void;
}

const NOOP = (): void => undefined;

export function useDocRole(_docId: string | null): UseDocRole {
  return { myRole: 'editor', editors: [], loading: false, refetch: NOOP };
}
