import { type ReactNode, useEffect, useRef, useState } from 'react';
import { SeatsWarningBanner } from './upgrade/SeatsWarningBanner';
import { Link, NavLink, useLocation, useMatch } from 'react-router-dom';
import { useAuth } from './AuthContext';
import { Logo } from './Logo';
import { useTheme } from './ThemeContext';
import { useDriftInboxCount } from '../hooks/useDriftInboxCount';
// Parked with the Home Canvas (the "come back" dot lived on the /home nav item):
// import { useJourneyGraduated } from '../hooks/useJourneyGraduated';
import { useMyIssuesCount } from '../hooks/useMyIssuesCount';
import { useQaReportsUnreadCount } from '../hooks/useQaReports';
import { useHiddenFeatures } from '../hooks/useIsFeatureHidden';
import { MemexSwitcher } from './MemexSwitcher';
import { InviteMembersDialog } from './InviteMembersDialog';
import { PublicAuthButtons, ReadOnlyBadge } from './PublicAccessControls';
import { GettingStartedCard } from './GettingStartedCard';
import { useOnboardingWizardEnabled } from '../onboarding/flag';
import { useMemexAccess } from '../hooks/useMemexAccess';
import { emailPreviewEnabled } from '../utils/devTools';
import { HeaderSlotProvider, useHeaderSlotContent } from './HeaderSlot';
import { SearchTrigger } from './SearchTrigger';
import { Avatar } from './ui/Avatar';
import { useWhatsNew } from './whats-new/WhatsNewContext';
import { useMilestonesSwitch } from './milestones/MilestonesSwitch';
import { useMemexFeatures } from './features/MemexFeatures';
import { useFirstRun } from './features/useFirstRun';
import { MEMEX_FEATURE_SLUGS, isFeatureOn, type MemexFeatureSlug } from '@memex/shared';
import {
  getCurrentTenant,
  parseTenantFromPathname,
  resolveNavTo,
} from '../utils/tenantUrl';

// Strip the leading /<namespace>/<memex> from a pathname so we can match
// the in-tenant suffix against the NAV_LINKS' `to` / `altPaths` values.
function stripTenantPrefix(pathname: string): string {
  const t = getCurrentTenant();
  if (!t) return pathname;
  const prefix = `/${t.namespace}/${t.memex}`;
  if (pathname === prefix) return '/';
  if (pathname.startsWith(`${prefix}/`)) return pathname.slice(prefix.length);
  return pathname;
}

// Resolve an in-tenant path to a concrete URL using the current pathname AND
// the session memberships. Prefers, in order: (1) the tenant in the URL, (2)
// the user's memex inside the namespace in the URL when the memex segment is
// missing (e.g. on the NamespaceHome `/<ns>/` "pick a Memex" page), and (3)
// the user's default landing tenant when the URL is fully flat. Pure helper
// so it can be exercised without rendering — `useNavTo` below is the React
// wrapper that pulls session + location from context.
interface NavLinkDef {
  to: string;
  label: string;
  icon: ReactNode;
  altPaths?: readonly string[];
  // spec-146 t-3: when set, the link is hidden for every user whose session has
  // this slug in `hiddenFeatures` (server-driven feature-hide, dec-1 Option B).
  feature?: string;
  // spec-630: when set, the link follows this Memex's feature state.
  memexFeature?: MemexFeatureSlug;
  // spec-303 — a flat, user-level link (e.g. /home): used verbatim, NOT expanded
  // to /<ns>/<mx>/... by resolveNavTo. The surface is the same across all memexes.
  flat?: boolean;
}

// spec-498: Brain — the whole-vault knowledge graph (facets, standards, specs,
// decisions + drift). It's the memex's default landing (the tenant index route) and
// leads the sidebar as a standalone item ABOVE the Principles group (the slot the
// parked Home Canvas used to hold), so it owns the bare `/` altPath for the highlight.
const BRAIN_NAV_LINK: NavLinkDef = {
  to: '/trails',
  label: 'Trails',
  altPaths: ['/'],
  memexFeature: 'trails',
  icon: (
    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
      <circle cx="12" cy="5" r="2" />
      <circle cx="5" cy="12" r="2" />
      <circle cx="19" cy="12" r="2" />
      <circle cx="12" cy="19" r="2" />
      <path strokeLinecap="round" d="M10.6 6.4L6.4 10.6M13.4 6.4l4.2 4.2M6.4 13.4l4.2 4.2M17.6 13.4l-4.2 4.2" />
    </svg>
  ),
};

// spec-631: Home in the new experience. Shown until the agent's first result, and for as
// long as someone stays on the page that shows that result. spec-634: it is called Getting
// Started, and keeps its /home address so existing links still work.
const FIRST_RUN_HOME_NAV_LINK: NavLinkDef = {
  to: '/home',
  label: 'Getting Started',
  icon: (
    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 12l9-9 9 9M5 10v10a1 1 0 001 1h3v-5a1 1 0 011-1h2a1 1 0 011 1v5h3a1 1 0 001-1V10" />
    </svg>
  ),
};

// Home Canvas nav item PARKED — the per-memex Brain replaces the flat /home
// destination for now. Restore this const (and its render site + the journey
// "come back" dot below) to bring the Home tab back.
// spec-303 — the Home Canvas: the top nav item and a user-level (flat) destination,
// identical across all of a user's Memexes (dec-2). `flat` keeps it at /home.
// `feature: 'home'` plugs it into the server-driven hide list (HIDDEN_FEATURES)
// so the whole surface can be hidden per-env (e.g. prod) while it's live on int —
// the same mechanism as Pulse/Scaffold. The route is gated in App.tsx to match.
// const HOME_NAV_LINK: NavLinkDef = {
//   to: '/home',
//   label: 'Home',
//   flat: true,
//   feature: 'home',
//   icon: (
//     <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
//       <path strokeLinecap="round" strokeLinejoin="round" d="M3 12l9-9 9 9M5 10v10a1 1 0 001 1h3v-5a1 1 0 011-1h2a1 1 0 011 1v5h3a1 1 0 001-1V10" />
//     </svg>
//   ),
// };

