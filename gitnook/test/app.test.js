import test from 'node:test';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.js';
import { markdown } from '../html.js';

const tmp = mkdtempSync(join(tmpdir(), 'gitnook-'));
const app = createApp({ dataDir: join(tmp, 'data') });
await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok));
const host = `127.0.0.1:${app.server.address().port}`, origin = `http://${host}`;
test.after(async () => { await app.close(); rmSync(tmp, { recursive: true, force: true }); });

const env = { PATH: process.env.PATH, HOME: tmp, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', NO_PROXY: '*',
  GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' };
const git = async (cwd, ...a) => (await promisify(execFile)('git', a, { cwd, env })).stdout;

class Browser {
  async go(path, form, headers = {}) {
    const res = await fetch(origin + path, { redirect: 'manual', method: form ? 'POST' : 'GET', body: form && new URLSearchParams(form),
      headers: { ...(form && { origin }), ...(this.cookie && { cookie: this.cookie }), ...headers } });
    const set = res.headers.get('set-cookie');
    if (set) { this.cookie = set.split(';')[0]; this.set = set; }
    return { status: res.status, to: res.headers.get('location'), headers: res.headers, text: await res.text() };
  }
  async token() { return /gn_[0-9a-f]+/.exec((await this.go('/settings/token', { label: 'x' })).text)[0]; }
}
const ann = new Browser(), bob = new Browser(), anon = new Browser();
const pw = 'correct horse', work = join(tmp, 'work');
let annToken, bobToken;
const remote = (u, t, r) => `http://${u}:${t}@${host}/${r}.git`;

test('accounts need an invite, and invites work once', async () => {
  assert.equal((await anon.go('/signup', { code: 'nope', name: 'eve', password: pw })).status, 400);
  assert.equal((await ann.go('/signup', { code: app.setupCode, name: 'ann', password: pw })).status, 303);
  assert.match(ann.set, /HttpOnly; SameSite=Lax/);
  assert.equal((await anon.go('/signup', { code: app.setupCode, name: 'eve', password: pw })).status, 400);
  const code = /signup\?code=([0-9a-f]+)/.exec((await ann.go('/settings/invite', { x: 1 })).text)[1];
  assert.equal((await bob.go('/signup', { code, name: 'ANN', password: pw })).status, 400, 'names ignore case');
  assert.equal((await bob.go('/signup', { code, name: 'login', password: pw })).status, 400);
  assert.equal((await bob.go('/signup', { code, name: 'bob', password: pw })).status, 303);
  assert.equal((await bob.go('/settings/invite', { x: 1 })).status, 404, 'only the admin invites');
  annToken = await ann.token(); bobToken = await bob.token();
});

test('a form sent from another site is refused', async () => {
  for (const o of ['https://evil.example', 'null']) assert.equal((await ann.go('/new', { name: 'x' }, { origin: o })).status, 403);
});

test('push, clone and browse a private repository', async () => {
  assert.equal((await ann.go('/new', { name: '../x' })).status, 400);
  assert.equal((await ann.go('/new', { name: 'proj', description: '<b>hi' })).to, '/ann/proj');
  assert.match((await ann.go('/ann/proj')).text, /This repository is empty/);
  mkdirSync(join(work, 'src dir'), { recursive: true });
  await git(work, 'init', '-q', '-b', 'trunk');
  writeFileSync(join(work, 'README.md'), '# Hello\n\n<script>alert(1)</script> [x](javascript:alert(1))\n');
  writeFileSync(join(work, 'src dir', 'é#1.html'), '<script>alert(2)</script>\n');
  await git(work, 'add', '.'); await git(work, 'commit', '-qm', 'First <i>commit');
  await git(work, 'remote', 'add', 'origin', remote('ann', annToken, 'ann/proj'));
  await git(work, 'push', '-q', 'origin', 'trunk');
  const home = (await ann.go('/ann/proj')).text;
  assert.match(home, /<h1>Hello<\/h1>/); assert.match(home, /First &#60;i&#62;commit/);
  assert.doesNotMatch(home, /<script|href="javascript|<b>hi/);
  const file = '/ann/proj/tree/trunk/src%20dir/' + encodeURIComponent('é#1.html');
  assert.ok(home.includes('src%20dir'));
  assert.match((await ann.go(file)).text, /&#60;script&#62;alert\(2\)/);
  const r = await ann.go(file.replace('/tree/', '/raw/'));
  assert.match(r.headers.get('content-type'), /^text\/plain/); assert.match(r.headers.get('content-security-policy'), /sandbox/);
  await git(tmp, 'clone', '-q', remote('ann', annToken, 'ann/proj'), 'copy');
  assert.match(readFileSync(join(tmp, 'copy', 'README.md'), 'utf8'), /Hello/);
  const sha = (await git(work, 'rev-parse', 'HEAD')).trim();
  assert.match((await ann.go(`/ann/proj/commit/${sha}`)).text, /class="add">\+# Hello/);
  assert.match((await ann.go('/ann/proj/commits')).text, /First/);
});

test('private repositories are hidden from everyone else', async () => {
  for (const b of [bob, anon]) for (const p of ['', '/issues', '/commits', '/settings', '/raw/trunk/README.md']) assert.equal((await b.go(`/ann/proj${p}`)).status, 404);
  assert.doesNotMatch((await bob.go('/')).text + (await bob.go('/ann')).text, /proj/);
  await assert.rejects(git(tmp, 'clone', remote('bob', bobToken, 'ann/proj'), 'no'), /not found/i);
  await assert.rejects(git(tmp, 'clone', remote('ann', pw, 'ann/proj'), 'no'));
  await assert.rejects(git(tmp, 'clone', remote('bob', annToken, 'ann/proj'), 'no'), undefined, "a token only works for its own user");
  await assert.rejects(git(tmp, 'clone', `${origin}/ann/proj.git`, 'no'));
});

test('public repositories can be read but not pushed to', async () => {
  await ann.go('/ann/proj/settings/edit', { description: 'd', public: '1' });
  assert.equal((await anon.go('/ann/proj')).status, 200);
  await git(tmp, 'clone', '-q', `${origin}/ann/proj.git`, 'pub');
  await assert.rejects(git(work, 'push', remote('bob', bobToken, 'ann/proj'), 'trunk:evil'), /403|write access/);
  assert.equal((await bob.go('/ann/proj/settings/edit', { description: 'pwned' })).status, 404);
  assert.equal((await bob.go('/ann/proj/pulls/new', { head: 'a', base: 'trunk', title: 't' })).status, 403);
});

test('issues: open, comment, close, reopen', async () => {
  assert.equal((await anon.go('/ann/proj/issues/new', { title: 't' })).to, '/login');
  assert.equal((await bob.go('/ann/proj/issues/new', { title: 'Broken <img>', body: '**help**' })).to, '/ann/proj/issues/1');
  await ann.go('/ann/proj/issues/1/comment', { body: 'on it' });
  const t = (await anon.go('/ann/proj/issues/1')).text;
  assert.match(t, /<strong>help<\/strong>/); assert.match(t, /on it/); assert.doesNotMatch(t, /<img>/);
  await bob.go('/ann/proj/issues/1/close', { x: 1 });
  assert.match((await anon.go('/ann/proj/issues?state=closed')).text, /Broken/);
  await ann.go('/ann/proj/issues/1/reopen', { x: 1 });
  assert.match((await anon.go('/ann/proj/issues')).text, /Broken/);
});

const branch = async (name, from, file, text) => {
  await git(work, 'checkout', '-q', '-b', name, from);
  writeFileSync(join(work, file), text);
  await git(work, 'add', '.'); await git(work, 'commit', '-qm', `work on ${name}`); await git(work, 'push', '-q', 'origin', name);
  return (await git(work, 'rev-parse', 'HEAD')).trim();
};
test('pull requests: review, merge, conflict', async () => {
  const one = await branch('feat/one', 'trunk', 'README.md', 'one\n');
  const two = await branch('two', 'trunk', 'README.md', 'two\n');
  assert.equal((await ann.go('/ann/proj/tree/feat%2Fone')).status, 200);
  assert.equal((await ann.go('/ann/proj/pulls/new', { head: 'nope', base: 'trunk', title: 't' })).status, 400);
  assert.equal((await ann.go('/ann/proj/pulls/new', { head: 'feat/one', base: 'trunk', title: 'One' })).to, '/ann/proj/pulls/2');
  await ann.go('/ann/proj/pulls/new', { head: 'two', base: 'trunk', title: 'Two' });
  const p = (await ann.go('/ann/proj/pulls/2')).text;
  assert.match(p, /class="add">\+one/); assert.match(p, /Merge into trunk/);
  assert.equal((await bob.go('/ann/proj/pulls/2/merge', { head: one })).status, 403);
  assert.equal((await ann.go('/ann/proj/pulls/2/merge', { head: two })).status, 409, 'must match what was reviewed');
  assert.equal((await ann.go('/ann/proj/pulls/2/merge', { head: one })).status, 303);
  assert.equal((await ann.go('/ann/proj/pulls/2/merge', { head: one })).status, 409);
  const done = (await ann.go('/ann/proj/pulls/2')).text;
  assert.match(done, /merged/); assert.match(done, /class="add">\+one/);
  await git(work, 'fetch', '-q', 'origin');
  assert.equal(await git(work, 'show', 'origin/trunk:README.md'), 'one\n');
  assert.match((await ann.go('/ann/proj/pulls/3')).text, /conflicts with trunk/);
  assert.equal((await ann.go('/ann/proj/pulls/3/merge', { head: two })).status, 409);
});

test('collaborators can push until removed, and revoked tokens stop working', async () => {
  await ann.go('/ann/proj/settings/add', { name: 'bob' });
  await git(work, 'push', '-q', remote('bob', bobToken, 'ann/proj'), 'two:bobs');
  assert.equal((await bob.go('/ann/proj/settings')).status, 404, 'but not change settings');
  const id = /name="id" value="(\d+)"/.exec((await ann.go('/ann/proj/settings')).text)[1];
  await ann.go('/ann/proj/settings/remove', { id });
  await assert.rejects(git(work, 'push', remote('bob', bobToken, 'ann/proj'), 'two:again'));
  const t = /name="id" value="(\d+)"/.exec((await ann.go('/settings')).text)[1];
  await bob.go('/settings/revoke', { id: t });
  await git(work, 'fetch', '-q', 'origin'); // someone else's token can't be revoked
  await ann.go('/settings/revoke', { id: t });
  await assert.rejects(git(work, 'push', 'origin', 'two:later'));
});

test('odd addresses are handled safely', async () => {
  for (const p of ['/ann/proj/tree/--help', '/ann/proj/tree/trunk/..%2F..%2Fx', '/ann/proj/raw/trunk/%00', '/ann/proj/commit/HEAD', '/%ff', '/ann/proj/issues/99', '/ann/proj/raw', '//']) {
    const { status } = await ann.go(p); assert.ok(status === 404 || (p === '//' && status < 500), `${p} -> ${status}`);
  }
});

test('signing in, throttling, and deleting', async () => {
  const b = new Browser();
  assert.equal((await b.go('/login', { name: 'ann', password: pw })).status, 303);
  const old = b.cookie;
  await b.go('/logout', { x: 1 }); b.cookie = old;
  assert.equal((await b.go('/settings')).to, '/login', 'signing out ends the session');
  for (let i = 0; i < 10; i++) assert.equal((await anon.go('/login', { name: 'bob', password: 'wrong' })).status, 401);
  assert.equal((await anon.go('/login', { name: 'bob', password: pw })).status, 429);
  assert.equal((await ann.go('/ann/proj/settings/delete', { confirm: 'x' })).status, 400);
  assert.equal((await ann.go('/ann/proj/settings/delete', { confirm: 'proj' })).to, '/');
  assert.equal((await ann.go('/ann/proj')).status, 404);
});

test('markdown stays inert', () => {
  const out = String(markdown('[a](https://x.y/"onmouseover=alert(1))\n\n```\n<b>\n```\n- `**x**`\n\n#nospace'));
  assert.doesNotMatch(out, /"onmouseover|<b>/); assert.match(out, /<code>\*\*x\*\*<\/code>/);
});
