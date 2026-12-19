import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import { activityStart, day } from '../src/utils/activity.mjs';

const file = new URL('../public/bot-stats.json', import.meta.url);

const kstDate = (time) => new Date(time + 9 * 3600000).toISOString().slice(0, 10);

// Only locally defined messages are safe to print. CLI errors can include private URLs.
class StatsError extends Error {}

function failureReason(error) {
  if (error instanceof StatsError) return error.message;
  if (error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT') return 'timeout';
  if (error?.code === 'ENOENT') return 'command not found';
  if (error instanceof SyntaxError) return 'invalid JSON';
  if (error?.stderr !== undefined) {
    const status = String(error.stderr).match(/\(HTTP ([45]\d{2})\)/);
    return status ? `HTTP ${status[1]}` : 'command failed';
  }
  return 'request failed';
}

export function parseUsage(html) {
  const match = html.match(/<p class="login-usage-count">\s*약 ([\d,]+)명( · 일부 방 미확인)?\s*<\/p>/);
  if (!match) throw new StatsError('missing usage count');
  const count = Number(match[1].replaceAll(',', ''));
  if (!Number.isSafeInteger(count)) throw new StatsError('invalid usage count');
  return { count, partial: Boolean(match[2]) };
}

export function aggregate(times, today) {
  const start = activityStart(today);
  const counts = {};
  for (const time of times) {
    const date = kstDate(time);
    if (Date.parse(date) >= start && date <= today) counts[date] = (counts[date] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => b.localeCompare(a)));
}

function readCommits(local, env, repo) {
  const options = {
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 240000,
    maxBuffer: 16 * 1024 * 1024,
  };
  if (!local && !/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) throw new StatsError('missing or invalid repository');
  if (!local && env.GITHUB_ACTIONS && !env.GH_TOKEN) throw new StatsError('missing GH_TOKEN');
  return local
    ? execFileSync('git', ['-C', local, 'log', 'main', '--format=%H %cI %P'], options)
    : execFileSync(
        'gh',
        [
          'api',
          '--paginate',
          'repos/' + repo + '/commits?sha=main&per_page=100',
          '--jq',
          '.[] | [.sha, .commit.committer.date, .parents[].sha] | @tsv',
        ],
        options
      );
}

export function commits(today, local, env = process.env) {
  // Keep identifiers in memory only. A failed source aborts the whole aggregate.
  const unique = new Set();
  const calendarTimes = [];
  function collect(lines) {
    let valid = false;
    for (const line of lines.trim().split(/\r?\n/)) {
      const [sha, timestamp, ...parents] = line.split(/\s+/);
      if (!sha) continue;
      const seen = unique.has(sha);
      unique.add(sha);
      const time = Date.parse(timestamp);
      if (!Number.isFinite(time)) continue;
      // The lifetime total includes merges; the calendar tracks non-merge work.
      if (!seen && parents.length < 2) calendarTimes.push(time);
      valid = true;
    }
    if (lines.trim() && !valid) throw new StatsError('invalid activity dates');
  }
  if (local) {
    for (const path of Array.isArray(local) ? local : [local]) collect(readCommits(path, env));
  } else {
    const { BOT_REPOSITORY, FORTUNE_TOKEN, SITE_TOKEN, FORTUNE_REPOSITORY, SITE_REPOSITORY, ...base } = env;
    const sources = [['BOT_REPOSITORY', BOT_REPOSITORY, base.GH_TOKEN]];
    if (SITE_REPOSITORY || FORTUNE_REPOSITORY) {
      if (!FORTUNE_REPOSITORY || !SITE_REPOSITORY)
        throw new StatsError('missing FORTUNE_REPOSITORY or SITE_REPOSITORY');
      sources.push(
        ['FORTUNE_REPOSITORY', FORTUNE_REPOSITORY, FORTUNE_TOKEN || base.GH_TOKEN],
        ['SITE_REPOSITORY', SITE_REPOSITORY, SITE_TOKEN || base.GH_TOKEN]
      );
    }
    for (const [source, repo, GH_TOKEN] of sources) {
      try {
        collect(readCommits(undefined, { ...base, GH_TOKEN }, repo));
      } catch (error) {
        throw new StatsError(source + ': ' + failureReason(error));
      }
    }
  }
  return { total: unique.size, counts: aggregate(calendarTimes, today) };
}

const validDate = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;
const validCount = (value) => Number.isSafeInteger(value) && value >= 0;

function latest(key, saved, deployed, now) {
  if (!validDate(deployed?.date) || deployed.date > kstDate(now)) return undefined;
  const { date, updatedAt, count, partial, counts } = deployed;
  if (updatedAt !== undefined && (!validCount(updatedAt) || updatedAt > now || kstDate(updatedAt) !== date))
    return undefined;
  // For legacy snapshots without timestamps, prefer the deployed copy on equal dates.
  if (saved && (date < saved.date || (date === saved.date && (updatedAt ?? 0) < (saved.updatedAt ?? 0)))) return saved;
  if (key === 'usage') {
    return validCount(count) && typeof partial === 'boolean' ? { date, updatedAt, count, partial } : undefined;
  }
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return undefined;
  // Never combine a legacy calendar with a lifetime total from a different collection.
  const { total } = deployed;
  if (!validCount(total)) return undefined;
  const start = Date.parse(date) - 364 * day;
  if (
    !Object.entries(counts).every(
      ([key, value]) => validDate(key) && key <= date && Date.parse(key) >= start && validCount(value)
    )
  )
    return undefined;
  // Older deployments may still contain a full year of daily counts.
  const cutoff = activityStart(date);
  return {
    date,
    updatedAt,
    total,
    counts: Object.fromEntries(Object.entries(counts).filter(([key]) => Date.parse(key) >= cutoff)),
  };
}

export async function loadUsage(request = fetch) {
  const res = await request('https://talk.gorani.me/', { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new StatsError(`HTTP ${res.status}`);
  return parseUsage(await res.text());
}

export async function refresh(saved, deployed, { now = Date.now(), usage = loadUsage, activity = commits } = {}) {
  const date = kstDate(now);
  // Only an explicit 404 (or local generation) permits bootstrapping from the checkout.
  const stats =
    deployed === undefined
      ? { ...saved }
      : {
          usage: latest('usage', saved.usage, deployed?.usage, now),
          activity: latest('activity', saved.activity, deployed?.activity, now),
        };
  try {
    stats.usage = { date, updatedAt: now, ...(await usage()) };
  } catch (error) {
    console.warn(`Usage unavailable: ${failureReason(error)}.`);
  }
  try {
    stats.activity = { date, updatedAt: now, ...activity(date) };
  } catch (error) {
    console.warn(`Activity unavailable: ${failureReason(error)}.`);
  }
  if (!stats.activity || !stats.usage)
    throw new Error('Cannot recover latest statistics; refusing to replace the current deployment');
  return stats;
}

export async function loadDeployed(request = fetch) {
  try {
    const res = await request('https://bot.gorani.me/bot-stats.json', { signal: AbortSignal.timeout(8000) });
    if (res.status === 404) return undefined;
    if (!res.ok) throw new StatsError(`HTTP ${res.status}`);
    return (await res.json()) ?? null;
  } catch (error) {
    console.warn(`Deployed statistics unavailable: ${failureReason(error)}.`);
  }
  return null;
}

async function update() {
  const saved = JSON.parse(await readFile(file, 'utf8').catch(() => '{}'));
  const local = process.argv.length > 2 ? process.argv.slice(2) : undefined;
  const deployed = local ? undefined : await loadDeployed();
  const stats = await refresh(saved, deployed, { activity: (date) => commits(date, local) });
  await writeFile(file, JSON.stringify(stats, null, 2) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await update();
