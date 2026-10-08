// spec-585 (dec-1, dec-8, std-50): the Mindset configuration Memex's in-app agents
// depend on. Four values, owned by deploy (std-9): the Mindset host, the org slug,
// the Environment slug, and the org API key bound to that Environment.
//
// All four absent is a deliberate, logged agents-off mode — a self-hoster with no
// Mindset org still runs Memex, and every agent surface says "unavailable" (dec-8).
// SOME but not all is a misconfiguration and refuses to boot, naming what is
// missing: a half-configured deploy must never silently degrade (std-50).

export interface MindsetConfigOn {
  readonly status: "on";
  readonly host: string;
  readonly org: string;
  readonly env: string;
  /** The org API key. Server-only: never logged, never sent to a browser. */
  readonly apiKey: string;
}

export interface MindsetConfigOff {
  readonly status: "off";
}

export type MindsetConfig = MindsetConfigOn | MindsetConfigOff;

const VARS = ["MINDSET_HOST", "MINDSET_ORG", "MINDSET_ENV", "MINDSET_ORG_API_KEY"] as const;

export class MindsetConfigError extends Error {
  constructor(readonly missing: readonly string[]) {
    super(
      `Mindset is partly configured: ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} unset. ` +
        `Set all four of ${VARS.join(", ")} to enable in-app agents, or none of them to run with agents off.`,
    );
    this.name = "MindsetConfigError";
  }
}

/** Read the Mindset config from an environment. Throws MindsetConfigError on a
 *  partial set. Pure over its input so the boot check and the tests share it. */
export function readMindsetConfig(env: Readonly<Record<string, string | undefined>>): MindsetConfig {
  const values = VARS.map((name) => [name, env[name]?.trim() || undefined] as const);
  const missing = values.filter(([, v]) => v === undefined).map(([name]) => name);
  if (missing.length === VARS.length) return { status: "off" };
  if (missing.length > 0) throw new MindsetConfigError(missing);
  const [host, org, envSlug, apiKey] = values.map(([, v]) => v as string);
  return {
    status: "on",
    // Tolerate a scheme or trailing slash in the host value; the rest of the code
    // builds URLs as `https://${host}/…`.
    host: host.replace(/^https?:\/\//, "").replace(/\/+$/, ""),
    org,
    env: envSlug,
    apiKey,
  };
}

/** The process's Mindset config. Four env lookups — cheap enough to read per
 *  request, so nothing caches a value a test or a redeploy would then fight. Boot
 *  calls it once so a partial set fails the process before it serves a request. */
export function mindsetConfig(): MindsetConfig {
  return readMindsetConfig(process.env);
}
