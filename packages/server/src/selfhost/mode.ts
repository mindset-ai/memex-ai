// spec-673 (dec-3, dec-4): the self-hosted Community edition's runtime switches.
//
// Every self-host behaviour is opt-in through an env var that the hosted int/prod deploys
// never set (ac-6), so hosted behaviour is byte-for-byte unchanged:
//
//   MEMEX_SELF_HOSTED=1   - this process is a self-hosted instance. The developer auto-login
//                           is never available (isDevMode() is false even without a Google
//                           client), and transactional email is logged to stdout when no
//                           Postmark token is configured instead of throwing.
//   MEMEX_ALLOWED_HOSTS   - extra hostnames the host guard serves (comma-separated), on top
//                           of the built-in hosts and APP_BASE_URL's host.
//   MEMEX_UI_DIR          - a built UI bundle the server serves on the same origin
//                           (see selfhost/ui.ts).
//
// Pure functions over an env object so tests and the boot path share them.

type Env = Readonly<Record<string, string | undefined>>;

/** True when this process is a self-hosted Community edition instance. */
export function isSelfHosted(env: Env = process.env): boolean {
  return env.MEMEX_SELF_HOSTED === "1";
}

/**
 * Hostnames the operator has configured for this instance: APP_BASE_URL's hostname plus
 * every entry in MEMEX_ALLOWED_HOSTS. Lower-cased, ports stripped, blanks dropped. A
 * malformed APP_BASE_URL contributes nothing (the built-in hosts still apply).
 */
export function configuredHosts(env: Env = process.env): string[] {
  const hosts: string[] = [];
  const base = env.APP_BASE_URL?.trim();
  if (base) {
    try {
      hosts.push(new URL(base).hostname.toLowerCase());
    } catch {
      // not a URL: ignore
    }
  }
  for (const raw of (env.MEMEX_ALLOWED_HOSTS ?? "").split(",")) {
    const host = raw.trim().toLowerCase().split(":")[0];
    if (host) hosts.push(host);
  }
  return hosts;
}
