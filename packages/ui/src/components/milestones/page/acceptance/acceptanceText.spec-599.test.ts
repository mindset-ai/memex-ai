// @vitest-environment node
// spec-599 (ac-17) — an AC act refused because the milestone was archived meanwhile means the
// page is behind the server: the refusal is shown as said, and the page reloads (stale), as
// for Done or an AC someone else removed first.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONE_ARCHIVED_CODE, MILESTONE_DONE_CODE } from '@memex/shared';
import { ApiError } from '../../../../api/errors';
import { refusalOf } from './acceptanceText';

const AC_17 = 'mindset-prod/memex-building-itself/specs/spec-599/acs/ac-17';

describe('spec-599: an archived milestone makes an AC refusal stale', () => {
  it('reloads on MILESTONE_ARCHIVED_CODE, with the server words, as on Done', () => {
    tagAc(AC_17);
    const archived = refusalOf(new ApiError(400, 'ms-4 is archived. Restore it to change it.', MILESTONE_ARCHIVED_CODE), 'x');
    expect(archived).toEqual({ message: 'ms-4 is archived. Restore it to change it.', stale: true });
    expect(refusalOf(new ApiError(409, 'Done', MILESTONE_DONE_CODE), 'x').stale).toBe(true);
    expect(refusalOf(new ApiError(400, 'Something else', 'other_code'), 'x').stale).toBe(false);
  });
});
