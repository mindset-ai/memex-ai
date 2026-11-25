// spec-585 t-4 (ac-11): the `<mindset-agent>` element — its typed surface and the
// one place the page loads it.
//
// There is no npm package: the SDK is served from the Mindset host and always the
// current build. One Mindset SDK per page — a second definition of the tag is a
// MindsetAgentTagCollisionError — so the script is injected at most once, however
// many agent surfaces mount.
import type { DetailedHTMLProps, HTMLAttributes } from 'react';
import type { MindsetUiConfig } from './api';

/** A page tool, per the element surface the mindset-four repo documents (setPageTools). */
export interface PageToolDefinition {
  name: string;
  description: string;
  /** Guidance for the model — NOT a validator; every handler validates its own args. */
  jsonSchema: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => string | Promise<string>;
  /** What the chat's activity row reads while the tool runs. For the person; never sent to the model. */
  runningDescription?: string;
  /** What the row reads once it has finished. */
  completedDescription?: string;
}

export interface MindsetAgentConfig {
  getSession: () => Promise<unknown>;
  pageTools?: PageToolDefinition[];
  situationalAwareness?: Record<string, string>;
}

/** The element's methods, per the same mindset-four element surface. */
export type MindsetAgentElement = HTMLElement & {
  configure(config: MindsetAgentConfig): void;
  /** `{ from: 'page' }` sends a line the page reports: Mindset draws it as a page event
   *  (part `page-event`), not as the person's message (mindset-four element-surface). */
  send(text: string, opts?: { from?: 'page' }): void;
  /** `{ silent: true }` (spec-643): the agent receives the text as an instruction from the
   *  page and nothing is drawn for it in the chat (mindset-four element-surface). */
  sendMessage(text: string, opts?: { silent?: boolean }): Promise<void>;
  stop(): void;
  setPageTools(tools: PageToolDefinition[]): void;
  setSituationalAwareness(entries: Record<string, string>): void;
};

/** `mindset:error` detail. Branch on `code`; treat unknown codes as generic. */
export interface MindsetErrorDetail {
  code: 'missing-agent' | 'invalid-auth' | 'not-configured' | 'stale-configuration' | 'turn-failed' | string;
  message: string;
}

/** `mindset:conversation` detail. */
export interface MindsetConversationDetail {
  type: 'conversation_id';
  conversationId: string;
  replacedConversationId?: string;
  replacedBecause?: 'discarded' | 'switched';
}

/** The slice of a RuntimeEvent (`mindset:runtime-event`) the host reads. Additive
 *  vocabulary: ignore unknown types. */
export interface MindsetRuntimeEvent {
  type: string;
  [k: string]: unknown;
}

type MindsetAgentJsxProps = DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & {
  agent?: string;
  'conversation-id'?: string;
  /** Plain-text empty-conversation line (mindset-four element-empty-state). An element that
   *  predates it ignores the attribute and keeps its default line. */
  'empty-state'?: string;
};

declare module 'react' {
  // React 19 renders custom elements natively; this teaches JSX the tag.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      'mindset-agent': MindsetAgentJsxProps;
    }
  }
}

export const MINDSET_TAG = 'mindset-agent';

let loading: Promise<void> | null = null;

function injectScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.dataset.mindsetSdk = '';
    script.onload = () => {
      // The bundle self-registers the tag on load; a collision is console-logged, not
      // thrown, so check the registry rather than trust onload.
      if (customElements.get(MINDSET_TAG)) resolve();
      else reject(new Error('The Mindset SDK loaded but did not register <mindset-agent>.'));
    };
    script.onerror = () => {
      script.remove();
      reject(new Error('The Mindset SDK could not be loaded.'));
    };
    document.head.appendChild(script);
  });
}

/** Load the element once per page. Under the e2e double (`config.fake`) the in-repo
 *  fake is defined instead and the real bundle is never fetched. A failed load is not
 *  memoised, so a later mount can try again. */
export function loadMindsetElement(config: MindsetUiConfig): Promise<void> {
  if (customElements.get(MINDSET_TAG)) return Promise.resolve();
  if (!loading) {
    loading = (
      config.fake
        ? import('./fake-element').then((m) => m.defineFakeMindsetAgent())
        : config.host
          ? injectScript(`https://${config.host}/sdk/mindset-agent.js`)
          : Promise.reject(new Error('Mindset is not configured on this server.'))
    ).catch((err) => {
      loading = null;
      throw err;
    });
  }
  return loading;
}
