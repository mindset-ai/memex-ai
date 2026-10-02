// spec-579 t-4 — read-only chips for a recorded link: the ACs a task serves (on a task
// row) or the tasks serving an AC (on an AC row). Linking is coding-agent work over
// MCP (create_task / update_task servesAcs); tasks have no web write action (spec-247),
// so these chips offer no control and need no handoff (std-34). Renders nothing when
// there is no link.
export function LinkChips({ label, handles, testId }: { label: string; handles: string[]; testId: string }) {
  if (handles.length === 0) return null;
  return (
    <span data-testid={testId} className="inline-flex flex-wrap items-center gap-1 align-middle">
      <span className="text-[10px] text-muted">{label}</span>
      {handles.map((h) => (
        <span
          key={h}
          data-testid="link-chip"
          className="inline-flex items-center rounded-full bg-overlay px-1.5 py-0.5 font-mono text-[10px] leading-none text-secondary"
        >
          {h}
        </span>
      ))}
    </span>
  );
}
