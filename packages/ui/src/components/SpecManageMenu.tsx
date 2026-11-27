// The Spec-level actions menu — the Spec page's one ⋯ menu (spec-645). The page adds its
// own items (Sensitive, Pause…, Stats, Move back) through `pageItems`, so every Spec
// action sits in this one list.
//
// A reader without write access gets Download MD only, as the tabbed page has always
// offered them. Archive goes through ArchiveSpecDialog (spec-521: it asks why, and says
// agents stop reading the Spec), never a bare confirm.

import { useCallback, useState, type RefObject } from 'react';
import { useNavigate } from 'react-router-dom';
import type { DocWithGraph } from '../api/types';
import { SpecMenu, type SpecMenuItem } from './SpecMenu';
import { RenameSpecDialog } from './RenameSpecDialog';
import { ShareModal } from './ShareModal';
import { DownloadMdDialog } from './DownloadMdDialog';
import { InitPromptDialog } from './InitPromptDialog';
import { CreateVersionDialog } from './CreateVersionDialog';
import { MoveSpecDialog } from './MoveSpecDialog';
import { ArchiveSpecDialog } from './ArchiveSpecDialog';
import { specToMarkdown, downloadMarkdown, type CommentMaps, type MarkdownOptions } from '../utils/specMarkdown';
import { renderSpecInitPrompt, type InitPromptMode } from '../utils/specInitPrompt';
import { tenantPath } from '../utils/tenantUrl';

type Dialog = 'rename' | 'share' | 'download' | 'initPrompt' | 'createVersion' | 'move' | 'archive';

interface SpecManageMenuProps {
  doc: DocWithGraph;
  canWrite: boolean;
  comments: CommentMaps;
  openCommentCount: number;
  /** Re-read the doc after a rename or a version cut. */
  onChanged: () => void;
  /** The page's own actions, listed after the Spec actions for a writer (spec-645). */
  pageItems?: SpecMenuItem[];
  /** Read-only items a reader without write access also gets (e.g. Stats). */
  readerItems?: SpecMenuItem[];
  ariaLabel?: string;
  buttonClassName?: string;
  triggerRef?: RefObject<HTMLButtonElement | null>;
}

export function SpecManageMenu({
  doc,
  canWrite,
  comments,
  openCommentCount,
  onChanged,
  pageItems = [],
  readerItems = [],
  ariaLabel,
  buttonClassName,
  triggerRef,
}: SpecManageMenuProps) {
  const navigate = useNavigate();
  const [open, setOpen] = useState<Dialog | null>(null);
  const close = useCallback(() => setOpen(null), []);

  const download: SpecMenuItem = { label: 'Download MD', onClick: () => setOpen('download'), separatorBefore: true };
  const items: SpecMenuItem[] = canWrite
    ? [
        { label: 'Rename', onClick: () => setOpen('rename') },
        { label: 'Share', onClick: () => setOpen('share') },
        download,
        { label: 'Spec Coding Agent', onClick: () => setOpen('initPrompt') },
        ...pageItems,
        /* spec-448 t-8 (ac-33): versioning UI is spec-only in v1. */
        ...(doc.docType === 'spec'
          ? [{ label: 'Create new version', onClick: () => setOpen('createVersion'), separatorBefore: true }]
          : []),
        { label: 'Move to another memex', onClick: () => setOpen('move'), separatorBefore: true },
        { label: 'Archive', danger: true, separatorBefore: true, onClick: () => setOpen('archive') },
      ]
    : [...readerItems, download];

  const handleDownload = (options: MarkdownOptions) => {
    const md = specToMarkdown(doc, comments, options);
    const slug = doc.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    downloadMarkdown(`${doc.handle}${slug ? `-${slug}` : ''}.md`, md);
    close();
  };

  const handleInitPromptCopy = async (mode: InitPromptMode) => {
    await navigator.clipboard.writeText(renderSpecInitPrompt(doc, openCommentCount, mode));
  };

  return (
    <>
      <SpecMenu
        items={items}
        ariaLabel={ariaLabel ?? `Actions for ${doc.title}`}
        buttonClassName={buttonClassName}
        triggerRef={triggerRef}
      />
      {open === 'rename' && (
        <RenameSpecDialog docId={doc.id} currentTitle={doc.title} onClose={close} onRenamed={onChanged} />
      )}
      {open === 'share' && <ShareModal docId={doc.id} onClose={close} />}
      {open === 'download' && <DownloadMdDialog onConfirm={handleDownload} onClose={close} />}
      {open === 'initPrompt' && <InitPromptDialog onCopy={handleInitPromptCopy} onClose={close} />}
      {open === 'createVersion' && <CreateVersionDialog docId={doc.id} onClose={close} onCreated={onChanged} />}
      {open === 'move' && (
        <MoveSpecDialog
          docId={doc.id}
          title={doc.title}
          decisionCount={(doc.decisions ?? []).length}
          taskCount={(doc.tasks ?? []).length}
          commentCount={openCommentCount}
          onClose={close}
        />
      )}
      {open === 'archive' && (
        <ArchiveSpecDialog
          docId={doc.id}
          title={doc.title}
          onClose={close}
          onArchived={() => navigate(tenantPath('/specs'))}
        />
      )}
    </>
  );
}
