// Writes EVENT-STANDARD.md from the usage-event registry (spec-632 dec-1).
// Run through `pnpm --filter @memex/shared events:generate`, which builds dist first.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderEventCatalogue } from "../dist/usage-events-catalogue.js";

writeFileSync(fileURLToPath(new URL("../EVENT-STANDARD.md", import.meta.url)), renderEventCatalogue());
