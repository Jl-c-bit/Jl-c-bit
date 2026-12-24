// Every Git call goes through here. Commands get an argument list (no shell),
// and names from users are resolved to commit IDs before being used.
import { spawn } from 'node:child_process';

export const gitEnv = {
  PATH: process.env.PATH, HOME: '/nonexistent', LC_ALL: 'C.UTF-8',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
};
const MAX = 2 * 1024 * 1024;

export function git(dir, args, { input = '', env = {}, max = MAX, ok = [0] } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn('git', ['-c', 'core.quotePath=false', '--git-dir', dir, ...args], { env: { ...gitEnv, ...env } });
    const out = [];
    let size = 0, truncated = false, err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), 20000);
    p.stdout.on('data', (d) => {
      if (truncated) return;
      size += d.length;
      if (size > max) { d = d.subarray(0, d.length - (size - max)); truncated = true; p.kill('SIGKILL'); }
      out.push(d);
    });
    p.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (!truncated && !ok.includes(code)) return reject(new Error(`git ${args[0]}: ${err.trim() || code}`));
      resolve({ code, truncated, buf: Buffer.concat(out), get text() { return this.buf.toString(); } });
    });
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}

export const initRepo = async (dir) => {
  await git(dir, ['init', '-q', '--bare', '--initial-branch=main']);
  await git(dir, ['config', 'receive.maxInputSize', '500m']);
  await git(dir, ['config', 'receive.fsckObjects', 'true']);
};

export async function branches(dir) {
  const { text } = await git(dir, ['for-each-ref', '--format=%(refname)', '--sort=-committerdate', 'refs/heads']);
  return text.split('\n').filter(Boolean).map((r) => r.slice('refs/heads/'.length));
}

export async function defaultBranch(dir) {
  return (await git(dir, ['symbolic-ref', 'HEAD'])).text.trim().slice('refs/heads/'.length);
}

// If the first push used another branch name than main, make that the default.
export async function fixHead(dir) {
  const all = await branches(dir);
  if (all.length && !all.includes(await defaultBranch(dir))) await git(dir, ['symbolic-ref', 'HEAD', `refs/heads/${all[0]}`]);
}

// A branch, tag or full commit ID -> commit ID, or null.
export async function resolve(dir, name) {
  const tries = /^[0-9a-f]{40}$/.test(name) ? [name] : [`refs/heads/${name}`, `refs/tags/${name}`];
  for (const t of tries) {
    const r = await git(dir, ['rev-parse', '-q', '--verify', '--end-of-options', `${t}^{commit}`], { ok: [0, 1, 128] });
    if (r.code === 0) return r.text.trim();
  }
  return null;
}
export const branchSha = async (dir, b) => (await branches(dir)).includes(b) ? resolve(dir, b) : null;

export async function tree(dir, sha, path) {
  const { text } = await git(dir, ['ls-tree', '-z', '--long', path ? `${sha}:${path}` : sha]);
  return text.split('\0').filter(Boolean).map((l) => {
    const tab = l.indexOf('\t');
    const [, type, id, size] = l.slice(0, tab).split(/ +/);
    return { type, id, size, name: l.slice(tab + 1) };
  }).sort((a, b) => (b.type === 'tree') - (a.type === 'tree') || a.name.localeCompare(b.name));
}
export async function typeOf(dir, sha, path) {
  if (!path) return 'tree';
  const r = await git(dir, ['cat-file', '-t', `${sha}:${path}`], { ok: [0, 128] });
  return r.code === 0 ? r.text.trim() : null;
}
export const blob = (dir, sha, path, max) => git(dir, ['cat-file', 'blob', `${sha}:${path}`], { max });

export async function log(dir, range, { skip = 0, limit = 30 } = {}) {
  const { text } = await git(dir, ['log', '-z', `--skip=${skip}`, `--max-count=${limit}`, '--format=%H%x1f%an%x1f%at%x1f%P%x1f%s%x1f%b', range, '--']);
  return text.split('\0').filter(Boolean).map((l) => {
    const [sha, author, at, parents, subject, body] = l.split('\x1f');
    return { sha, author, at: at * 1000, parents: parents.split(' ').filter(Boolean), subject, body };
  });
}

const DIFF = ['--no-ext-diff', '--no-textconv', '--no-color', '-M', '-p'];
export const diff = (dir, a, b) => git(dir, ['diff', ...DIFF, a, b, '--']);
export const commitDiff = (dir, sha) => git(dir, ['diff-tree', '--root', '--no-commit-id', '-r', '-m', '--first-parent', ...DIFF, sha, '--']);

export async function mergeBase(dir, a, b) {
  const r = await git(dir, ['merge-base', a, b], { ok: [0, 1] });
  return r.code === 0 ? r.text.trim() : null;
}
// The merged tree, or null when the branches conflict.
export async function mergeTree(dir, base, head) {
  const r = await git(dir, ['merge-tree', '--write-tree', '--no-messages', base, head], { ok: [0, 1] });
  return r.code === 0 ? r.text.trim() : null;
}
export async function merge(dir, { branch, base, head, message, user }) {
  const treeId = await mergeTree(dir, base, head);
  if (!treeId) return null;
  const id = { NAME: user, EMAIL: `${user}@users.noreply.local` };
  const env = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((w) => Object.entries(id).map(([k, v]) => [`GIT_${w}_${k}`, v])));
  const sha = (await git(dir, ['commit-tree', treeId, '-p', base, '-p', head, '-F', '-'], { input: message, env })).text.trim();
  // Fails instead of losing work if someone pushed in the meantime.
  await git(dir, ['update-ref', `refs/heads/${branch}`, sha, base]);
  return sha;
}
