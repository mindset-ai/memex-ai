// spec-418 t-2 (ac-37): the bound on a tag's scope and its value, each. Chosen to hold any
// real `scope::value` while rejecting the pathological (a pasted paragraph). The server's
// tags service enforces it; it lives here so a client that pre-checks a tag (spec-590's
// New milestone dialog) states the very value checked (std-50).
export const TAG_PART_MAX_LENGTH = 128;
