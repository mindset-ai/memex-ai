#!/usr/bin/env node
// spec-622 t-6: JSON readers for deploy-partition-job.sh. gcloud prints JSON; bash
// cannot read it safely and jq is not a given on an operator's machine, while node
// is (this is a node repo). Both functions are pure and exported for the regression
// test; the CLI reads gcloud's JSON on stdin.
//
//   node gcloud-json.mjs has-binding --role <role> --member <member>   (stdin: get-iam-policy --format=json)
//     exit 0 when the IAM policy binds <member> to <role>, else exit 1.
//
//   node gcloud-json.mjs disk-alert-plan --display-name <name> --metric <metric> \
//        --threshold <0.85> --database-id <project:instance>   (stdin: monitoring policies list --format=json)
//     prints `existing=<policy name>` when a policy with <display-name> exists, else
//     `channels=<comma-separated channel names>` taken from the policies that alert on
//     <metric> above <threshold> for that instance. Exit 3 when there is neither.
//
//   node gcloud-json.mjs database-flag --name <flag>   (stdin: sql instances describe --format=json)
//     prints the flag's value, or nothing when the instance does not set it. Replaces a
//     `--flatten … --filter` read that gcloud 558+ refuses ("unrecognized arguments: --filter").

import { readFileSync } from "node:fs";

/** A Cloud SQL instance's database flag value (sql instances describe --format=json), or "". */
export function databaseFlag(instance, name) {
  const flags = Array.isArray(instance?.settings?.databaseFlags) ? instance.settings.databaseFlags : [];
  const hit = flags.find((f) => f?.name === name);
  return hit?.value == null ? "" : String(hit.value);
}

/** Does an IAM policy (gcloud get-iam-policy --format=json) bind member to role? */
export function hasBinding(policy, role, member) {
  const bindings = Array.isArray(policy?.bindings) ? policy.bindings : [];
  return bindings.some(
    (b) => b?.role === role && !b.condition && Array.isArray(b.members) && b.members.includes(member),
  );
}

function thresholdConditions(policy) {
  const conditions = Array.isArray(policy?.conditions) ? policy.conditions : [];
  return conditions.map((c) => c?.conditionThreshold).filter(Boolean);
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function alertsOn(cond, { metric, threshold, databaseId }) {
  const filter = String(cond.filter ?? "");
  if (!filter.includes(metric)) return false;
  // A filter naming a database_id must name THIS instance exactly; one naming none is
  // project-wide. Exact means the whole quoted value, closing quote included: a substring
  // test would let `…:memex-prod-replica` pass for `…:memex-prod` and reuse its channels.
  if (/\bdatabase_id\b/.test(filter)) {
    const exact = new RegExp(`\\bdatabase_id\\s*=\\s*"${escapeRegExp(databaseId)}"`);
    if (!exact.test(filter)) return false;
  }
  const value = Number(cond.thresholdValue);
  if (!Number.isFinite(value) || Math.abs(value - threshold) > 1e-9) return false;
  return cond.comparison === undefined || cond.comparison === "COMPARISON_GT";
}

/**
 * Plan the 50% disk alert: does it exist already (by display name), and if not, which
 * notification channels does the existing 85% disk policy use? Channels are never
 * hardcoded — they are read from the live policy every run (spec-622 dec-6).
 */
export function planDiskAlert(policies, { displayName, metric, threshold, databaseId }) {
  const list = Array.isArray(policies) ? policies : [];
  const existing = list.find((p) => p?.displayName === displayName);
  if (existing) return { existing: existing.name, channels: [] };
  const channels = new Set();
  for (const p of list) {
    if (thresholdConditions(p).some((c) => alertsOn(c, { metric, threshold, databaseId }))) {
      for (const ch of p.notificationChannels ?? []) channels.add(ch);
    }
  }
  return { existing: null, channels: [...channels].sort() };
}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) out[argv[i].replace(/^--/, "")] = argv[i + 1];
  return out;
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const opts = args(rest);
  const raw = readFileSync(0, "utf8").trim();
  const json = raw ? JSON.parse(raw) : {};
  if (cmd === "has-binding") {
    process.exit(hasBinding(json, opts.role, opts.member) ? 0 : 1);
  }
  if (cmd === "database-flag") {
    console.log(databaseFlag(json, opts.name));
    return;
  }
  if (cmd === "disk-alert-plan") {
    const plan = planDiskAlert(json, {
      displayName: opts["display-name"],
      metric: opts.metric,
      threshold: Number(opts.threshold),
      databaseId: opts["database-id"],
    });
    if (plan.existing) {
      console.log(`existing=${plan.existing}`);
      return;
    }
    if (plan.channels.length === 0) process.exit(3);
    console.log(`channels=${plan.channels.join(",")}`);
    return;
  }
  console.error(`gcloud-json: unknown command "${cmd}"`);
  process.exit(2);
}

if (process.argv[1] && process.argv[1].endsWith("gcloud-json.mjs")) {
  try {
    main();
  } catch (err) {
    // Exit 2, never 1: 1 means "not bound", and an unreadable policy must not read as that.
    console.error(`gcloud-json: ${err?.message ?? err}`);
    process.exit(2);
  }
}
