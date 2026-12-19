import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const file = new URL('../public/bot-stats.json', import.meta.url);
const day = 86400000;
const kstDate = (time) => new Date(time + 9 * 3600000).toISOString().slice(0, 10);

export function parseUsage(html) {
  const match = html.match(/<p class="login-usage-count">\s*약 ([\d,]+)명( · 일부 방 미확인)?\s*<\/p>/);
  if (!match) throw new Error('Missing usage count');
  const count = Number(match[1].replaceAll(',', ''));
  if (!Number.isSafeInteger(count)) throw new Error('Invalid usage count');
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

function commits(today, local) {
  const since = new Date(Date.parse(today) - 365 * day).toISOString();
  const repo = process.env.BOT_REPOSITORY;
  const options = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 };
  if (!local && !/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) throw new Error('Missing repository');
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
  return aggregate(lines.trim().split(/\s+/).filter(Boolean).map(Date.parse), today);
}

async function update() {
  const today = kstDate(Date.now());
  const stats = JSON.parse(await readFile(file, 'utf8').catch(() => '{}'));
  const local = process.argv[2];
  if (!local) {
    // Each Pages build starts from a fresh checkout. Preserve the last successful snapshot.
    try {
      const res = await fetch('https://bot.gorani.me/bot-stats.json', { signal: AbortSignal.timeout(8000) });
      if (res.ok) {
        const previous = await res.json();
        for (const key of ['usage', 'activity']) {
          if (previous[key]?.date > stats[key]?.date) stats[key] = previous[key];
        }
      }
    } catch {
      console.warn('Using checked-in snapshot.');
    }
  }
  try {
    const res = await fetch('https://talk.gorani.me/', { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error();
    stats.usage = { date: today, ...parseUsage(await res.text()) };
  } catch {
    console.warn('Usage unavailable; keeping previous count.');
  }
  try {
    stats.activity = { date: today, counts: commits(today, local) };
  } catch {
    console.warn('Activity unavailable; check BOT_REPOSITORY and GH_TOKEN. Keeping previous counts.');
  }
  if (!stats.activity || !stats.usage) throw new Error('Incomplete initial snapshot');
  await writeFile(file, JSON.stringify(stats, null, 2) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await update();
