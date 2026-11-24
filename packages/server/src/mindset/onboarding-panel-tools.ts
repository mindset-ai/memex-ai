// spec-643 (dec-3): the host-page tools the onboarding agent draws its page's action panel
// with. The agent never types a command or a prompt (std-23, std-34): it names WHAT to show,
// and the page renders the shared component — spec-642's install picker, a Scaffold Prompt
// Button, a spec card, a decision to answer, the invite dialog. The page validates every
// argument (the model is prompt-injectable); nothing here runs on the server.
//
// Offered only to the onboarding mode, by the definitions route. /execute never runs them:
// they are not in any MODE_TOOLS set, so a direct call is refused like any other tool.

interface PanelTool {
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
}

const PANEL_TOOLS: Readonly<Record<string, PanelTool>> = {
  render_install_picker: {
    description:
      "Show the install steps for the person's coding agent in the action panel, from the shared install picker. Pass `client` (an install route id such as claude-code, cursor, vscode, codex, claude-app, other) once they have said which agent they use; omit it to let them pick. Returns \"shown\". Never type install commands yourself.",
    inputSchema: {
      type: "object",
      properties: { client: { type: "string", description: "An install route id from onboarding_state." } },
    },
  },
  render_prompt_buttons: {
    description:
      "Show one or more Scaffold Prompt Buttons in the action panel: the person copies the prompt and pastes it into their coding agent. Pass the prompt button ids onboarding_state names (`buttonIds`), and `specRef` when the button is for a spec. Returns \"shown\". Never type prompt text yourself.",
    inputSchema: {
      type: "object",
      properties: {
        buttonIds: { type: "array", items: { type: "string" }, description: "Prompt button ids from onboarding_state." },
        specRef: { type: "string", description: "The spec the prompt is for, as onboarding_state gives it." },
      },
      required: ["buttonIds"],
    },
  },
  render_spec_card: {
    description:
      "Show a spec as a card in the action panel: its title, phase, open decisions and acceptance criteria, with a link to open it. Pass its `ref` from onboarding_state. Returns \"shown\".",
    inputSchema: {
      type: "object",
      properties: { ref: { type: "string", description: "The spec ref, <namespace>/<memex>/specs/spec-N." } },
      required: ["ref"],
    },
  },
  render_decision: {
    description:
      "Show an open decision in the action panel so the person can answer it. Pass its `ref` from onboarding_state. When they choose, you receive their choice as a message: confirm it with render_confirmation, then record it with decision(verb: 'resolve'). Returns \"shown\".",
    inputSchema: {
      type: "object",
      properties: { ref: { type: "string", description: "The decision ref, …/specs/spec-N/decisions/dec-M." } },
      required: ["ref"],
    },
  },
  render_invite: {
    description:
      "Show an \"Invite a teammate\" button in the action panel. The person sends the invite themselves in the browser; you cannot send it. Returns \"shown\".",
    inputSchema: { type: "object", properties: {} },
  },
};

/** The panel tools as the definitions route serves them, for the onboarding mode only. */
export function panelToolDefinitions(mode: string) {
  if (mode !== "onboarding") return [];
  return Object.entries(PANEL_TOOLS).map(([name, t]) => ({
    name,
    description: t.description,
    inputSchema: t.inputSchema,
    panel: true as const,
  }));
}
