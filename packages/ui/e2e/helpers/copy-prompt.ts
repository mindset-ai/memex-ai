// spec-697 — driving a copy-prompt button from a journey.
//
// Every hand-off to a coding agent is one CopyPromptButton (packages/ui/src/components/
// CopyPromptButton.tsx): a click writes ONE short line to the clipboard at once and opens a
// card anchored to the button (`copy-prompt-card`) that shows exactly that line
// (`copy-prompt-line`). One persistent status region (`copy-prompt-status`) announces
// "Copied: <line>". There is no dialog, no toast and no second "Copy" button.
//
// The line names its object the way promptObject (@memex/shared) does: the handle alone
// for a person in one Memex, "handle URL" for a person in more than one. The dev user's
// membership count depends on what else the run has seeded, so journeys match either
// form with `objectPattern`.
import { expect, type Locator, type Page } from "@playwright/test";

/** The one open copy card (one is open at a time). */
export const copyCard = (page: Page): Locator => page.getByTestId("copy-prompt-card");

/** The line inside the open copy card. */
export const copyCardLine = (page: Page): Locator => copyCard(page).getByTestId("copy-prompt-line");

/** What the clipboard holds now. Needs clipboard-read granted on the context. */
export const readClipboard = (page: Page): Promise<string> => page.evaluate(() => navigator.clipboard.readText());

/**
 * Click a copy-prompt button and return the one line it copied, having checked the
 * whole contract a person relies on: the card opens, says where to paste, and shows
 * exactly what is on the clipboard; the line is one line; focus stays on the button;
 * and the status region announces "Copied: <line>".
 */
export async function copyPromptLine(page: Page, trigger: Locator): Promise<string> {
  await trigger.click();
  const card = copyCard(page);
  await expect(card).toBeVisible();
  await expect(card).toContainText("Copied. Paste this into your coding agent:");
  const line = (await copyCardLine(page).textContent()) ?? "";
  expect(line.length, "the card shows a line").toBeGreaterThan(0);
  expect(line, "the copied prompt is one line").not.toMatch(/[\r\n]/);
  await expect.poll(() => readClipboard(page), { message: "the card shows exactly the clipboard text" }).toBe(line);
  await expect(trigger, "focus stays on the button").toBeFocused();
  await expect(page.getByTestId("copy-prompt-status")).toHaveText(`Copied: ${line}`);
  return line;
}

/** Escape a literal for use inside a RegExp. */
export const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A RegExp source matching promptObject's output for an object of the Memex `ns/mx`:
 * the bare handle, or the handle, a space, then its URL (`<origin>/<ns>/<mx>/<path>`).
 */
export function objectPattern(handle: string, ns: string, mx: string, path: string): string {
  return `${escapeRe(handle)}(?: https?://[^\\s/]+/${escapeRe(`${ns}/${mx}/${path}`)})?`;
}

/** The whole line as a RegExp: `parts` are literal text or `{ re }` sources, joined. */
export function lineRe(...parts: Array<string | { re: string }>): RegExp {
  return new RegExp(`^${parts.map((p) => (typeof p === "string" ? escapeRe(p) : p.re)).join("")}$`);
}

/** The spec's object pattern, e.g. `spec-3` or `spec-3 http://host/ns/mx/specs/spec-3`. */
export const specObject = (handle: string, ns: string, mx: string): { re: string } => ({
  re: objectPattern(handle, ns, mx, `specs/${handle}`),
});

/**
 * Make every clipboard write refuse, before the page's own scripts run, as a browser
 * does when it blocks the copy. Call before `page.goto`.
 */
export async function refuseClipboardWrites(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const refuse = () => Promise.reject(new DOMException("Write permission denied.", "NotAllowedError"));
    if (typeof Clipboard === "undefined") return;
    for (const method of ["writeText", "write"] as const) {
      try {
        Object.defineProperty(Clipboard.prototype, method, { value: refuse, configurable: true, writable: true });
      } catch {
        /* the method stays as it is; the journey's assertions then fail loudly */
      }
    }
  });
}
