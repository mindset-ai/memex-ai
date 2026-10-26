// spec-591 t-12 — an evidence note as the page shows it: plain text, with http(s) links
// made clickable (s-3 § Security; dec-7). Nothing is ever rendered as HTML or markdown:
// every part is a React text node (escaped) or an <a> whose href passed the same
// http(s)-only guard references use (`safeHref`). A link opens in a new tab with
// rel="noopener noreferrer". Any other scheme (javascript:, data:, mailto:) stays text.
// So does a URL with userinfo ("https://bank.test@evil.test" shows one host and opens
// another). Invisible format and control characters (e.g. a right-to-left override) are
// dropped from a link, and the link is laid out dir="ltr", so a bidi override before it
// cannot reverse its text: what it shows is what it opens.

import { Fragment } from 'react';
import { safeHref } from '../plan/references/referenceLink';

export type LinkPart = { kind: 'text'; text: string } | { kind: 'link'; text: string; href: string };

// A candidate: http(s):// then anything up to whitespace, a quote or an angle bracket, so
// neither can carry markup or an attribute into the href.
const CANDIDATE = /https?:\/\/[^\s<>"'`]+/gi;
// Sentence punctuation after a link ("see https://x.test." / "(https://x.test)") is text;
// a closing parenthesis stays when it closes one opened inside the link (".../Foo_(bar)").
const TRAILING = new Set(['.', ',', ';', ':', '!', '?', ')', ']', '}']);
const FORMAT_CHARS = /[\p{Cf}\p{Cc}]/gu;

const count = (text: string, ch: string) => text.split(ch).length - 1;

/** The candidate without the sentence punctuation that follows it. */
function trimTrailing(candidate: string): string {
  let url = candidate;
  while (url.length > 0 && TRAILING.has(url[url.length - 1]!)) {
    if (url.endsWith(')') && count(url, '(') >= count(url, ')')) break;
    url = url.slice(0, -1);
  }
  return url;
}

/** The href to open, or null: http(s), parseable, and no userinfo. */
function linkHref(url: string): string | null {
  const href = safeHref(url);
  if (!href) return null;
  const parsed = new URL(href);
  return parsed.username || parsed.password ? null : href;
}

/** The note split into text and http(s) links, in order; adjacent text is merged. */
export function splitLinks(text: string): LinkPart[] {
  const parts: LinkPart[] = [];
  const pushText = (chunk: string) => {
    if (chunk.length === 0) return;
    const last = parts[parts.length - 1];
    if (last?.kind === 'text') parts[parts.length - 1] = { kind: 'text', text: last.text + chunk };
    else parts.push({ kind: 'text', text: chunk });
  };
  let at = 0;
  for (const match of text.matchAll(CANDIDATE)) {
    const start = match.index ?? 0;
    const url = trimTrailing(match[0]);
    const shown = url.replace(FORMAT_CHARS, '');
    const href = linkHref(shown);
    pushText(text.slice(at, start));
    if (href) parts.push({ kind: 'link', text: shown, href });
    else pushText(url);
    at = start + url.length;
  }
  pushText(text.slice(at));
  return parts;
}

export function LinkifiedText({ text }: { text: string }) {
  return (
    <>
      {splitLinks(text).map((part, i) =>
        part.kind === 'link' ? (
          <a
            key={i}
            href={part.href}
            dir="ltr"
            target="_blank"
            rel="noopener noreferrer"
            className="break-all text-accent underline underline-offset-2 hover:text-primary"
          >
            {part.text}
          </a>
        ) : (
          <Fragment key={i}>{part.text}</Fragment>
        ),
      )}
    </>
  );
}
