// spec-648 (ac-1): the one way to open a page's in-app agent. It sits at the END of the
// page header's actions on every page that has an agent, so it is always in the same
// place. Pressed while the panel is open; pressing it again closes the panel (the
// panel's own collapse control does the same).

import { Button } from '../ui';
import { useAgentPanel, type AgentPanelId } from './agentPanel';

/** `onOpen` replaces the plain open when the page has a better way in — the Spec page
 *  opens its column on the Assistant tab even when Detail was the last one shown. */
export function AskButton({ agent, onOpen }: { agent: AgentPanelId; onOpen?: () => void }) {
  const { open, setOpen } = useAgentPanel(agent);
  // Every agent but the Spec assistant docks in ResizableChatRail, which is desktop-only
  // (`hidden md:flex`): below md an Ask there would toggle a panel nobody can see, so the
  // button hides with its rail. The Spec assistant docks in DocumentShell at every width.
  const display = agent === 'spec' ? 'inline-flex' : 'hidden md:inline-flex';
  return (
    <Button
      type="button"
      variant={open ? 'agent' : 'agent-outline'}
      size="sm"
      aria-pressed={open}
      onClick={() => (open ? setOpen(false) : onOpen ? onOpen() : setOpen(true))}
      data-testid="ask-agent-button"
      title={open ? 'Close the agent' : 'Ask the agent about this page'}
      className={`${display} items-center gap-1.5`}
    >
      <svg className="w-3.5 h-3.5 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h8M8 14h5M21 12a8 8 0 01-8 8H7l-4 3v-7a8 8 0 018-8h2a8 8 0 018 4z" />
      </svg>
      Ask
    </Button>
  );
}
