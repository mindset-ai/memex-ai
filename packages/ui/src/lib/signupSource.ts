// spec-632 dec-3: approved source parameters from the link that opened the login screen.
// Held in memory for this page only and sent with the signup request. The server
// validates them again; nothing here reaches analytics or an ad platform.
import { readSignupSourceFromSearch, type SignupSource } from '@memex/shared';

let remembered: SignupSource | null = null;

/** Keeps the parameters in `search`. A later URL without any does not erase them. */
export function rememberSignupSource(search: string): void {
  remembered = readSignupSourceFromSearch(search) ?? remembered;
}

/** The request-body fragment for a signup call. */
export function signupSourceBody(): { source?: SignupSource } {
  return remembered ? { source: remembered } : {};
}

/** Test-only reset. */
export function _resetSignupSource(): void {
  remembered = null;
}