// spec-260 t-11 (revised spec-498): the sidebar is now Brain (standalone lead) then
// three labelled groups. PRINCIPLES holds the reference/working artifacts (Specs,
// Standards, Skills); IN-BOXES holds the attention surfaces that carry unread /
// open-count badges (Drift, Issues, QA Reports); OPERATIONS holds the instrumentation
// + configuration surfaces (Pulse, Insights, Scaffold) — the tools you reach for
// occasionally to watch and tune the workspace, not the daily flow.
const PRINCIPLES_NAV_LINKS: ReadonlyArray<NavLinkDef> = [
  {
    to: '/specs',
    label: 'Specs',
    // Legacy `/briefs`, `/missions`, and `/strategies` URLs route to the same
    // SpecList — kept here so the active-nav highlight still lights up when
    // the user lands via a bookmarked old URL (the 301 lives server-side).
    altPaths: ['/briefs', '/missions', '/strategies'],
    icon: (
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M3.055 11A9 9 0 1113 21.945M15 21l3-3m0 0l-3-3m3 3H9" />
      </svg>
    ),
  },
  {
    to: '/standards',
    label: 'Standards',
    icon: (
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16l3.5-2 3.5 2 3.5-2 3.5 2z" />
      </svg>
    ),
  },
  // spec-300 t-6: Skills — reusable SKILL.md docs the agent can pick up. Sits
  // beside Standards as a Principles surface (both are living reference docs).
  {
    to: '/skills',
    label: 'Skills',
    memexFeature: 'skills',
    icon: (
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
      </svg>
    ),
  },
  // Decisions tab — hidden until the page is implemented. The Decisions page
  // currently shows a "Coming soon" placeholder; bring this back when the
  // cross-Spec decisions view ships.
  // {
  //   to: '/decisions',
  //   label: 'Decisions',
  //   icon: (
  //     <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
  //       <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
  //     </svg>
  //   ),
  // },
];

// spec-590 t-14: Milestones sits directly under Specs, and only while the Memex's
// Milestones switch is on (Design & UX § Memex settings; ac-10/ac-38: with it off,
// people see no milestone navigation). Its `/milestones/ms-N` pages keep it active.
const MILESTONES_NAV_LINK: NavLinkDef = {
  to: '/milestones',
  label: 'Milestones',
  icon: (
    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M5 21V4m0 0h11l-2 4 2 4H5" />
    </svg>
  ),
};

/** The Natives group, with Milestones slotted in directly after Specs when the switch is on. */
function nativesNavLinks(milestonesOn: boolean): ReadonlyArray<NavLinkDef> {
  if (!milestonesOn) return PRINCIPLES_NAV_LINKS;
  return PRINCIPLES_NAV_LINKS.flatMap((link) =>
    link.to === '/specs' ? [link, MILESTONES_NAV_LINK] : [link],
  );
}

// spec-260 t-11: the IN-BOXES group — every surface here carries a count badge
// (open drift items, my open issues, unread QA reports).
const INBOX_NAV_LINKS: ReadonlyArray<NavLinkDef> = [
  {
    to: '/drift',
    label: 'Drift',
    memexFeature: 'drift',
    icon: (
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
      </svg>
    ),
  },
  {
    to: '/issues',
    label: 'Build Issues',
    memexFeature: 'issues',
    icon: (
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
      </svg>
    ),
  },
  // spec-260 (dec-5): QA Reports — the workspace-wide feed of build-session QA
  // reports, one row per session. Same server-driven hiddenFeatures gate as
  // Pulse/Insights; carries the per-user unread badge (dec-6).
  {
    to: '/qa-reports',
    label: 'QA Reports',
    feature: 'qa-reports',
    memexFeature: 'qa-reports',
    icon: (
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6M9 8h1m4.5-5.5H7a2 2 0 00-2 2v15a2 2 0 002 2h10a2 2 0 002-2V8z" />
        <path strokeLinecap="round" strokeLinejoin="round" d="M14 2.5V8h5.5" />
      </svg>
    ),
  },
];

// spec-498: the OPERATIONS group — the instrumentation + configuration surfaces you
// reach for occasionally to watch and tune the workspace (Pulse = activity, Insights
// = analytics, Scaffold = agent/project config), distinct from the daily reference
// artifacts (Principles) and the attention queues (In-boxes). Each keeps its own
// server-driven hiddenFeatures gate.
const OPERATIONS_NAV_LINKS: ReadonlyArray<NavLinkDef> = [
  {
    to: '/pulse',
    label: 'Pulse',
    feature: 'pulse',
    memexFeature: 'pulse',
    icon: (
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 12h4l2 6 4-12 2 6h6" />
      </svg>
    ),
  },
  // spec-179 (ac-14): Insights — per-memex spec analytics charts.
  {
    to: '/insights',
    label: 'Insights',
    feature: 'insights',
    memexFeature: 'insights',
    icon: (
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M4 20V10m6 10V4m6 16v-7" />
        <path strokeLinecap="round" d="M3 20h18" />
      </svg>
    ),
  },
  {
    to: '/scaffold',
    label: 'Scaffold',
    feature: 'scaffold',
    memexFeature: 'scaffold',
    icon: (
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16M8 3v18M16 3v18" />
      </svg>
    ),
  },
];

interface UserMenuUser {
  name: string;
  email: string;
  // spec-574: the user's avatar choices, rendered by the shared Avatar.
  avatarLabel?: string | null;
  avatarColor?: string | null;
}

// spec-456 — icons for the account menu rows, in the heroicons-outline
// convention already used in this file (the theme toggle, InvitePersonIcon):
// w-4 h-4, fill:none, stroke:currentColor so each icon follows its row's
// text-secondary→text-primary hover colour. Module-level so they're defined
// once, not re-created per render.
const MENU_ICON_CLASS = 'w-4 h-4 flex-none';

// The "What's New" gift, split into an unwrappable lid + a hidden sparkle
// (both animated by the .wn-* rules in index.css on group hover/focus).
function WhatsNewGiftIcon() {
  return (
    <svg
      className={MENU_ICON_CLASS}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="4" y="11" width="16" height="9" rx="1.6" />
      <line x1="12" y1="11" x2="12" y2="20" />
      <path
        className="wn-sparkle"
        d="M12 12.4l0.7 1.6 1.6 0.7-1.6 0.7-0.7 1.6-0.7-1.6-1.6-0.7 1.6-0.7z"
        stroke="#ffb020"
        fill="#ffb020"
      />
      <g className="wn-lid">
        <rect x="3" y="7.2" width="18" height="4.6" rx="1.4" />
        <line x1="12" y1="7.2" x2="12" y2="11.8" />
        <path d="M9.3 7.2c-1.6 0-2.6-1-2.6-2.2S7.6 2.8 9 2.8c1.7 0 2.6 2.2 3 4.4" />
        <path d="M14.7 7.2c1.6 0 2.6-1 2.6-2.2S16.4 2.8 15 2.8c-1.7 0-2.6 2.2-3 4.4" />
      </g>
    </svg>
  );
}

