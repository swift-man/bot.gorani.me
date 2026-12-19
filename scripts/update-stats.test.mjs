import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregate, loadDeployed, parseUsage, refresh } from './update-stats.mjs';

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

const date = '2026-12-19';
const now = Date.parse('2026-12-19T06:00:00Z');
const snapshot = (updatedAt, value) => ({
  usage: { date, updatedAt, count: value, partial: false },
  activity: { date, updatedAt, counts: { [date]: value } },
});
const offline = () => {
  throw new Error('offline');
};
const unavailable = { now, usage: offline, activity: offline };

test('failed same-day refresh preserves the most recent successful collection per source', async () => {
  const old = snapshot(now - 2000, 2);
  const recent = snapshot(now - 1000, 5);
  assert.deepEqual(await refresh(old, recent, unavailable), recent);
  assert.deepEqual(await refresh(recent, old, unavailable), recent);
  assert.deepEqual(await refresh(old, recent, { ...unavailable, usage: () => ({ count: 12, partial: true }) }), {
    usage: { date, updatedAt: now, count: 12, partial: true },
    activity: recent.activity,
  });
});

test('legacy snapshots prefer the deployed copy on equal dates', async () => {
  const deployed = snapshot(undefined, 5);
  assert.deepEqual(await refresh(snapshot(undefined, 2), deployed, unavailable), deployed);
});

test('invalid deployed totals and dates cannot replace the checked-in snapshot', async () => {
  const saved = snapshot(now - 2000, 2);
  const invalid = snapshot(now - 1000, 5);
  invalid.usage.count = -1;
  invalid.activity.counts = { '2026-11-31': 2 };
  await assert.rejects(refresh(saved, invalid, unavailable), /Cannot recover/);
  invalid.activity.counts = null;
  await assert.rejects(refresh(saved, invalid, unavailable), /Cannot recover/);
});

test('only a missing deployment can bootstrap from the checkout when sources fail', async () => {
  const saved = snapshot(now - 2000, 2);
  const missing = await loadDeployed(async () => new Response(null, { status: 404 }));
  assert.deepEqual(await refresh(saved, missing, unavailable), saved);
  for (const request of [
    offline,
    async () => new Response(null, { status: 503 }),
    async () => new Response('invalid'),
  ]) {
    const failed = await loadDeployed(request);
    await assert.rejects(refresh(saved, failed, unavailable), /Cannot recover/);
    await assert.rejects(refresh(saved, failed, { ...unavailable, activity: () => ({ [date]: 5 }) }), /Cannot recover/);
    await assert.rejects(
      refresh(saved, failed, { ...unavailable, usage: () => ({ count: 5, partial: false }) }),
      /Cannot recover/
    );
    assert.deepEqual(
      await refresh(saved, failed, {
        now,
        usage: () => ({ count: 5, partial: false }),
        activity: () => ({ [date]: 5 }),
      }),
      snapshot(now, 5)
    );
  }
});

test('future dates and mismatched collection timestamps cannot serve as fallbacks', async () => {
  const saved = snapshot(now - 2000, 2);
  const deployed = snapshot(now - 1000, 5);
  deployed.usage.date = '2026-12-20';
  await assert.rejects(refresh(saved, deployed, unavailable), /Cannot recover/);
  deployed.usage.date = date;
  deployed.activity.updatedAt = now - 86400000;
  await assert.rejects(refresh(saved, deployed, unavailable), /Cannot recover/);
});
