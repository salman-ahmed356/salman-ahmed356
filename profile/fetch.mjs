// Reads GitHub data and saves it to profile/data/github.json.
//   PROFILE_STATS_TOKEN set -> GraphQL with your own read-only token: languages
//                              come from all your repos, private ones included
//   GITHUB_TOKEN set        -> GraphQL with the Actions token: public repos only
// Only totals reach the cards (language sizes, counts), never repo names.
//   --public          -> no token: REST API + the public contributions page (for local previews)
//   neither           -> prints a message and exits, so the cards fall back to sample data
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await readFile(path.join(dir, 'config.json'), 'utf8'));
const login = config.username;
const ownToken = process.env.PROFILE_STATS_TOKEN || '';
const token = ownToken || process.env.GITHUB_TOKEN;
const includePrivate = Boolean(ownToken);
const publicMode = process.argv.includes('--public');

if (!token && !publicMode) {
  console.log('No GITHUB_TOKEN set, so nothing was fetched. The cards will use sample data.');
  console.log('Run with --public to fetch public data without a token.');
  process.exit(0);
}

const headers = { 'User-Agent': 'profile-cards', Accept: 'application/vnd.github+json' };
if (token) headers.Authorization = `Bearer ${token}`;

async function getJson(url, init = {}) {
  const res = await fetch(url, { ...init, headers: { ...headers, ...init.headers } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}\n${await res.text()}`);
  return res.json();
}

async function gql(query, variables) {
  const body = await getJson('https://api.github.com/graphql', {
    method: 'POST',
    body: JSON.stringify({ query, variables }),
    headers: { 'Content-Type': 'application/json' },
  });
  if (body.errors) throw new Error(JSON.stringify(body.errors));
  return body.data;
}

async function viaGraphQL() {
  const { user: who } = await gql(`query($login: String!) { user(login: $login) { id } }`, { login });
  const { user } = await gql(
    `query($login: String!, $uid: ID!) {
      user(login: $login) {
        id login name createdAt
        followers { totalCount }
        pullRequests { totalCount }
        issues { totalCount }
        repositories(first: 100, ownerAffiliations: OWNER, ${includePrivate ? '' : 'privacy: PUBLIC, '}isFork: false) {
          totalCount
          nodes {
            name stargazerCount
            defaultBranchRef { target { ... on Commit { history(author: { id: $uid }) { totalCount } } } }
            languages(first: 20, orderBy: { field: SIZE, direction: DESC }) {
              edges { size node { name color } }
            }
          }
        }
        contributionsCollection {
          contributionCalendar {
            totalContributions
            weeks { contributionDays { date contributionCount } }
          }
        }
      }
    }`,
    { login, uid: who.id },
  );

  // All-time commits: contributionsCollection covers at most one year, so add up each year.
  let commits = 0;
  const first = new Date(user.createdAt).getUTCFullYear();
  const now = new Date();
  for (let y = first; y <= now.getUTCFullYear(); y++) {
    const from = new Date(Date.UTC(y, 0, 1)).toISOString();
    const to = y === now.getUTCFullYear() ? now.toISOString() : new Date(Date.UTC(y, 11, 31, 23, 59, 59)).toISOString();
    const r = await gql(
      `query($login: String!, $from: DateTime!, $to: DateTime!) {
        user(login: $login) { contributionsCollection(from: $from, to: $to) { totalCommitContributions restrictedContributionsCount } }
      }`,
      { login, from, to },
    );
    commits += r.user.contributionsCollection.totalCommitContributions;
  }
  // The yearly totals skip commits GitHub doesn't count as contributions (other branches, older
  // repos), so also count your commits on each of your repos' default branch and keep the larger.
  const repoCommits = user.repositories.nodes.reduce(
    (n, r) => n + (r.defaultBranchRef?.target?.history?.totalCount || 0), 0);
  console.log(`Commits: ${commits} from yearly contributions, ${repoCommits} on your repos' main branches.`);
  commits = Math.max(commits, repoCommits);

  const languages = {};
  let stars = 0;
  for (const repo of user.repositories.nodes) {
    stars += repo.stargazerCount;
    if (repo.name === login) continue; // the profile repo's own scripts aren't your code
    for (const e of repo.languages.edges) languages[e.node.name] = (languages[e.node.name] || 0) + e.size;
  }
  const calendar = user.contributionsCollection.contributionCalendar.weeks
    .flatMap((w) => w.contributionDays)
    .map((d) => ({ date: d.date, count: d.contributionCount }));

  return {
    login: user.login,
    name: user.name,
    followers: user.followers.totalCount,
    prs: user.pullRequests.totalCount,
    issues: user.issues.totalCount,
    repos: user.repositories.totalCount,
    stars,
    commits,
    languages,
    calendar,
  };
}

async function viaPublic() {
  const user = await getJson(`https://api.github.com/users/${login}`);
  const repos = (await getJson(`https://api.github.com/users/${login}/repos?per_page=100&type=owner`)).filter((r) => !r.fork);
  const languages = {};
  for (const repo of repos) {
    if (repo.name === login) continue; // the profile repo's own scripts aren't your code
    const langs = await getJson(`https://api.github.com/repos/${login}/${repo.name}/languages`);
    for (const [k, v] of Object.entries(langs)) languages[k] = (languages[k] || 0) + v;
  }
  const count = async (q) => (await getJson(`https://api.github.com/search/${q}`)).total_count;
  const commits = await count(`commits?q=author:${login}&per_page=1`);
  const prs = await count(`issues?q=author:${login}+type:pr&per_page=1`);
  const issues = await count(`issues?q=author:${login}+type:issue&per_page=1`);

  const html = await (await fetch(`https://github.com/users/${login}/contributions`, { headers: { 'User-Agent': 'profile-cards' } })).text();
  const tips = {};
  for (const m of html.matchAll(/<tool-tip[^>]*for="([^"]+)"[^>]*>(\d+|No) contribution/g)) tips[m[1]] = m[2] === 'No' ? 0 : +m[2];
  const calendar = [...html.matchAll(/data-date="([\d-]+)"[^>]*id="([^"]+)"/g)]
    .map((m) => ({ date: m[1], count: tips[m[2]] ?? 0 }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!calendar.length) throw new Error('Could not read the contributions page.');

  return {
    login: user.login,
    name: user.name,
    followers: user.followers,
    prs,
    issues,
    repos: repos.length,
    stars: repos.reduce((s, r) => s + r.stargazers_count, 0),
    commits,
    languages,
    calendar,
  };
}

const data = token ? await viaGraphQL() : await viaPublic();
data.source = token ? 'graphql' : 'public';
await mkdir(path.join(dir, 'data'), { recursive: true });
await writeFile(path.join(dir, 'data', 'github.json'), JSON.stringify(data, null, 2));
const total = data.calendar.reduce((s, d) => s + d.count, 0);
console.log(`Languages from ${includePrivate ? 'all your repos (private included)' : 'public repos only'}.`);
console.log(`Saved profile/data/github.json: ${data.commits} commits, ${data.repos} repos, ${total} contributions in the last year.`);
