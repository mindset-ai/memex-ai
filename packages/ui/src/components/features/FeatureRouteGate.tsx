// spec-630: the guard on a switchable feature's page. Off is a display choice, so a page
// with content always opens, and a failed read opens it too. Only an empty, switched-off
// page is replaced by the explanation.

import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { MEMEX_FEATURE_DEFINITIONS, type MemexFeatureSlug } from '@memex/shared';
import { fetchFeatureContent, setMemexFeature } from '../../api/memexFeatures';
import { useMemexAdmin } from '../milestones/useMemexAdmin';
import { PageHeader } from '../PageHeader';
import { Alert } from '../ui/Alert';
import { Button } from '../ui/Button';
import { tenantPath } from '../../utils/tenantUrl';
import { useMemexFeatures } from './MemexFeatures';
import { useFirstRun } from './useFirstRun';

function FeatureOffNotice({ slug }: { slug: MemexFeatureSlug }) {
  const definition = MEMEX_FEATURE_DEFINITIONS[slug];
  const { namespace, memex, memexId, replaceState } = useMemexFeatures();
  const { isOrgAdmin, settingsHref } = useMemexAdmin();
  const firstRun = useFirstRun();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const turnOn = async () => {
    if (!namespace || !memex || !memexId) return;
    setBusy(true);
    setFailed(false);
    try {
      replaceState(await setMemexFeature(namespace, memex, memexId, slug, true));
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto px-6 py-6 space-y-4" data-testid="feature-off-notice" data-feature={slug}>
      <PageHeader title={definition.label} />
      <p className="text-sm text-secondary">{definition.description}</p>
      <p className="text-sm text-secondary">
        {definition.label} is switched off for this Memex. {definition.comesOn}
      </p>
      {definition.comesOn && (
        <p className="text-sm text-secondary">
          Much of this comes from your coding agent.{' '}
          <Link
            to={firstRun.active ? tenantPath('/home') : '/settings/integrations'}
            className="font-medium text-accent hover:underline"
          >
            Connect a coding agent
          </Link>
        </p>
      )}
      {isOrgAdmin ? (
        <Button type="button" onClick={() => void turnOn()} disabled={busy} data-testid="feature-off-turn-on">
          {busy ? 'Turning on…' : `Turn on ${definition.label}`}
        </Button>
      ) : (
        <p className="text-sm text-muted" data-testid="feature-off-ask-admin">
          An administrator of this Memex can turn it on
          {settingsHref ? (
            <>
              {' '}
              in{' '}
              <Link to={`${settingsHref}?tab=features`} className="font-medium text-accent hover:underline">
                Features
              </Link>
            </>
          ) : null}
          .
        </p>
      )}
      {failed && (
        <Alert variant="danger" size="md">
          Could not turn {definition.label} on. Try again.
        </Alert>
      )}
    </div>
  );
}

export function FeatureRouteGate({ slug, children }: { slug: MemexFeatureSlug; children: ReactNode }) {
  const { status, shows, namespace, memex, memexId } = useMemexFeatures();
  const off = status === 'ready' && !shows(slug);
  const [content, setContent] = useState<{ key: string; hasContent: boolean } | null>(null);
  const key = `${memexId}/${slug}`;

  useEffect(() => {
    if (!off || !namespace || !memex || !memexId) return;
    let cancelled = false;
    fetchFeatureContent(namespace, memex, memexId)
      .then((all) => {
        if (!cancelled) setContent({ key, hasContent: all[slug] === true });
      })
      .catch(() => {
        if (!cancelled) setContent({ key, hasContent: true });
      });
    return () => {
      cancelled = true;
    };
  }, [off, namespace, memex, memexId, slug, key]);

  if (status === 'loading') return null;
  if (!off) return <>{children}</>;
  if (content?.key !== key) return null;
  return content.hasContent ? <>{children}</> : <FeatureOffNotice slug={slug} />;
}
