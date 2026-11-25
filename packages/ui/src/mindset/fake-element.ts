// spec-585 t-7 (ac-18): the e2e double for `<mindset-agent>`.
//
// Loaded by loadMindsetElement ONLY when the server reports `fake: true`
// (MEMEX_MINDSET_FAKE=1, never honoured in production). It implements the slice of
// the element surface Memex uses — configure / send / stop / setPageTools /
// setSituationalAwareness, the agent + conversation-id attributes and the three DOM
// events — and plays SCRIPTED turns a journey queues on `window.__mindsetFake`.
//
// It REALLY invokes the page tools Memex registered, so a journey still proves the
// server gates, the confirm dialog and the rows written. It does not imitate
// Mindset's UI: journeys assert Memex-owned outcomes, and Mindset's real UI is the
// live smoke's job (std-17).
import type { MindsetAgentConfig, PageToolDefinition } from './element';

/** One step of a scripted turn: the agent says something, or calls a page tool. */
/** `onlyIfConfirmed` plays the agent's side of propose-then-confirm: the step runs
 *  only when the most recent render_confirmation answered "confirmed". */
export type FakeStep = { say: string } | { tool: string; args?: Record<string, unknown>; onlyIfConfirmed?: boolean };

interface FakeControl {
  /** Queue the next turn's steps; each send() consumes one queued turn. */
  queue(steps: FakeStep[]): void;
  /** What the host most recently set, for journeys to assert. */
  situationalAwareness: Record<string, string>;
  pageToolNames: string[];
  /** Every tool call the fake made, with what the page tool returned. */
  toolCalls: { name: string; args: Record<string, unknown>; result: string }[];
  configureCount: number;
}

declare global {
  interface Window {
    __mindsetFake?: FakeControl;
  }
}

function control(): FakeControl {
  window.__mindsetFake ??= {
    queue(steps) {
      turns.push(steps);
    },
    situationalAwareness: {},
    pageToolNames: [],
    toolCalls: [],
    configureCount: 0,
  };
  return window.__mindsetFake;
}

const turns: FakeStep[][] = [];
let conversationSeq = 0;

class FakeMindsetAgent extends HTMLElement {
  private tools = new Map<string, PageToolDefinition>();
  private configured = false;
  private transcript!: HTMLElement;
  private conversationId: string | null = null;

  connectedCallback(): void {
    if (this.transcript) return;
    this.transcript = document.createElement('div');
    this.transcript.dataset.testid = 'mindset-fake-transcript';
    this.appendChild(this.transcript);
    // A bare composer, so a journey types a turn the way a user does in the real
    // element (whose composer lives in its shadow root).
    const input = document.createElement('textarea');
    input.dataset.testid = 'mindset-fake-input';
    input.setAttribute('aria-label', 'Message the agent');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Send';
    button.dataset.testid = 'mindset-fake-send';
    button.addEventListener('click', () => {
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      this.send(text);
    });
    this.append(input, button);
  }

  configure(config: MindsetAgentConfig): void {
    const c = control();
    c.configureCount += 1;
    this.configured = true;
    this.transcript?.replaceChildren();
    this.setPageTools(config.pageTools ?? []);
    this.setSituationalAwareness(config.situationalAwareness ?? {});
    const supplied = this.getAttribute('conversation-id');
    this.conversationId = supplied || null;
    if (supplied) this.emit('mindset:conversation', { type: 'conversation_id', conversationId: supplied });
    // Like the real element, validate the credential at mount.
    void Promise.resolve()
      .then(() => config.getSession())
      .then((body) => {
        if (!body || typeof (body as { session?: unknown }).session !== 'string') {
          this.emit('mindset:error', { code: 'invalid-auth', message: 'getSession returned no session' });
        }
      })
      .catch(() => this.emit('mindset:error', { code: 'invalid-auth', message: 'getSession failed' }));
  }

  setPageTools(tools: PageToolDefinition[]): void {
    this.tools = new Map(tools.map((t) => [t.name, t]));
    control().pageToolNames = tools.map((t) => t.name).sort();
  }

  setSituationalAwareness(entries: Record<string, string>): void {
    control().situationalAwareness = { ...entries };
  }

  stop(): void {
    this.emit('mindset:runtime-event', { type: 'run_error', aborted: true, message: 'stopped' });
  }

  sendMessage(text: string, opts?: { silent?: boolean }): Promise<void> {
    if (!opts?.silent) {
      this.send(text);
      return Promise.resolve();
    }
    if (!this.configured) {
      this.emit('mindset:error', { code: 'not-configured', message: 'sendMessage() before configure()' });
      return Promise.resolve();
    }
    // A silent message is never drawn, as on the real element; only the agent's reply is.
    // It is kept as a hidden row so tests can read what the agent was told.
    this.row('silent', text);
    this.transcript?.lastElementChild?.setAttribute('hidden', '');
    return this.play(turns.shift() ?? [{ say: 'OK.' }]);
  }

  send(text: string, opts?: { from?: 'page' }): void {
    if (!this.configured) {
      this.emit('mindset:error', { code: 'not-configured', message: 'send() before configure()' });
      return;
    }
    // spec-643: a page-reported line is drawn apart from the person's own messages, as the
    // real element draws `send(text, { from: 'page' })` as a page event.
    this.row(opts?.from === 'page' ? 'page' : 'user', text);
    void this.play(turns.shift() ?? [{ say: 'OK.' }]);
  }

  private async play(steps: FakeStep[]): Promise<void> {
    this.emit('mindset:runtime-event', { type: 'run_started' });
    let toolCount = 0;
    let lastConfirmation: string | null = null;
    for (const step of steps) {
      if ('say' in step) {
        this.emit('mindset:runtime-event', { type: 'text_delta', content: step.say });
        this.row('assistant', step.say);
        continue;
      }
      if (step.onlyIfConfirmed && lastConfirmation !== 'confirmed') continue;
      const tool = this.tools.get(step.tool);
      const id = `fake-call-${++toolCount}`;
      this.emit('mindset:runtime-event', { type: 'tool_start', toolName: step.tool, toolCallId: id });
      const args = step.args ?? {};
      const result = tool ? String(await tool.execute(args)) : `Error: no page tool named ${step.tool}`;
      if (step.tool === 'render_confirmation') lastConfirmation = result;
      control().toolCalls.push({ name: step.tool, args, result });
      this.row('tool', `${step.tool} → ${result.split('\n\n')[0]}`, step.tool);
      this.emit('mindset:runtime-event', { type: 'tool_end', toolName: step.tool, toolCallId: id, durationMs: 1, isError: result.startsWith('Error:') });
    }
    if (!this.conversationId) {
      this.conversationId = `fake-conv-${++conversationSeq}`;
      this.setAttribute('conversation-id', this.conversationId);
      this.emit('mindset:conversation', { type: 'conversation_id', conversationId: this.conversationId });
    }
    this.emit('mindset:runtime-event', { type: 'run_finished' });
  }

  private row(role: string, text: string, tool?: string): void {
    const el = document.createElement('div');
    el.dataset.testid = `mindset-fake-${role}`;
    if (tool) el.dataset.tool = tool;
    el.textContent = text;
    this.transcript?.appendChild(el);
  }

  private emit(type: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }
}

export function defineFakeMindsetAgent(): void {
  control();
  if (!customElements.get('mindset-agent')) customElements.define('mindset-agent', FakeMindsetAgent);
}
