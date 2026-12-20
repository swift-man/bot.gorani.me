import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aggregate, commits, loadDeployed, loadUsage, parseUsage, refresh } from './update-stats.mjs';

test('usage preserves the public partial-count warning and rejects unavailable counts', () => {
  assert.deepEqual(parseUsage('<p class="login-usage-count">약 12,130명 · 일부 방 미확인</p>'), {
    count: 12130,
    partial: true,
  });
  assert.deepEqual(parseUsage('<p class="login-usage-count">약 900명</p>'), { count: 900, partial: false });
  assert.throws(() => parseUsage('<p class="login-usage-count">인원 확인 불가</p>'));
});

test('activity uses KST midnight and the last six months, including month-end clamping', () => {
  const times = [
    '2025-06-30T14:59:59Z',
    '2025-06-30T15:00:00Z',
    '2025-12-30T15:00:00Z',
    '2025-12-31T14:59:59Z',
    '2025-12-31T15:00:00Z',
  ];
  assert.deepEqual(aggregate(times.map(Date.parse), '2025-12-31'), { '2025-07-01': 1, '2025-12-31': 2 });
  assert.deepEqual(aggregate(['2024-02-29', '2024-03-01'].map(Date.parse), '2024-08-31'), { '2024-03-01': 1 });
});

const date = '2026-12-19';
const now = Date.parse('2026-12-19T06:00:00Z');
const snapshot = (updatedAt, value) => ({
  usage: { date, updatedAt, count: value, partial: false },
  activity: { date, updatedAt, total: value + 100, counts: { [date]: value } },
});
const offline = () => {
  throw new Error('offline');
};
const unavailable = { now, usage: offline, activity: offline };

test('local totals include old commits and merges once while the calendar counts recent non-merges', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'bot-activity-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  function git(time, ...args) {
    return execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: repo,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
        GIT_AUTHOR_DATE: '2026-12-17T00:00:00Z',
        GIT_COMMITTER_DATE: time,
      },
    }).trim();
  }
  const before = '2026-12-18T14:59:59Z';
  const after = '2026-12-18T15:00:00Z';
  git(before, 'init', '-q', '-b', 'main');
  git('2025-01-01T00:00:00Z', 'commit', '--allow-empty', '-m', 'old');
  git(before, 'commit', '--allow-empty', '-m', 'base');
  git(before, 'switch', '-q', '-c', 'feature');
  git(after, 'commit', '--allow-empty', '-m', 'feature');
  git(after, 'switch', '-q', 'main');
  git(after, 'commit', '--allow-empty', '-m', 'main');
  git(after, 'merge', '--no-ff', 'feature', '-m', 'merge');
  assert.equal(git(after, 'rev-list', '--count', 'main'), '5');
  const env = { PATH: process.env.PATH, HOME: repo, GIT_CONFIG_NOSYSTEM: '1', GITHUB_ACTIONS: 'true' };
  assert.deepEqual(commits(date, repo, env), { total: 5, counts: { '2026-12-18': 1, '2026-12-19': 2 } });
  const copy = join(repo, 'copy');
  git(after, 'clone', '-q', '--local', repo, copy);
  git(after, 'commit', '--allow-empty', '-m', 'one more');
  assert.deepEqual(commits(date, [repo, copy], env), { total: 6, counts: { '2026-12-18': 1, '2026-12-19': 3 } });
  assert.throws(() => commits(date, [repo, join(repo, 'missing')], env));
});

test('remote TSV uses each repository token, deduplicates commits and excludes merges from the calendar', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-gh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, 'gh'),
    `#!/bin/sh
case "$3:$GH_TOKEN" in
  repos/test/bot/commits*:bot) printf 'a\\t2026-12-18T15:00:00Z\\nb\\t2026-12-19T00:00:00Z\\ta\\tc\\n' ;;
  repos/test/mixed/commits*:bot) printf 'c\\tinvalid\\nx\\tinvalid\\na\\t2026-12-18T15:00:00Z\\nb\\t2026-12-19T00:00:00Z\\ta\\tc\\n' ;;
  repos/test/invalid/commits*:bot) printf 'x\\tinvalid\\n' ;;
  repos/test/fortune/commits*:fortune) printf 'a\\t2026-12-18T15:00:00Z\\n' ;;
  repos/test/site/commits*:site) printf 'c\\t2026-12-18T14:59:59Z\\td\\n' ;;
  *) echo "private/path $GH_TOKEN (HTTP 404)" >&2; exit 1 ;;
esac
`,
    { mode: 0o700 }
  );
  const env = {
    PATH: dir,
    GITHUB_ACTIONS: 'true',
    BOT_REPOSITORY: 'test/bot',
    GH_TOKEN: 'bot',
    FORTUNE_REPOSITORY: 'test/fortune',
    FORTUNE_TOKEN: 'fortune',
    SITE_REPOSITORY: 'test/site',
    SITE_TOKEN: 'site',
  };
  const expected = { total: 3, counts: { '2026-12-18': 1, [date]: 1 } };
  assert.deepEqual(commits(date, undefined, env), expected);
  // Ignore invalid x and allow the later valid copy of c to reach the calendar.
  assert.deepEqual(commits(date, undefined, { ...env, BOT_REPOSITORY: 'test/mixed' }), expected);
  assert.throws(() => commits(date, undefined, { ...env, BOT_REPOSITORY: 'test/invalid' }), {
    message: 'BOT_REPOSITORY: invalid activity dates',
  });
  assert.throws(() => commits(date, undefined, { ...env, SITE_TOKEN: 'wrong' }), {
    message: 'SITE_REPOSITORY: HTTP 404',
  });
  assert.throws(() => commits(date, undefined, { ...env, FORTUNE_REPOSITORY: 'invalid' }), {
    message: 'FORTUNE_REPOSITORY: missing or invalid repository',
  });
});

