// spec-page redesign — the Spec page's copy-prompt buttons. Every hand-off to the coding
// agent uses one, so it is recognisable at a glance: the prompt mark, then what the prompt
// does. Filled when something is waiting on it (an open decision or comment, a failing
// criterion, a phase ready to move); outline when nothing is, or Memex cannot tell.
// spec-697: a click copies one line ("Build spec-12") and the shared card beside the
// button shows exactly what was copied (CopyPromptButton); no toast, no manual-copy dialog.
import { CopyPromptButton } from '../components/CopyPromptButton';
import { usePromptObject } from '../hooks/usePromptObject';
import { useSpecPage } from './pageContext';
import type { PromptVars } from './prompts';

/** A Scaffold prompt (by node id), filled for this Spec and item, as a copy-prompt button. */
export function ItemPrompt({ k, vars, waiting, fixed, large }: { k: string; vars?: PromptVars; waiting?: boolean; fixed?: boolean; large?: boolean }) {
  const page = useSpecPage();
  const objectOf = usePromptObject();
  const { handle } = page.model.doc;
  const context = {
    spec: objectOf(handle, `specs/${handle}`),
    // The item a prompt is about, by its bare handle (the line names the Spec beside it).
    ac: vars?.itemHandle ?? '',
    itemHandle: vars?.itemHandle ?? '',
  };
  return <CopyPromptButton buttonId={k} context={context} form="mark" waiting={waiting} fixed={fixed} large={large} agentConnected={page.agentConnected} />;
}
