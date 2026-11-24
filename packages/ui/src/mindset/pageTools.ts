// spec-585 t-4 (dec-3, std-38 cl-1/cl-7): the page tools a Mindset agent may call.
//
// The SET is the server's: `GET …/agent-tools/definitions?mode=` serves exactly the
// mode's MODE_TOOLS surface plus the three host-page tools, so this module never
// decides what an agent may use (ac-25). It only decides HOW each runs:
//   - Memex data tools → the server's tool-execution route, as the signed-in user,
//     where every gate is re-derived (dec-3). The browser decides nothing.
//   - render_confirmation → a Memex confirm dialog; resolves only on the click.
//   - render_navigate → moves the surface; render_handoff → the copy dialog.
//
// ⚠ Handlers run under adversarial influence: the model is prompt-injectable and the
// element does not check arguments against the schema. Every handler validates what
// it reads, and nothing here mutates without going through the server.
import type { AgentToolDefinition } from './api';
import type { PageToolDefinition } from './element';

export interface ConfirmRequest {
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

type Phase = 'draft' | 'specify' | 'build' | 'verify' | 'done';
type Transition = Exclude<Phase, 'draft'>;
const PHASES: ReadonlySet<string> = new Set(['draft', 'specify', 'build', 'verify', 'done']);

export interface NavigateRequest {
  surface?: 'scaffold' | 'standard' | 'spec' | 'issue';
  ref?: string;
  phase?: Phase;
  tool?: string;
  transition?: Transition;
  button?: string;
}

export interface HandoffRequest {
  target: string;
  prompt: string;
  reason?: string;
}

export interface PageToolDeps {
  /** Run a Memex tool on the server; resolves to the text the agent reads. */
  execute: (toolName: string, input: Record<string, unknown>) => Promise<string>;
  /** Show the confirm dialog; true only when the user clicked Confirm. */
  confirm: (req: ConfirmRequest) => Promise<boolean>;
  navigate: (req: NavigateRequest) => void;
  handoff: (req: HandoffRequest) => void;
  /** Run a Memex-wide host read (a definition marked hostRead): the scaffold, the
   *  list of Standards, the open Issues. */
  hostRead?: (toolName: string, section: string | undefined) => Promise<string>;
  /** spec-643: draw into the page's action panel (a definition marked panel). The page
   *  validates the arguments and answers "shown" or an error the agent can read. */
  panel?: (toolName: string, args: Record<string, unknown>) => string;
}

/** What the agent is told each host tool returns — the Mindset world's contract,
 *  replacing the legacy "display-only" wording. */
const HOST_TOOL_DESCRIPTIONS: Record<string, string> = {
  render_confirmation:
    'Ask the user to confirm before ANY change is written. Shows a confirm dialog with `message`. Returns "confirmed" or "cancelled". Call the mutating tool only after "confirmed"; on "cancelled" write nothing and ask what to change.',
  render_navigate:
    "Move the user's page to the item under discussion and highlight it (surface 'spec' with an s-N / dec-N / ac-N / t-N / issue-N ref; 'standard' with a clause or section ref; 'issue'; or 'scaffold' with phase/tool/transition/button). Returns \"navigated\". Prefer it to describing where something is.",
  render_handoff:
    'Hand off work outside your function: shows the user a copy dialog with the ready-to-paste `prompt` for `target` (standards agent, drift agent, New Spec flow, scaffold assistant, coding agent) and a one-line `reason`. Returns "shown".',
};

/** The words each tool's activity row reads, [running, done]. Without them the element shows
 *  the bare tool name ("Section ×2", "Get doc"), where the legacy chat said what happened. The
 *  labels are static per tool (the element takes no per-call text), so they name the kind of
 *  work, not its arguments. For the person only; never sent to the model. */
const TOOL_LABELS: Record<string, readonly [string, string]> = {
  get_information: ['Reading the Memex guide', 'Read the Memex guide'],
  list_docs: ['Listing documents', 'Listed documents'],
  get_doc: ['Reading', 'Read'],
  get: ['Reading', 'Read'],
  list: ['Listing', 'Listed'],
  search_memex: ['Searching this Memex', 'Searched this Memex'],
  search_issues: ['Searching Issues', 'Searched Issues'],
  create_doc: ['Creating the Spec', 'Created the Spec'],
  spec: ['Updating the Spec', 'Updated the Spec'],
  section: ['Updating a section', 'Updated a section'],
  decision: ['Updating a decision', 'Updated a decision'],
  ac: ['Updating acceptance criteria', 'Updated acceptance criteria'],
  ac_delete: ['Deleting an acceptance criterion', 'Deleted an acceptance criterion'],
  ac_supersession: ['Deciding a criterion change', 'Decided a criterion change'],
  ac_discontinue_events: ['Stopping test events', 'Stopped test events'],
  provision_ac_emission: ['Setting up test reporting', 'Set up test reporting'],
  task: ['Updating a task', 'Updated a task'],
  task_delete: ['Deleting a task', 'Deleted a task'],
  tag: ['Tagging', 'Tagged'],
  tag_delete: ['Removing a tag', 'Removed a tag'],
  comment: ['Updating a comment', 'Updated a comment'],
  clause: ['Updating a rule clause', 'Updated a rule clause'],
  standard: ['Updating the Standard', 'Updated the Standard'],
  create_standard: ['Creating the Standard', 'Created the Standard'],
  issue: ['Updating an Issue', 'Updated an Issue'],
  kick_task_to_issue: ['Moving a task to Issues', 'Moved a task to Issues'],
  skill: ['Updating the Skill', 'Updated the Skill'],
  skill_file: ['Updating a Skill file', 'Updated a Skill file'],
  get_skill: ['Reading the Skill', 'Read the Skill'],
  assess_spec: ['Assessing the Spec', 'Assessed the Spec'],
  ground_spec: ['Grounding the Spec', 'Grounded the Spec'],
  set_sensitive: ['Updating sensitivity', 'Updated sensitivity'],
  role: ['Updating roles', 'Updated roles'],
  facets: ['Reading facets', 'Read facets'],
  notify: ['Sending a notification', 'Sent a notification'],
  write_qa_report: ['Writing the QA report', 'Wrote the QA report'],
  propose_scaffold_change: ['Drafting a guidance change', 'Drafted a guidance change'],
  read_scaffold: ['Reading the scaffold', 'Read the scaffold'],
  all_standards: ['Listing the Standards', 'Listed the Standards'],
  all_open_issues: ['Listing the open Issues', 'Listed the open Issues'],
  render_confirmation: ['Asking you to confirm', 'Asked you to confirm'],
  render_navigate: ['Showing you where', 'Showed you where'],
  render_handoff: ['Preparing a handoff', 'Prepared a handoff'],
  onboarding_state: ['Checking where you are', 'Checked where you are'],
  render_install_picker: ['Showing the install steps', 'Showed the install steps'],
  render_prompt_buttons: ['Preparing a prompt', 'Prepared a prompt'],
  render_spec_card: ['Showing the spec', 'Showed the spec'],
  render_decision: ['Showing the decision', 'Showed the decision'],
  render_invite: ['Showing the invite', 'Showed the invite'],
};

const SURFACES = new Set(['scaffold', 'standard', 'spec', 'issue']);

const str = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max ? v : undefined;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function buildPageTools(defs: readonly AgentToolDefinition[], deps: PageToolDeps): PageToolDefinition[] {
  return defs.map((def): PageToolDefinition => {
    const base = {
      name: def.name,
      description: HOST_TOOL_DESCRIPTIONS[def.name] ?? def.description,
      jsonSchema: def.inputSchema,
      ...(TOOL_LABELS[def.name]
        ? { runningDescription: TOOL_LABELS[def.name][0], completedDescription: TOOL_LABELS[def.name][1] }
        : {}),
    };
    if (def.hostRead) {
      return {
        ...base,
        execute: (args) => {
          if (!deps.hostRead) return `Error: ${def.name} is not available on this page.`;
          const section = args.section === undefined ? undefined : str(args.section, 80);
          if (args.section !== undefined && !section) return `Error: ${def.name} \`section\` must be a short word such as "build".`;
          return deps.hostRead(def.name, section);
        },
      };
    }
    if (def.panel) {
      return {
        ...base,
        execute: (args) => {
          if (!deps.panel) return `Error: ${def.name} is not available on this page.`;
          if (!isPlainObject(args)) return 'Error: tool arguments must be an object.';
          return deps.panel(def.name, args);
        },
      };
    }
    switch (def.name) {
      case 'render_confirmation':
        return {
          ...base,
          execute: async (args) => {
            const message = str(args.message, 4000);
            if (!message) return 'Error: render_confirmation needs a non-empty `message`.';
            const ok = await deps.confirm({
              message,
              confirmLabel: str(args.confirmLabel, 40),
              cancelLabel: str(args.cancelLabel, 40),
            });
            return ok ? 'confirmed' : 'cancelled';
          },
        };
      case 'render_navigate':
        return {
          ...base,
          execute: (args) => {
            const surface = args.surface === undefined ? 'scaffold' : args.surface;
            if (typeof surface !== 'string' || !SURFACES.has(surface)) {
              return 'Error: render_navigate `surface` must be one of scaffold, standard, spec, issue.';
            }
            const ref = args.ref === undefined ? undefined : str(args.ref, 200);
            if (args.ref !== undefined && !ref) return 'Error: render_navigate `ref` must be a short handle such as dec-3.';
            if (surface !== 'scaffold' && !ref) return `Error: render_navigate on surface '${surface}' needs a \`ref\`.`;
            deps.navigate({
              surface: surface as NavigateRequest['surface'],
              ref,
              phase: typeof args.phase === 'string' && PHASES.has(args.phase) ? (args.phase as Phase) : undefined,
              tool: str(args.tool, 80),
              transition:
                typeof args.transition === 'string' && PHASES.has(args.transition) && args.transition !== 'draft'
                  ? (args.transition as Transition)
                  : undefined,
              button: str(args.button, 120),
            });
            return 'navigated';
          },
        };
      case 'render_handoff':
        return {
          ...base,
          execute: (args) => {
            const target = str(args.target, 80);
            const prompt = str(args.prompt, 20000);
            if (!target || !prompt) return 'Error: render_handoff needs `target` and `prompt`.';
            deps.handoff({ target, prompt, reason: str(args.reason, 500) });
            return 'shown';
          },
        };
      default:
        return {
          ...base,
          execute: (args) => {
            if (!isPlainObject(args)) return Promise.resolve('Error: tool arguments must be an object.');
            return deps.execute(def.name, args);
          },
        };
    }
  });
}