function SettingsGearIcon() {
  return (
    <svg className={MENU_ICON_CLASS} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.324.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 011.37.49l1.296 2.247a1.125 1.125 0 01-.26 1.431l-1.003.827c-.293.24-.438.613-.431.992a6.759 6.759 0 010 .255c-.007.378.138.752.43.992l1.005.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 01-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.57 6.57 0 01-.22.128c-.331.183-.581.495-.644.869l-.213 1.28c-.09.543-.56.941-1.11.941h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 01-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 01-1.369-.49l-1.297-2.247a1.125 1.125 0 01.26-1.431l1.004-.827c.292-.24.437-.613.43-.992a6.932 6.932 0 010-.255c.007-.378-.138-.752-.43-.992l-1.004-.827a1.125 1.125 0 01-.26-1.43l1.297-2.247a1.125 1.125 0 011.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.087.22-.128.332-.183.582-.495.644-.869l.214-1.28z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  );
}

function KeyIcon() {
  return (
    <svg className={MENU_ICON_CLASS} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 5.25a3 3 0 013 3m3 0a6 6 0 01-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.17.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 1121.75 8.25z" />
    </svg>
  );
}

function OrgBuildingIcon() {
  return (
    <svg className={MENU_ICON_CLASS} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 21h16.5M4.5 3h15M5.25 3v18m13.5-18v18M9 6.75h1.5m-1.5 3h1.5m-1.5 3h1.5m3-6H15m-1.5 3H15m-1.5 3H15M9 21v-3.375c0-.621.504-1.125 1.125-1.125h3.75c.621 0 1.125.504 1.125 1.125V21" />
    </svg>
  );
}

function IntegrationsLinkIcon() {
  return (
    <svg className={MENU_ICON_CLASS} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244" />
    </svg>
  );
}

function PlayCircleIcon() {
  return (
    <svg className={MENU_ICON_CLASS} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M15.91 11.672a.375.375 0 010 .656l-5.603 3.113a.375.375 0 01-.557-.328V8.887c0-.286.307-.466.557-.327l5.603 3.112z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  );
}

// spec-537 t-1: a plain person glyph for "My profile". InvitePersonIcon (below) is
// the same figure PLUS a "+", which reads "invite someone" — wrong verb for this row.
function PersonIcon() {
  return (
    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.5 20.118a7.5 7.5 0 0115 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.5-1.632z"
      />
    </svg>
  );
}

function LogoutIcon() {
  return (
    <svg className={MENU_ICON_CLASS} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15M12 9l-3 3m0 0l3 3m-3-3h12.75" />
    </svg>
  );
}

// spec-460: desktop-download + book-a-call icons for the account-menu fallback rows.
function DesktopDownloadIcon() {
  return (
    <svg className={MENU_ICON_CLASS} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75} aria-hidden="true">
      <rect x="2.75" y="4" width="18.5" height="12.5" rx="2" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M8 20.5h8M12 16.5v4" />
    </svg>
  );
}

function BookCallIcon() {
  return (
    <svg className={MENU_ICON_CLASS} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75} aria-hidden="true">
      <rect x="3" y="4.5" width="18" height="16" rx="2" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 9.5h18M8 2.5v4M16 2.5v4" />
    </svg>
  );
}

// One shared row style so every account-menu item matches (was duplicated on
// each Link/button). Danger variant reddens Sign out on hover so a destructive
// action reads differently from the settings links above it.
const USER_MENU_ITEM_CLASS =
  'flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm rounded-md transition-colors text-secondary hover:text-primary hover:bg-overlay';
const USER_MENU_DANGER_CLASS =
  'flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm rounded-md transition-colors text-secondary hover:text-status-danger-text hover:bg-overlay';

function UserMenuDivider() {
  return <div role="separator" className="my-1 border-t border-edge" />;
}

function UserMenuLink({
  to,
  icon,
  onClick,
  testId,
  children,
}: {
  to: string;
  icon: ReactNode;
  onClick: () => void;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <Link to={to} onClick={onClick} data-testid={testId} className={USER_MENU_ITEM_CLASS}>
      {icon}
      {children}
    </Link>
  );
}

// spec-456 — the What's New row's click flourish: a short confetti burst drawn
// from the gift icon before the What's New popup opens. Purely decorative, so
// it fails safe: a no-op under prefers-reduced-motion, and wherever the canvas
// 2D context is unavailable (e.g. jsdom in unit tests, canvas.getContext → null).
function burstWhatsNewConfetti(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  const prefersReduced =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (prefersReduced) return;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    // jsdom (no canvas pkg) throws "Not implemented" here; treat as no-op.
    return;
  }
  if (!ctx) return;

  const colors = ['#ff6b3d', '#ffc94d', '#2fbfa8', '#5b7cfa'];
  const cx = canvas.width / 2;
  const cy = canvas.height / 2;
  const count = 16;
  const particles = Array.from({ length: count }, (_, i) => {
    const angle = (Math.PI * 2 * i) / count + Math.random() * 0.4;
    const speed = 1.6 + Math.random() * 1.8;
    return {
      x: cx,
      y: cy,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 1.2,
      size: 2.5 + Math.random() * 2,
      color: colors[i % colors.length],
      rot: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.4,
    };
  });

  const DURATION = 650;
  const start = performance.now();
  function frame(now: number) {
    const elapsed = now - start;
    const life = Math.max(0, 1 - elapsed / DURATION);
    ctx!.clearRect(0, 0, canvas!.width, canvas!.height);
    for (const p of particles) {
      p.vy += 0.09;
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.vr;
      ctx!.save();
      ctx!.globalAlpha = life;
      ctx!.translate(p.x, p.y);
      ctx!.rotate(p.rot);
      ctx!.fillStyle = p.color;
      ctx!.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
      ctx!.restore();
    }
    if (elapsed < DURATION) {
      requestAnimationFrame(frame);
    } else {
      ctx!.clearRect(0, 0, canvas!.width, canvas!.height);
    }
  }
  requestAnimationFrame(frame);
}

