// Entry point for the scheduled journey reconciliation (spec-632). Not deployed by this
// Spec: provisioning it as a Cloud Run job with Cloud Scheduler is a separate operator
// step. Exit code 0 means the run completed, whether or not it found gaps, because gaps
// are reported through the alert. A failure to run exits 1.
//
// Env: DATABASE_URL, JOURNEY_ALERT_SLACK_WEBHOOK_URL (optional),
//      JOURNEY_COVERAGE_THRESHOLD (optional, 0 to 1).
import "dotenv/config";
import {
  DEFAULT_COVERAGE_THRESHOLD,
  runJourneyReconciliation,
  slackNotifier,
} from "../src/services/journey-reconciliation.js";

async function main(): Promise<void> {
  const raw = process.env.JOURNEY_COVERAGE_THRESHOLD;
  const threshold = raw ? Number(raw) : DEFAULT_COVERAGE_THRESHOLD;
  if (!(threshold > 0 && threshold <= 1)) throw new Error("JOURNEY_COVERAGE_THRESHOLD must be in (0, 1].");
  const webhook = process.env.JOURNEY_ALERT_SLACK_WEBHOOK_URL;
  const result = await runJourneyReconciliation({
    threshold,
    notify: webhook ? slackNotifier(webhook) : undefined,
  });
  // eslint-disable-next-line no-console
  console.log(JSON.stringify(result));
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error("[journey-reconcile] failed:", err);
    process.exit(1);
  });
