// Renders EVENT-STANDARD.md from the registry (spec-632 dec-1). The document is
// generated, so it cannot disagree with what ships. Regenerate with
// `pnpm --filter @memex/shared events:generate`.

import {
  JOURNEY_EVENTS,
  JOURNEY_STAGES,
  USAGE_EVENT_REGISTRY,
  type UsageEventDef,
  type UsagePropRule,
} from "./usage-events-registry.js";

const REGISTRY: readonly UsageEventDef[] = USAGE_EVENT_REGISTRY;

function cell(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function ruleText(rule: UsagePropRule): string {
  return typeof rule === "string" ? rule : rule.join(" / ");
}

function propsText(def: UsageEventDef): string {
  const entries = Object.entries(def.props);
  if (entries.length === 0) return "none";
  return entries
    .map(([key, rule]) => {
      const internal = def.internalProps?.includes(key) ? ", internal" : "";
      return `\`${key}\` (${ruleText(rule)}${internal})`;
    })
    .join(", ");
}

function eventLine(def: UsageEventDef): string {
  const status = def.status && def.status !== "active" ? ` **[${def.status}]**` : "";
  return `- \`${def.name}\`${status} — ${def.description} Props: ${propsText(def)}.`;
}

function journeyTable(): string[] {
  const rows = ["| Stage | Step | Event | From | Required | Check against | Applies to | Delivered by |"];
  rows.push("|---|---|---|---|---|---|---|---|");
  for (const stage of JOURNEY_STAGES) {
    for (const def of JOURNEY_EVENTS.filter((e) => e.journey.stage === stage)) {
      const j = def.journey;
      rows.push(
        `| ${stage} | ${cell(j.step)} | \`${def.name}\` | ${def.source === "frontend" ? "Browser" : "Server"} | ${
          j.required ? "Yes" : "No"
        } | ${j.reconcile ?? "—"} | ${j.condition ?? "everyone"} | ${j.deliveredBy ?? "built"} |`,
      );
    }
  }
  return rows;
}

function section(title: string, defs: readonly UsageEventDef[]): string[] {
  return [`## ${title}`, "", ...defs.map(eventLine), ""];
}

export function renderEventCatalogue(): string {
  const frontend = REGISTRY.filter((e) => e.source === "frontend");
  const bus = REGISTRY.filter((e) => e.source === "backend" && e.delivery !== "direct");
  const direct = REGISTRY.filter((e) => e.source === "backend" && e.delivery === "direct");
  return [
    "# Usage-event Standard",
    "",
    "<!-- GENERATED from src/usage-events-registry.ts. Do not edit by hand.",
    "     Regenerate: pnpm --filter @memex/shared events:generate -->",
    "",
    "The readable catalogue of Memex product-engagement events and the new-user journey",
    "map. The registry (`src/usage-events-registry.ts`) is the source; CI fails when this",
    "file is stale (`src/usage-events-standard.test.ts`). How to add an event: std-35.",
    "",
    "## Rules (every event obeys these)",
    "",
    "- **No content, no keystrokes, no PII.** Props carry only IDs, enums and counts.",
    "- **Only declared props survive.** Every writer applies the registry's rules, and",
    "  internal props stay in `usage_events` and are never forwarded.",
    "- **Routes are tenant-free templates.** Reserved analytics fields cannot be set by a client.",
    "- **Names are dot-namespaced.** Bus events are exactly `${entity}.${action}`.",
    "- **Official numbers come from our database.** Mixpanel is for exploration.",
    "",
    "## New-user journey map",
    "",
    "A change to a first-run step updates this map through the registry, extends the",
    "cold-signup journey, and is verified in production before it counts as complete.",
    "",
    ...journeyTable(),
    "",
    ...section("Front-end events (`track()`)", frontend),
    ...section("Back-end outcomes (whitelisted `mutate()` events, dec-8)", bus),
    ...section("Direct-path user-scoped funnel events (spec-297 dec-1)", direct),
  ].join("\n");
}
