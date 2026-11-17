#!/usr/bin/env bash
# Build the public mindset-ai/memex-plugins tree into the directory given as $1.
#
# The public repo is the Claude Code marketplace external users add; this repo
# (private) stays the source of truth. The tree is built from an EXPLICIT list of
# paths, never a glob over the repo, so a stray file can't carry private code out:
#
#   .claude-plugin/marketplace.json  <- .github/memex-plugins/.claude-plugin/marketplace.json
#   README.md                        <- .github/memex-plugins/README.md
#   LICENSE.md, LICENSE_EE.md        <- packages/cli/ (already public on npm)
#   plugins/memex-checkout/          <- packages/cli/plugin/ (already public on npm)
#   plugins/memex-checkout/LICENSE.md <- packages/cli/LICENSE.md (the folder is what installs)
#   plugins/memex/                   <- packages/cli/directory-plugin/ (manifest, icon, README)
#                                       + .mcp.json and skills/ from packages/cli/plugin/
#                                       + packages/cli/LICENSE.md
#
# plugins/memex is the Anthropic plugin directory listing: the MCP and the skills,
# with no hooks or scripts (non-Verified organizations can't ship command hooks
# there). Its MCP config and skills are copied from memex-checkout, so each exists
# once in this repo.
#
# Everything in $1 except .git is replaced, so a file deleted here is deleted there.
# Used by .github/workflows/plugin-marketplace-sync.yml in both its modes: sync
# (commit + push the result) and the nightly drift check (fail if it differs).

set -euo pipefail

DEST="${1:?usage: build-plugin-marketplace.sh <public-repo-checkout>}"
ROOT="$(git rev-parse --show-toplevel)"
SRC="$ROOT/packages/cli/plugin"
TPL="$ROOT/.github/memex-plugins"
DIRSRC="$ROOT/packages/cli/directory-plugin"

[ -d "$DEST" ] || { echo "::error::$DEST is not a directory"; exit 1; }
[ -f "$SRC/.claude-plugin/plugin.json" ] || { echo "::error::$SRC has no plugin.json"; exit 1; }
[ -f "$DIRSRC/.claude-plugin/plugin.json" ] || { echo "::error::$DIRSRC has no plugin.json"; exit 1; }

# A symlink could point anywhere in the private checkout; refuse rather than follow.
if [ -n "$(find "$SRC" "$TPL" "$DIRSRC" -type l)" ]; then
  echo "::error::symlink found under packages/cli/plugin, packages/cli/directory-plugin or .github/memex-plugins; refusing to publish"
  find "$SRC" "$TPL" "$DIRSRC" -type l
  exit 1
fi

find "$DEST" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +

mkdir -p "$DEST/.claude-plugin" "$DEST/plugins"
cp "$TPL/.claude-plugin/marketplace.json" "$DEST/.claude-plugin/marketplace.json"
cp "$TPL/README.md" "$DEST/README.md"
cp "$ROOT/packages/cli/LICENSE.md" "$ROOT/packages/cli/LICENSE_EE.md" "$DEST/"
cp -R "$SRC" "$DEST/plugins/memex-checkout"
# The directory installs only the plugin folder, so the licence travels inside it too.
cp "$ROOT/packages/cli/LICENSE.md" "$DEST/plugins/memex-checkout/LICENSE.md"

# The directory plugin: its own manifest, icon and README, plus memex-checkout's MCP
# config and skills. No hooks, no lib.
cp -R "$DIRSRC" "$DEST/plugins/memex"
cp "$SRC/.mcp.json" "$DEST/plugins/memex/.mcp.json"
cp -R "$SRC/skills" "$DEST/plugins/memex/skills"
cp "$ROOT/packages/cli/LICENSE.md" "$DEST/plugins/memex/LICENSE.md"

echo "Built memex-plugins tree in $DEST (memex-checkout $(node -p "require('$SRC/.claude-plugin/plugin.json').version"), memex $(node -p "require('$DIRSRC/.claude-plugin/plugin.json').version"))"
