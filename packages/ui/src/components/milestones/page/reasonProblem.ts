// spec-591 t-10 — what a milestone reason dialog says before it sends anything: the
// reason (already trimmed) must be non-blank and at most the shared cap the server checks
// too (std-50). Null when the reason is fine. Every milestone reason dialog uses it: Add
// reason (spec-590), Back to In progress and Reopen, and sign-off's Won't do, Won't fix
// and Move.

export function reasonProblem(reason: string, max: number): string | null {
  if (reason.length === 0) return 'Give a reason.';
  if (reason.length > max) return `A reason must be at most ${max} characters.`;
  return null;
}
