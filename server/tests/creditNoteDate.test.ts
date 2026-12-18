import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveNoteDate } from '../src/services/creditNoteService';

describe('credit note date', () => {
  const now = new Date('2026-12-16T11:30:00.000Z'); // 17:00 IST
  it('treats today (IST) as the current time so it is never before a bill made earlier today', () => {
    assert.equal(resolveNoteDate('2026-12-16', now).getTime(), now.getTime());
  });
  it('treats another calendar day as noon IST of that day', () => {
    assert.equal(resolveNoteDate('2026-12-10', now).toISOString(), '2026-12-10T06:30:00.000Z');
  });
  it('defaults to now and keeps full timestamps', () => {
    assert.equal(resolveNoteDate(undefined, now), now);
    assert.equal(resolveNoteDate('2026-12-12T10:00:00.000Z', now).toISOString(), '2026-12-12T10:00:00.000Z');
  });
});
