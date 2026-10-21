// spec-590 t-14 — what the Milestones settings check found (dec-12, dec-13, ac-33).
//
// The headline is the server's own summary, shown unchanged: "Renames N tags (used on M
// Specs)", "Ready", or "Update these first". Under "Update these first" comes every
// clash the server listed, each naming its tags and the Specs to fix; anything the
// server capped (clashes at 50, a name clash's Specs at 20) is counted, never dropped
// in silence. Rendered as plain text: titles and tag labels are never markup.

import { Link, useLocation } from 'react-router-dom';
import type { MilestoneSettingClash, MilestoneSettingSpec, MilestoneSettingsCheck } from '../../api/milestones';
import { parseTenantFromPathname, tenantPathFor } from '../../utils/tenantUrl';

function useDocHref(): (spec: MilestoneSettingSpec) => string | null {
  const { pathname } = useLocation();
  const tenant = parseTenantFromPathname(pathname);
  return (spec) => {
    // An archived document has no live page to fix it on; name it without a link.
    if (!tenant || spec.archived) return null;
    const base = spec.docType === 'spec' ? '/specs' : '/docs';
    return tenantPathFor(tenant.namespace, tenant.memex, `${base}/${encodeURIComponent(spec.handle)}`);
  };
}

function ClashSpec({ spec, href }: { spec: MilestoneSettingSpec; href: string | null }) {
  return (
    <li className="text-sm text-secondary">
      {href ? (
        <Link to={href} className="font-mono text-xs text-accent hover:underline">
          {spec.handle}
        </Link>
      ) : (
        <span className="font-mono text-xs">{spec.handle}</span>
      )}{' '}
      <span>{spec.title}</span>
      {spec.archived && <span className="text-muted"> (archived)</span>}
    </li>
  );
}

function Clash({ clash, docHref }: { clash: MilestoneSettingClash; docHref: (s: MilestoneSettingSpec) => string | null }) {
  const moreSpecs = clash.specCount - clash.specs.length;
  return (
    <li className="space-y-1.5 rounded-lg border border-edge bg-card p-3">
      <p className="text-sm text-primary">{clash.message}</p>
      <div className="flex flex-wrap gap-1.5">
        {clash.tags.map((tag) => (
          <span key={tag.id} className="rounded-full border border-edge px-2 py-0.5 font-mono text-xs text-secondary">
            {tag.label}
          </span>
        ))}
      </div>
      {clash.specs.length > 0 && (
        <ul className="space-y-0.5">
          {clash.specs.map((spec) => (
            <ClashSpec key={spec.id} spec={spec} href={docHref(spec)} />
          ))}
        </ul>
      )}
      {moreSpecs > 0 && <p className="text-xs text-muted">{`and ${moreSpecs} more Specs`}</p>}
    </li>
  );
}

export function MilestonesCheckResult({ check }: { check: MilestoneSettingsCheck }) {
  const docHref = useDocHref();
  const moreClashes = check.clashCount - check.clashes.length;
  return (
    <div className="space-y-3" aria-live="polite" data-testid="milestones-check-result">
      <p
        className={`text-sm font-medium ${check.ok ? 'text-status-success-text' : 'text-status-warning-text'}`}
        data-testid="milestones-check-summary"
      >
        {check.summary}
      </p>
      {!check.ok && check.clashes.length > 0 && (
        <ul className="space-y-2 max-h-72 overflow-y-auto" data-testid="milestones-clash-list">
          {check.clashes.map((clash, i) => (
            <Clash key={`${clash.kind}-${clash.tags.map((t) => t.id).join('-')}-${i}`} clash={clash} docHref={docHref} />
          ))}
        </ul>
      )}
      {moreClashes > 0 && <p className="text-xs text-muted">{`and ${moreClashes} more clashes`}</p>}
    </div>
  );
}
