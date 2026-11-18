// spec-630: the current Memex's feature state, as the whole shell sees it.
//
//   loading     - the read is in flight: gated items stay out, so nothing flashes.
//   ready       - `state` is the Memex's state; null means every feature is on.
//   unavailable - no provider, or the read failed: everything shows, as it does today.
//
// One provider per tenant. It refetches when the Memex changes on the live stream or the
// stream reconnects, so a feature switched on elsewhere appears without a reload.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { isFeatureOn, type MemexFeatureSlug, type MemexFeatureState } from '@memex/shared';
import { fetchMemexFeatures } from '../../api/memexFeatures';
import { useDocChangeStream, type DocChange } from '../../hooks/useDocChangeStream';

export type MemexFeaturesStatus = 'loading' | 'ready' | 'unavailable';

export interface MemexFeaturesValue {
  status: MemexFeaturesStatus;
  namespace: string | null;
  memex: string | null;
  memexId: string | null;
  state: MemexFeatureState | null;
  manageable: boolean;
  /** Whether a gated surface for `slug` should show right now. */
  shows: (slug: MemexFeatureSlug) => boolean;
  /** Reflect a state the server just returned. */
  replaceState: (state: MemexFeatureState | null) => void;
}

const UNAVAILABLE: MemexFeaturesValue = {
  status: 'unavailable',
  namespace: null,
  memex: null,
  memexId: null,
  state: null,
  manageable: false,
  shows: () => true,
  replaceState: () => {},
};

const MemexFeaturesContext = createContext<MemexFeaturesValue>(UNAVAILABLE);

interface Loaded {
  tenant: string;
  status: 'ready' | 'unavailable';
  memexId: string | null;
  state: MemexFeatureState | null;
  manageable: boolean;
}

export function MemexFeaturesProvider({
  namespace,
  memex,
  children,
}: {
  namespace: string | undefined;
  memex: string | undefined;
  children: ReactNode;
}) {
  const tenant = namespace && memex ? `${namespace}/${memex}` : null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // Only the newest read may land, so a slow older response cannot undo a newer one.
  const latestRead = useRef(0);

  const read = useCallback(
    (fresh: boolean) => {
      if (!namespace || !memex || !tenant) return;
      const id = ++latestRead.current;
      fetchMemexFeatures(namespace, memex, { fresh })
        .then((features) => {
          if (id === latestRead.current) setLoaded({ tenant, status: 'ready', ...features });
        })
        .catch(() => {
          if (id !== latestRead.current) return;
          // A failed refresh keeps what is on screen; only a first read falls back.
          setLoaded((prev) =>
            prev?.tenant === tenant && prev.status === 'ready'
              ? prev
              : { tenant, status: 'unavailable', memexId: null, state: null, manageable: false },
          );
        });
    },
    [namespace, memex, tenant],
  );

  useEffect(() => {
    read(false);
    return () => {
      latestRead.current++;
    };
  }, [read]);

  const onChange = useCallback(
    (changes: DocChange[] | null) => {
      if (changes === null || changes.some((change) => change.entity === 'memex')) read(true);
    },
    [read],
  );
  // Capped so a burst of test events cannot hold back the change that unlocks a feature.
  useDocChangeStream(tenant ? null : undefined, onChange, { maxWaitMs: 200 });

  const replaceState = useCallback(
    (state: MemexFeatureState | null) => {
      latestRead.current++;
      setLoaded((prev) => (prev?.tenant === tenant ? { ...prev, status: 'ready', state } : prev));
    },
    [tenant],
  );

  const value = useMemo<MemexFeaturesValue>(() => {
    if (!tenant) return UNAVAILABLE;
    const current = loaded?.tenant === tenant ? loaded : null;
    const status: MemexFeaturesStatus = current?.status ?? 'loading';
    const state = current?.state ?? null;
    return {
      status,
      namespace: namespace ?? null,
      memex: memex ?? null,
      memexId: current?.memexId ?? null,
      state,
      manageable: current?.manageable ?? false,
      shows: (slug) => status === 'unavailable' || (status === 'ready' && isFeatureOn(state, slug)),
      replaceState,
    };
  }, [loaded, tenant, namespace, memex, replaceState]);

  return <MemexFeaturesContext.Provider value={value}>{children}</MemexFeaturesContext.Provider>;
}

export function useMemexFeatures(): MemexFeaturesValue {
  return useContext(MemexFeaturesContext);
}
