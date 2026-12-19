import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregate, parseUsage } from './update-stats.mjs';

test('usage preserves the public partial-count warning and rejects unavailable counts', () => {
  assert.deepEqual(parseUsage('<p class="login-usage-count">약 12,130명 · 일부 방 미확인</p>'), {
    count: 12130,
    partial: true,
  });
  assert.deepEqual(parseUsage('<p class="login-usage-count">약 900명</p>'), { count: 900, partial: false });
  assert.throws(() => parseUsage('<p class="login-usage-count">인원 확인 불가</p>'));
});

test('activity uses KST midnight and includes only the last 365 days', () => {
  const times = [
    '2024-12-31T14:59:59Z',
    '2024-12-31T15:00:00Z',
    '2025-12-30T15:00:00Z',
    '2025-12-31T14:59:59Z',
    '2025-12-31T15:00:00Z',
  ];
  assert.deepEqual(aggregate(times.map(Date.parse), '2025-12-31'), { '2025-01-01': 1, '2025-12-31': 2 });
});
