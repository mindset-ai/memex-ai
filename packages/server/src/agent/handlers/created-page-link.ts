// spec-666 t-4 (ac-4): the URL line a terse create confirmation ends with, for the
// creates whose result has a page of its own. The words live in CREATED_PAGE_PROSE
// [per std-15]; the path comes from the caller, built on `docUrl` so the link matches
// the route the verbose shapes already print.

import { CREATED_PAGE_PROSE } from "@memex/shared";
import { afterCommit } from "../../services/after-commit.js";
import type { ToolCtx } from "./tool-contract.js";

/**
 * `"\nURL: <url>\n<instruction>"`, or "" when the workspace URL can't be had.
 *
 * Runs after the create has committed [per std-53]: the link only adds to the answer,
 * so a failed or empty workspace URL drops the line and the caller still reports the
 * ref it already holds, never a failure.
 */
export async function createdPageLink(
  ctx: ToolCtx,
  memexId: string,
  pageUrl: (workspaceUrl: string) => string,
): Promise<string> {
  const read = await afterCommit("created page url", () => ctx.workspaceUrl(memexId));
  if (!read.ok || !read.value) return "";
  return `\n${CREATED_PAGE_PROSE.shareLink(pageUrl(read.value))}`;
}
