import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const file = new URL('../public/bot-stats.json', import.meta.url);
const day = 86400000;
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
  const start = Date.parse(today) - 364 * day;
  const counts = {};
  for (const time of times) {
    const date = kstDate(time);
    if (Date.parse(date) >= start && date <= today) counts[date] = (counts[date] ?? 0) + 1;
  }
  return counts;
}

export function commits(today, local, env = process.env) {
  const since = new Date(Date.parse(today) - 365 * day).toISOString();
  const repo = env.BOT_REPOSITORY;
  const options = { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 };
  if (!local && !/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) throw new StatsError('missing or invalid BOT_REPOSITORY');
  if (!local && env.GITHUB_ACTIONS && !env.GH_TOKEN) throw new StatsError('missing GH_TOKEN');
  // Keep private commit metadata out of build logs and the public artifact.
  const lines = local
    ? execFileSync('git', ['-C', local, 'log', 'main', '--no-merges', '--format=%cI', '--since=' + since], options)
    : execFileSync(
        'gh',
        [
          'api',
          '--paginate',
          'repos/' + repo + '/commits?sha=main&per_page=100&since=' + since,
          '--jq',
          '.[] | select(.parents | length < 2) | .commit.committer.date',
        ],
        options
      );
  const times = lines.trim().split(/\s+/).filter(Boolean).map(Date.parse);
  const valid = times.filter(Number.isFinite);
  if (times.length && !valid.length) throw new StatsError('invalid activity dates');
  return aggregate(valid, today);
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
  const start = Date.parse(date) - 364 * day;
  if (
    !Object.entries(counts).every(
      ([key, value]) => validDate(key) && key <= date && Date.parse(key) >= start && validCount(value)
    )
  )
    return undefined;
  return { date, updatedAt, counts };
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
    stats.activity = { date, updatedAt: now, counts: activity(date) };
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
  const local = process.argv[2];
  const deployed = local ? undefined : await loadDeployed();
  const stats = await refresh(saved, deployed, { activity: (date) => commits(date, local) });
  await writeFile(file, JSON.stringify(stats, null, 2) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await update();
