import type { Task } from '../api/types';
import { MarkdownText } from './chat/MarkdownText';

// A task's acceptance-criteria checklist: `[x]` / `[ ]` and the item, a done item struck
// through. One renderer for the tabbed TaskPanel and the new Spec page's Detail
// (spec-578 t-16), so the two read the same list the same way.
export function TaskChecklist({ items, className = '' }: { items: Task['acceptanceCriteria']; className?: string }) {
  if (!items || items.length === 0) return null;
  return (
    <div className={`space-y-0.5 ${className}`}>
      {items.map((item, i) => (
        <div key={i} data-testid="task-checklist-item" data-done={String(item.done)} className="flex items-center gap-1.5 text-[11px]">
          <span className={item.done ? 'text-status-success-text' : 'text-muted'}>{item.done ? '[x]' : '[ ]'}</span>
          <MarkdownText inline className={item.done ? 'text-muted line-through' : 'text-secondary'}>
            {item.description}
          </MarkdownText>
        </div>
      ))}
    </div>
  );
}