// Bottom-of-sidebar identity card. Click avatar/name to open the menu (account
// configuration + sign out). Theme toggle is a sibling button — visually next
// to the avatar but a separate action.
function SidebarUserCard({
  user,
  showOrgConfig,
  orgConfigHref,
  showMemexSettings,
  memexSettingsHref,
  showMemexKeys,
  memexKeysHref,
  onLogout,
  isDark,
  onToggleTheme,
}: {
  user: UserMenuUser;
  showOrgConfig: boolean;
  orgConfigHref: string;
  // spec-141 dec-5: per-Memex Settings is reached from here now the sidebar
  // gear is gone. Tenant-scoped + admin-gated, so it only appears when the
  // current Memex is one this user administers.
  showMemexSettings: boolean;
  memexSettingsHref: string;
  // spec-129 dec-8 (t-12): per-Memex emission keys — a member-level surface,
  // separate from the admin-only Settings entry above. Shown to any WRITING
  // member of the current Memex (not just admins); the server role-scopes what
  // each member sees / can revoke.
  showMemexKeys: boolean;
  memexKeysHref: string;
  onLogout: () => void;
  isDark: boolean;
  onToggleTheme: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  // spec-200: this card is the fly-home target for the What's New ribbon, and
  // hosts the "What's New" menu item that re-opens the popup.
  const {
    available: whatsNewAvailable,
    hasUnseen: whatsNewHasUnseen,
    openPopup: openWhatsNew,
    registerMenuAnchor,
  } = useWhatsNew();

  useEffect(() => {
    registerMenuAnchor(wrapperRef.current);
    return () => registerMenuAnchor(null);
  }, [registerMenuAnchor]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="relative flex items-center gap-2" ref={wrapperRef}>
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex-1 min-w-0 flex items-center gap-2 px-2 py-1.5 rounded-lg transition-colors hover:bg-card-hover text-left"
      >
        {/* spec-574: the user's one avatar, the same as everyone else sees. */}
        <Avatar person={user} size="lg" decorative />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium truncate text-primary">{user.name}</p>
          <p className="text-xs text-muted truncate">{user.email}</p>
        </div>
      </button>
      <button
        onClick={onToggleTheme}
        className="flex-none p-1.5 rounded-lg transition-colors text-secondary hover:text-primary hover:bg-card-hover"
        title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      >
        {isDark ? (
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v2.25m6.364.386l-1.591 1.591M21 12h-2.25m-.386 6.364l-1.591-1.591M12 18.75V21m-4.773-4.227l-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0z" />
          </svg>
        ) : (
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M21.752 15.002A9.718 9.718 0 0118 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 003 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 009.002-5.998z" />
          </svg>
        )}
      </button>
      {open && (
        // spec-456 — grouped into four sections divided by rules: notification,
        // then the settings/config cluster, then help, then the account exit.
        // Every row carries a leading icon; Sign out is set apart with a danger
        // hover. No item is added, removed, or re-routed vs. the flat list.
        <div className="absolute left-0 right-0 bottom-full mb-2 z-40 rounded-lg shadow-xl py-1 px-1 border bg-card-hover border-edge">
          {whatsNewAvailable && (
            <>
              <button
                data-testid="user-menu-whats-new"
                onClick={(e) => {
                  // The gift's confetti fires from its own icon canvas — but only
                  // when there's an unread entry (spec-456), so re-opening the popup
                  // for already-seen notes stays quiet. Then the What's New popup
                  // opens (behaviour unchanged from the flat menu).
                  if (whatsNewHasUnseen) {
                    burstWhatsNewConfetti(e.currentTarget.querySelector('canvas'));
                  }
                  setOpen(false);
                  openWhatsNew();
                }}
                className={`group ${USER_MENU_ITEM_CLASS}`}
              >
                <span className="relative flex-none">
                  <WhatsNewGiftIcon />
                  <canvas
                    data-testid="user-menu-whats-new-confetti"
                    aria-hidden="true"
                    width={72}
                    height={72}
                    className="pointer-events-none absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2"
                  />
                </span>
                What's New
              </button>
              <UserMenuDivider />
            </>
          )}
          {showMemexSettings && (
            <UserMenuLink to={memexSettingsHref} icon={<SettingsGearIcon />} onClick={() => setOpen(false)}>
              Memex settings
            </UserMenuLink>
          )}
          {showMemexKeys && (
            <UserMenuLink to={memexKeysHref} icon={<KeyIcon />} onClick={() => setOpen(false)}>
              Memex keys
            </UserMenuLink>
          )}
          {showOrgConfig && (
            <UserMenuLink to={orgConfigHref} icon={<OrgBuildingIcon />} onClick={() => setOpen(false)}>
              Org configuration
            </UserMenuLink>
          )}
          <UserMenuLink to="/settings/integrations" icon={<IntegrationsLinkIcon />} onClick={() => setOpen(false)}>
            Integrations
          </UserMenuLink>
          <UserMenuDivider />
          {/* spec-226 t-6: internal email-preview gallery, gated off prod. */}
          {emailPreviewEnabled() && (
            <UserMenuLink
              to="/email-preview"
              icon={<PlayCircleIcon />}
              testId="user-menu-email-preview"
              onClick={() => setOpen(false)}
            >
              Email preview
            </UserMenuLink>
          )}
          {/* spec-507: since the first-run gate was retired this is the ONLY way into the
              intro video from inside the app — so it must keep resolving (std-34: no menu
              entry promising a surface the app can't show). The old `?rewatch=1` parameter
              is dropped; the page has one mode now. */}
          <UserMenuLink
            to="/welcome"
            icon={<PlayCircleIcon />}
            testId="user-menu-watch-video"
            onClick={() => setOpen(false)}
          >
            Watch intro video
          </UserMenuLink>
          {/* spec-460: long-tail fallbacks for the two CTAs — always present so
              dismissing the Getting Started card never loses either action. External
              marketing-site links (download page + booking alias), new tab. */}
          <a
            href="https://www.memex.ai/download?src=account-menu"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="user-menu-download-app"
            onClick={() => setOpen(false)}
            className={USER_MENU_ITEM_CLASS}
          >
            <DesktopDownloadIcon />
            Download desktop app
          </a>
          <a
            href="https://www.memex.ai/book-a-call?src=account-menu"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="user-menu-book-a-call"
            onClick={() => setOpen(false)}
            className={USER_MENU_ITEM_CLASS}
          >
            <BookCallIcon />
            Book a call
          </a>
          {/* spec-537 ac-7: the user's own profile — the account menu's only route to
              editing your own display name (dec-1: /settings/profile, never a flat
              /profile). It is the LAST menu item before Sign out, and it sits ABOVE
              the divider on purpose: spec-456 ac-3 requires Sign out's immediately
              preceding sibling to be the separator, so that the destructive action
              keeps its own group. Nothing but that divider separates the two. */}
          <UserMenuLink
            to="/settings/profile"
            icon={<PersonIcon />}
            testId="user-menu-profile"
            onClick={() => setOpen(false)}
          >
            My profile
          </UserMenuLink>
          <UserMenuDivider />
          <button
            onClick={() => {
              setOpen(false);
              onLogout();
            }}
            className={USER_MENU_DANGER_CLASS}
          >
            <LogoutIcon />
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}

// spec-141 dec-2: the slot next to the MemexSwitcher used to hold a settings
// gear (→ per-Memex Settings). Per-Memex Settings now lives in the user menu
// ("Memex settings"), and this slot becomes a member-invite shortcut that
// reuses InviteMembersDialog (DRY). A person-add glyph signals "invite".
function InvitePersonIcon() {
  return (
    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M18 7.5v3m0 0v3m0-3h3m-3 0h-3m-2.25-4.125a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zM3 19.235v-.11a6.375 6.375 0 0112.75 0v.109A12.318 12.318 0 019.374 21c-2.331 0-4.512-.645-6.374-1.766z"
      />
    </svg>
  );
}

function NavItem({
  to,
  label,
  icon,
  altPaths,
  pathname,
  badge,
  flat,
  showDot,
}: {
  to: string;
  label: string;
  icon: ReactNode;
  altPaths?: readonly string[];
  pathname: string;
  /** Optional count pill (e.g. open standards drift) shown at the row's end. */
  badge?: number;
  /** spec-303 — flat (user-level) link: use `to` verbatim, no tenant expansion. */
  flat?: boolean;
  /** spec-372 dec-8 — a subtle pulsing #0482DC dot nudging the user back to unfinished
   *  onboarding. Static under prefers-reduced-motion (motion-safe variant). */
  showDot?: boolean;
}) {
  // t-23 of doc-15: NAV_LINKS hold the in-tenant path shape (e.g. "/specs").
  // resolveNavTo() expands this to /<ns>/<mx>/specs — falling back to the
  // user's memex within the namespace when only `/<ns>/` is in the URL (the
  // NamespaceHome "pick a Memex" page), and to the default landing tenant on
  // fully flat routes. Active-state matching is done against the in-tenant
  // suffix of the current pathname so `/<ns>/<mx>/specs` still highlights
  // the Specs link.
  const { session } = useAuth();
  const resolvedTo = flat ? to : resolveNavTo(to, pathname, session?.memberships);
  const tenantSuffix = stripTenantPrefix(pathname);
  const matchedAlt = altPaths?.includes(tenantSuffix) ?? false;
  return (
    <NavLink
      to={resolvedTo}
      className={({ isActive }) => {
        const active = isActive || matchedAlt;
        return [
          'flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors',
          active
            ? 'text-heading bg-card-hover font-medium'
            : 'text-secondary hover:text-primary hover:bg-card-hover/60',
        ].join(' ');
      }}
    >
      {icon}
      <span>{label}</span>
      {showDot && (
        <span
          data-testid="home-comeback-dot"
          aria-label="Unfinished onboarding"
          className="ml-1.5 h-2 w-2 flex-none rounded-full bg-[#0482DC] motion-safe:animate-pulse"
        />
      )}
      {typeof badge === 'number' && badge > 0 && (
        <span
          className="ml-auto flex-none text-xs font-medium px-1.5 py-0.5 rounded-full bg-status-danger-bg text-status-danger-text border border-status-danger-border"
          data-testid={`${to.replace(/^\//, '')}-nav-badge`}
        >
          {badge}
        </span>
      )}
    </NavLink>
  );
}

// Doc-page header. Renders inside HeaderSlotProvider so it can read the
// page-supplied right-side actions (status dropdown, share, download, menu).
// spec-192 t-3 (dec-2): the sidebar is hidden on doc pages, so the search trigger
// lives here. It sits as its OWN full-height flex column at the far right, AFTER
// the page actions (which stay in the flex-1 inner row) — so the borderless
// recess bleeds to the bar's top/bottom/right edges and can never overlap the
// Edit / Share / download / ⋯ controls (ac-11). The bar's background + border +
// blur move to the outer <header> so they sit behind the trigger too.
//
// spec-590 t-30 (item 13): the back link is parameterised. A milestone page wears this
// chrome too, and its back link reads "← All milestones", to the Milestones page; every
// other doc page keeps "← All specs".
interface DocPageBack {
  /** The tenant-relative path, e.g. '/specs'. */
  path: string;
  label: string;
}

const BACK_TO_SPECS: DocPageBack = { path: '/specs', label: 'All specs' };
const BACK_TO_MILESTONES: DocPageBack = { path: '/milestones', label: 'All milestones' };

function DocPageHeader({ back }: { back: DocPageBack }) {
  const slot = useHeaderSlotContent();
  const { session } = useAuth();
  const { pathname } = useLocation();
  const specsHref = resolveNavTo('/specs', pathname, session?.memberships);
  const backHref = resolveNavTo(back.path, pathname, session?.memberships);
  return (
    <header className="border-b flex-none flex items-stretch backdrop-blur-xs border-edge bg-page/80">
      <div className="flex-1 min-w-0 flex items-center gap-8 px-6 py-3">
        <Link
          to={specsHref}
          className="flex items-center text-heading hover:text-heading"
        >
          <Logo className="h-5" />
        </Link>
        <Link
          to={backHref}
          className="text-sm transition-colors text-muted hover:text-primary"
        >
          &larr; {back.label}
        </Link>
        {slot && <div className="ml-auto flex items-center gap-2">{slot}</div>}
      </div>
      <SearchTrigger variant="doc-header" />
    </header>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { user, session, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const location = useLocation();
  // spec-111 t-8 — public-Memex access posture for the current tenant.
  //   - anonymous visitor (no user) → "Sign up" CTA replaces the user card.
  //   - signed-in non-member on a public Memex → read-only sidebar badge.
  const access = useMemexAccess(location.pathname);
  // The chat | canvas split inside DocumentShell already fills the screen and
  // competes with a vertical sidebar for horizontal room. Hide the sidebar
  // entirely on doc pages — global nav is one click away via the back link.
  // Match both legacy `/docs/:id` and the path-based `/:namespace/:memex/docs/:id` route.
  // Per doc-30 dec-4 (post-b-105 rename): specs route at `/specs/:id` (same shell).
  const onDocPageFlat = !!useMatch('/docs/:id');
  const onDocPageTenant = !!useMatch('/:namespace/:memex/docs/:id');
  // spec-418 t-5: `/:ns/:mx/specs/:id` ALSO matches the literal `specs/tags`
  // Manage-tags surface (`:id` = "tags"). That surface is a normal sidebar page,
  // not a doc page — exclude the literal `tags` segment so it keeps the sidebar
  // chrome instead of being drawn with the doc-page header.
  const specPageMatch = useMatch('/:namespace/:memex/specs/:id');
  const onSpecPageTenant = !!specPageMatch && specPageMatch.params.id !== 'tags';
  // spec-158: decision/issue deep-links (`specs/:id/decisions/:decId`,
  // `specs/:id/issues/:issueId`) render the SAME Spec page and need the same
  // doc-page chrome — without this match they fell into the sidebar layout
  // and lost the Spec top bar.
  const onSpecChildTenant = !!useMatch('/:namespace/:memex/specs/:id/:childType/:childId');
  // spec-590 t-30 (item 13): a milestone page wears the same doc-page chrome as a Spec:
  // no sidebar, the doc header bar with "← All milestones". No assistant comes with it
  // (ac-20): the chrome is the header bar only, and the page does not use DocumentShell.
  // The Milestones list itself (`/milestones`) keeps the sidebar, and so does a
  // milestone URL once the switch reads off: that is the switched-off page, in the
  // ordinary chrome (ac-38), never a "← All milestones" link back to a page that is off.
  // spec-590 t-14: the Memex's Milestones switch (MilestonesSwitchProvider, read once per
  // tenant). Off, loading or unread ⇒ no Milestones nav item.
  const milestonesSwitch = useMilestonesSwitch();
  const milestonesOn = milestonesSwitch.enabled;
  const milestonesOff = milestonesSwitch.status === 'ready' && !milestonesSwitch.enabled;
  const onMilestonePage = !!useMatch('/:namespace/:memex/milestones/:handle') && !milestonesOff;
  const onDocPage =
    onDocPageFlat || onDocPageTenant || onSpecPageTenant || onSpecChildTenant || onMilestonePage;

  // spec-360 / spec-389: pages that dock the in-app agent RAIL keep the sidebar
  // layout (they're not doc pages) but manage their OWN internal scroll — a
  // two-column surface whose chat panel scrolls independently. Unlike content-flow
  // pages (which scroll at the <main> level), they need a BOUNDED-height wrapper so
  // the rail's `h-full` resolves; without it the streaming chat expands the wrapper
  // and scrolls the whole page. The scaffold, standards-list, issues, and skills-list
  // surfaces all dock the rail (standards/:id and skills/:id are doc pages, handled
  // above — not here).
  const onScaffoldPage = !!useMatch('/:namespace/:memex/scaffold');
  const onStandardsListPage = !!useMatch('/:namespace/:memex/standards');
  const onIssuesPage = !!useMatch('/:namespace/:memex/issues');
  // spec-300 t-15 (dec-23): the Skills list docks the skills authoring agent rail.
  const onSkillsListPage = !!useMatch('/:namespace/:memex/skills');
  const onAgentRailPage = onScaffoldPage || onStandardsListPage || onIssuesPage || onSkillsListPage;
  // spec-410: the Drift Inbox is the odd one out — it's not a doc page (it keeps
  // the sidebar + drift badge), but it docks the agent via DocumentShell's
  // two-pane shell rather than a ResizableChatRail. Either way the bounding need
  // is identical: without a `min-h-0` wrapper DocumentShell's `h-full` can't
  // resolve, the shell grows to content height, and the whole <main> scrolls as
  // one unit — dragging the agent panel along with the drift rows. Bound it too.
  const onDriftPage = !!useMatch('/:namespace/:memex/drift');

  // spec-630: this Memex's feature state. While it loads, gated items stay out so none
  // flashes; if the read fails, everything shows.
  const memexFeatures = useMemexFeatures();
  const showsFeature = memexFeatures.shows;
  const firstRun = useFirstRun();
  const onHomePage = !!useMatch('/:namespace/:memex/home');
  const showsHome = firstRun.active || (firstRun.completed && onHomePage);
  // Home is also read on a phone, where someone may be away from their dev machine, so the
  // first-run shell folds its sidebar above the page at narrow widths. Everyone else keeps
  // today's layout.
  const foldsOnNarrow = firstRun.pending || showsHome;

  // Open standards drift count for the nav badge (b-63). Skipped on doc pages,
  // where the sidebar is hidden, and while Drift is not shown (spec-630).
  const driftCount = useDriftInboxCount(!onDocPage && showsFeature('drift'));

  // Parked with the Home Canvas nav item (its only render site).
  // spec-372 dec-8 — the "come back to onboarding" nudge: a pulsing dot on the Home nav
  // item, shown only while the onboarding journey is NOT graduated AND the user is off /home
  // (null = not yet known → no dot, avoiding a flash). Hidden once graduated or on /home.
  // const journeyGraduated = useJourneyGraduated(!!user);
  // const showComeBackDot = journeyGraduated === false && location.pathname !== '/home';
  // spec-158: my open issues (Specs assigned to me) for the Issues nav badge.
  // spec-305: the issues-list endpoint is tenant-scoped (/api/:ns/:mx/issues-list),
  // so only fetch on a tenant page — otherwise the badge 404s on flat user-level
  // surfaces like /home (now the landing page). No tenant ⇒ no count, no request.
  const myIssuesCount = useMyIssuesCount(
    !onDocPage && !!parseTenantFromPathname(location.pathname) && showsFeature('issues'),
  );
  // spec-260 (dec-6): per-user unread QA reports for the QA Reports nav badge —
  // reports generated since this user last viewed the feed, all executors.
  const qaReportsUnreadCount = useQaReportsUnreadCount(!onDocPage && showsFeature('qa-reports'));

  // spec-146 t-3: server-driven feature-hide. A nav link tagged with `feature`
  // is dropped for every user whose session lists that slug in `hiddenFeatures`
  // (independent of role). Resolved once here to honour the Rules of Hooks
  // rather than calling the hook inside `.map`. Fail-open: no session / unknown
  // slug ⇒ visible.
  const hiddenFeatures = useHiddenFeatures();
  const isLinkHidden = (feature?: string): boolean =>
    !!feature && hiddenFeatures.includes(feature);
  // The environment-wide hide list always wins; then this Memex's feature state.
  const isLinkShown = (link: NavLinkDef): boolean =>
    !isLinkHidden(link.feature) && (!link.memexFeature || showsFeature(link.memexFeature));
  const inboxLinks = INBOX_NAV_LINKS.filter(isLinkShown);
  const operationsLinks = OPERATIONS_NAV_LINKS.filter(isLinkShown);
  // A quiet way to discover the rest, only in a Memex that has something switched off.
  const hasMoreFeatures =
    memexFeatures.status === 'ready' &&
    MEMEX_FEATURE_SLUGS.some(
      (slug) =>
        slug !== 'milestones' &&
        !hiddenFeatures.includes(slug) &&
        !isFeatureOn(memexFeatures.state, slug),
    );

  const isDark = theme === 'dark';
  // Org configuration is a multi-user-only concept (members, domain verification, rename).
  // Personal Memexes have no Org, so the owner is implicitly an admin but there's nothing
  // to configure — hide the link there to avoid a dead-end.
  // Resolve the current membership from the URL path so multi-membership users
  // (personal + team) get the correct role for the namespace they're browsing,
  // rather than relying on session?.currentMemexId which is null when the server
  // can't auto-resolve across multiple memberships.
  const tenant = parseTenantFromPathname(location.pathname);
  const currentMembership = tenant
    ? session?.memberships.find(
        (m) => m.slug === tenant.namespace && m.memexSlug === tenant.memex,
      )
    : session?.memberships.find((m) => m.memexId === session?.currentMemexId);
  const showOrgConfig =
    currentMembership?.role === 'administrator' && currentMembership?.kind === 'team';
  // spec-502: while the user is exploring the featured demo Memex, the Explore
  // companion IS the single onboarding surface — suppress the sidebar Getting
  // Started card here so two "start here" widgets don't compete. Same signal the
  // companion mounts on (source==='featured' + the onboarding-wizard flag).
  const wizardEnabled = useOnboardingWizardEnabled();
  const exploringFeaturedDemo = wizardEnabled && currentMembership?.source === 'featured';
  // spec-111: gear → per-Memex settings (visibility toggle). Admins only —
  // matching the server-side admin gate on the visibility PATCH and the
  // MemexSettings route guard. Personal-Memex owners come back as
  // role:'administrator' (services/users.ts), so they're included; VISITED
  // read-only rows come back as role:'member', so they're excluded.
  const canConfigureMemex =
    !!tenant && currentMembership?.role === 'administrator';
  // spec-129 dec-8 (t-12): "Memex keys" is a MEMBER-level surface — shown to any
  // WRITING member of the current Memex (member or admin), not just admins. A
  // VISITED read-only row (accessLevel 'read' / source 'visited') is excluded,
  // matching the server membership gate (requireMemexId) and the page's own
  // useMemexAccess guard. Same write rule as useMemexAccess.membershipGrantsWrite.
  const canManageMemexKeys =
    !!tenant &&
    !!currentMembership &&
    currentMembership.source !== 'visited' &&
    currentMembership.accessLevel !== 'read';
  const memexKeysHref = resolveNavTo('/keys', location.pathname, session?.memberships);
  const memexSettingsHref = resolveNavTo('/settings', location.pathname, session?.memberships);

  // spec-141 dec-2: invite shortcut in the old gear slot. Invites are an
  // org/team concept (InviteMembersDialog reads "Invite members to <org>"), so
  // it's shown only for team admins — never on a personal Memex, which has no
  // members to invite. The dialog targets the org via any of its memexes, so
  // the current membership's namespace/memex slugs satisfy the invite route.
  const [inviteOpen, setInviteOpen] = useState(false);
  const canInvite =
    showOrgConfig && !!currentMembership?.slug && !!currentMembership?.memexSlug;

  if (onDocPage) {
    return (
      <HeaderSlotProvider>
        <div className="h-screen flex flex-col overflow-hidden bg-page">
          <DocPageHeader back={onMilestonePage ? BACK_TO_MILESTONES : BACK_TO_SPECS} />
          <div className="flex-1 min-h-0 overflow-hidden">{children}</div>
        </div>
      </HeaderSlotProvider>
    );
  }

  return (
    <div className={`h-screen flex overflow-hidden bg-page ${foldsOnNarrow ? 'max-md:flex-col' : ''}`}>
      <aside
        className={`w-60 flex-none flex flex-col border-r border-edge bg-page ${
          foldsOnNarrow ? 'max-md:w-full max-md:border-r-0 max-md:border-b' : ''
        }`}
        aria-label="Primary navigation"
        data-testid="primary-nav"
      >
        <div className="px-4 py-4">
          <Link
            to={resolveNavTo('/specs', location.pathname, session?.memberships)}
            className="flex items-center text-heading hover:text-heading"
          >
            <Logo className="h-5" />
          </Link>
        </div>

        <div className="px-3 pb-3">
          {/* Anonymous visitor on a public Memex: there's no session, so the
              Memex switcher (Personal / orgs) is meaningless. Show "Log in" +
              "Sign up" in its place (spec-111 t-8, ac-7). */}
          {!user && !access.isAuthenticated ? (
            <PublicAuthButtons returnTo={location.pathname + location.search} />
          ) : (
          <div className="flex items-center gap-2">
            <div className="flex-1 min-w-0">
              <MemexSwitcher variant="sidebar" />
            </div>
            {/* spec-141 dec-2: this slot is now a member-invite shortcut
                (was the per-Memex settings gear; settings moved to the user
                menu). Reuses InviteMembersDialog — no second invite flow. */}
            {canInvite && (
              <button
                type="button"
                onClick={() => setInviteOpen(true)}
                title="Invite members"
                aria-label="Invite members"
                data-testid="invite-members-shortcut"
                className="flex-none p-2 rounded-lg border border-edge text-secondary transition-colors hover:text-primary hover:bg-card-hover"
              >
                <InvitePersonIcon />
              </button>
            )}
          </div>
          )}
        </div>

        <nav
          className={`flex-1 min-h-0 overflow-y-auto px-3 space-y-0.5 ${
            foldsOnNarrow
              ? 'max-md:flex max-md:flex-none max-md:items-center max-md:gap-1 max-md:space-y-0 max-md:overflow-x-auto max-md:pb-2 max-md:[&>a]:flex-none'
              : ''
          }`}
        >
          {/* spec-498: Brain leads the sidebar as a standalone item above the
              Principles group — the memex's default landing (its knowledge graph). */}
          {showsHome && <NavItem {...FIRST_RUN_HOME_NAV_LINK} pathname={location.pathname} />}
          {isLinkShown(BRAIN_NAV_LINK) && <NavItem {...BRAIN_NAV_LINK} pathname={location.pathname} />}

          {/* Home Canvas nav item PARKED — the per-memex Brain (the standalone lead
              item above) replaces the flat /home destination for now. Restore this
              block to bring the Home Canvas tab back.
          {!isLinkHidden(HOME_NAV_LINK.feature) && (
            <NavItem {...HOME_NAV_LINK} pathname={location.pathname} showDot={showComeBackDot} />
          )} */}

          {/* spec-260 t-11 (revised spec-498): three labelled groups under the Brain
              lead — NATIVES (the reference/working artifacts), IN-BOXES (the
              badge-carrying attention surfaces), then OPERATIONS (the instrumentation +
              configuration surfaces). */}
          <div
            className={`pt-4 pb-1 px-3 text-xs font-medium uppercase tracking-wider text-muted ${
              foldsOnNarrow ? 'max-md:hidden' : ''
            }`}
          >
            Natives
          </div>
          {nativesNavLinks(milestonesOn).filter(isLinkShown).map((link) => (
            <NavItem key={link.to} {...link} pathname={location.pathname} />
          ))}

          {inboxLinks.length > 0 && (
            <div className="pt-4 pb-1 px-3 text-xs font-medium uppercase tracking-wider text-muted">
              In-boxes
            </div>
          )}
          {inboxLinks.map((link) => (
            <NavItem
              key={link.to}
              {...link}
              pathname={location.pathname}
              // Every in-box carries its count: open drift (b-63), MY open
              // issues (spec-158, matches the page's Mine default), and unread
              // QA reports (spec-260 dec-6).
              badge={
                link.to === '/drift'
                  ? driftCount
                  : link.to === '/issues'
                    ? myIssuesCount
                    : link.to === '/qa-reports'
                      ? qaReportsUnreadCount
                      : undefined
              }
            />
          ))}

          {/* spec-498: OPERATIONS — the occasionally-reached instrumentation + config
              surfaces (Pulse, Insights, Scaffold). Hidden entirely when every member
              is gated off, so the heading never floats above an empty group. */}
          {operationsLinks.length > 0 && (
            <>
              <div className="pt-4 pb-1 px-3 text-xs font-medium uppercase tracking-wider text-muted">
                Operations
              </div>
              {operationsLinks.map((link) => (
                <NavItem key={link.to} {...link} pathname={location.pathname} />
              ))}
            </>
          )}

          {hasMoreFeatures && (
            <Link
              to={`${memexSettingsHref}#features`}
              data-testid="more-features-link"
              className={`block mt-4 px-3 py-2 text-xs text-muted transition-colors hover:text-primary ${
                foldsOnNarrow ? 'max-md:mt-0 max-md:flex-none' : ''
              }`}
            >
              More features
            </Link>
          )}
        </nav>

        {(user || access.isVisitedReadOnly) && (
          <div className="border-t border-edge p-3 space-y-2">
            {/* Read-only badge for a signed-in non-member on a public Memex. */}
            {access.isAuthenticated && access.isVisitedReadOnly && <ReadOnlyBadge />}
            {/* spec-460: Getting Started card — desktop-app + book-a-call, above the
                user card. Self-retiring; renders null once its rows are done/dismissed. */}
            {user && !exploringFeaturedDemo &&
              (foldsOnNarrow ? (
                <div className="max-md:hidden">
                  <GettingStartedCard userId={user.id} />
                </div>
              ) : (
                <GettingStartedCard userId={user.id} />
              ))}
            {user && (
              <SidebarUserCard
                user={user}
                showOrgConfig={showOrgConfig}
                orgConfigHref={resolveNavTo('/org', location.pathname, session?.memberships)}
                showMemexSettings={canConfigureMemex}
                memexSettingsHref={memexSettingsHref}
                showMemexKeys={canManageMemexKeys}
                memexKeysHref={memexKeysHref}
                onLogout={logout}
                isDark={isDark}
                onToggleTheme={toggleTheme}
              />
            )}
          </div>
        )}
      </aside>

      <main className="flex-1 min-h-0 overflow-y-auto flex flex-col">
        {/* spec-171: seats over-limit warning shown to admins on all workspace pages */}
        <SeatsWarningBanner />
        {/* spec-360 / spec-389: an agent-rail page (scaffold, standards, issues)
            gets a bounded wrapper so its `h-full` resolves and the rail scrolls
            internally; content-flow pages keep the natural `flex-1` and scroll at
            the <main> level. spec-410: the Drift Inbox needs the same bounding —
            it docks the agent via DocumentShell's two-pane shell. */}
        <div className={onAgentRailPage || onDriftPage ? 'flex-1 min-h-0' : 'flex-1'}>
          {children}
        </div>
      </main>

      {/* spec-141 dec-2: invite dialog (portal-rendered to body). Opened from
          the MemexSwitcher-adjacent shortcut above. */}
      {inviteOpen && canInvite && currentMembership && (
        <InviteMembersDialog
          namespaceSlug={currentMembership.slug}
          memexSlug={currentMembership.memexSlug}
          orgName={currentMembership.name}
          onClose={() => setInviteOpen(false)}
        />
      )}
    </div>
  );
}