test('legacy activity requires a fresh collection instead of mixing snapshots', async () => {
  const saved = snapshot(now - 2000, 2);
  const previous = snapshot(now - 1000, 5);
  delete previous.activity.total;
  await assert.rejects(refresh(saved, previous, unavailable), /Cannot recover/);
  const result = await refresh(saved, previous, {
    ...unavailable,
    activity: () => ({ total: 107, counts: { [date]: 7 } }),
  });
  assert.deepEqual(result.activity, snapshot(now, 7).activity);
});

test('complete snapshots retain only six months when the activity source is unavailable', async () => {
  const saved = snapshot(now - 2000, 2);
  const previous = snapshot(now - 1000, 5);
  previous.activity.counts['2026-06-19'] = 3;
  previous.activity.counts['2026-06-20'] = 4;
  const result = await refresh(saved, previous, unavailable);
  assert.equal(result.activity.total, previous.activity.total);
  assert.deepEqual(result.activity.counts, { '2026-06-20': 4, [date]: 5 });
});

test('activity configuration failures preserve deployed counts while usage refreshes', async (t) => {
  // Even if a configuration check regresses, no real GitHub CLI can run.
  const emptyPath = mkdtempSync(join(tmpdir(), 'bot-no-cli-'));
  t.after(() => rmSync(emptyPath, { recursive: true, force: true }));
  const warnings = t.mock.method(console, 'warn', () => {});
  const saved = snapshot(now - 2000, 2);
  const deployed = snapshot(now - 1000, 5);
  const repo = 'fixture/example';
  for (const [settings, reason] of [
    [{ BOT_REPOSITORY: '' }, 'BOT_REPOSITORY: missing or invalid repository'],
    [{ BOT_REPOSITORY: 'invalid' }, 'BOT_REPOSITORY: missing or invalid repository'],
    [{ BOT_REPOSITORY: repo, GH_TOKEN: '' }, 'BOT_REPOSITORY: missing GH_TOKEN'],
    [{ BOT_REPOSITORY: repo, SITE_REPOSITORY: repo }, 'missing FORTUNE_REPOSITORY or SITE_REPOSITORY'],
    [{ BOT_REPOSITORY: repo, GH_TOKEN: 'fixture' }, 'BOT_REPOSITORY: command not found'],
  ]) {
    const env = { PATH: emptyPath, GITHUB_ACTIONS: 'true', ...settings };
    warnings.mock.resetCalls();
    const result = await refresh(saved, deployed, {
      now,
      usage: () => ({ count: 8, partial: false }),
      activity: (today) => commits(today, undefined, env),
    });
    assert.deepEqual(result, { usage: snapshot(now, 8).usage, activity: deployed.activity });
    assert.deepEqual(
      warnings.mock.calls.map((call) => call.arguments),
      [[`Activity unavailable: ${reason}.`]]
    );
  }
});

test('warnings identify failures without exposing private command output or response bodies', async (t) => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const saved = snapshot(now - 1000, 5);
  const cliFailure = () => {
    throw Object.assign(new Error('gh api repos/private/repository'), {
      stderr: 'gh: private/repository (HTTP 403)',
    });
  };
  const result = await refresh(saved, saved, {
    now,
    usage: () => loadUsage(async () => new Response('private response', { status: 503 })),
    activity: cliFailure,
  });
  assert.deepEqual(result, saved);
  await refresh(saved, saved, {
    now,
    usage: () => parseUsage('private markup'),
    activity: () => {
      throw Object.assign(new Error('private command'), { code: 'ETIMEDOUT' });
    },
  });
  await loadDeployed(async () => new Response('private invalid JSON'));
  await loadDeployed(async () => {
    throw new Error('private URL');
  });
  assert.deepEqual(
    warnings.mock.calls.map((call) => call.arguments),
    [
      ['Usage unavailable: HTTP 503.'],
      ['Activity unavailable: HTTP 403.'],
      ['Usage unavailable: missing usage count.'],
      ['Activity unavailable: timeout.'],
      ['Deployed statistics unavailable: invalid JSON.'],
      ['Deployed statistics unavailable: request failed.'],
    ]
  );
});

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
    await assert.rejects(
      refresh(saved, failed, { ...unavailable, activity: () => ({ total: 105, counts: { [date]: 5 } }) }),
      /Cannot recover/
    );
    await assert.rejects(
      refresh(saved, failed, { ...unavailable, usage: () => ({ count: 5, partial: false }) }),
      /Cannot recover/
    );
    assert.deepEqual(
      await refresh(saved, failed, {
        now,
        usage: () => ({ count: 5, partial: false }),
        activity: () => ({ total: 105, counts: { [date]: 5 } }),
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
