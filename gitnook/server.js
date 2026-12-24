import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join, resolve as absolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openDb, token, sha256, hashPassword, checkPassword } from './db.js';
import { html, raw, markdown } from './html.js';
import * as G from './git.js';

const CSS = readFileSync(new URL('./public/style.css', import.meta.url));
const DAY = 86400e3;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
const RESERVED = new Set(['login', 'logout', 'signup', 'new', 'settings', 'style.css', 'healthz', 'favicon.ico', 'robots.txt']);

class Fail extends Error { constructor(status, message) { super(message); this.status = status; } }
const notFound = () => new Fail(404, "This page doesn't exist, or you don't have access to it.");

export function createApp({ dataDir }) {
  dataDir = absolute(dataDir);
  mkdirSync(join(dataDir, 'repos'), { recursive: true, mode: 0o700 });
  const db = openDb(join(dataDir, 'gitnook.db'));
  const dirOf = (repo) => join(dataDir, 'repos', `${repo.id}.git`);
  const invite = (admin) => {
    const code = token(16);
    db.run('INSERT INTO invites VALUES (?, ?, ?)', sha256(code), admin ? 1 : 0, Date.now() + 7 * DAY);
    return code;
  };
  // With no accounts yet, only someone who can read the server's output may claim it.
  let setupCode = null;
  if (!db.get('SELECT 1 FROM users')) { db.run('DELETE FROM invites'); setupCode = invite(true); }

  // --- accounts and permissions
  const cookieToken = (req) => /(?:^|;\s*)sid=([0-9a-f]+)/.exec(req.headers.cookie ?? '')?.[1];
  const sessionUser = (req) => {
    const t = cookieToken(req);
    return t && db.get('SELECT users.* FROM sessions JOIN users ON users.id = user_id WHERE hash = ? AND expires > ?', sha256(t), Date.now());
  };
  const tokenUser = (req) => {
    const m = /^Basic (.+)$/i.exec(req.headers.authorization ?? '');
    if (!m) return null;
    const [name, ...rest] = Buffer.from(m[1], 'base64').toString().split(':');
    return db.get('SELECT users.* FROM tokens JOIN users ON users.id = user_id WHERE hash = ? AND users.name = ?', sha256(rest.join(':')), name);
  };
  const findRepo = (owner, name) => db.get(`SELECT repos.*, users.name AS owner FROM repos JOIN users ON users.id = owner_id
    WHERE users.name = ? AND repos.name = ?`, owner, name);
  const isOwner = (u, r) => !!u && u.id === r.owner_id;
  const canWrite = (u, r) => isOwner(u, r) || (!!u && !!db.get('SELECT 1 FROM members WHERE repo_id = ? AND user_id = ?', r.id, u.id));
  const canRead = (u, r) => !r.private || canWrite(u, r);

  const attempts = new Map();
  const throttle = (name) => {
    const now = Date.now(), key = name.toLowerCase();
    if (attempts.size > 10000) attempts.clear();
    const a = attempts.get(key);
    const cur = a && a.until > now ? a : { n: 0, until: now + 15 * 60e3 };
    if (++cur.n > 10) throw new Fail(429, 'Too many sign-in attempts. Try again in 15 minutes.');
    attempts.set(key, cur);
  };

  // --- page pieces
  const when = (t) => html`<time datetime="${new Date(t).toISOString()}">${new Date(t).toISOString().slice(0, 10)}</time>`;
  const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
  const base = (r) => `/${r.owner}/${r.name}`;
  const badge = (s) => html`<span class="badge ${s}">${s}</span>`;
  const area = (value = '') => html`<label>Description <small>Markdown works here</small><textarea name="body" rows="6" maxlength="50000">${value}</textarea></label>`;

  function page(c, title, body, repo, tab) {
    const u = c.user;
    const tabs = repo && [['Code', ''], ['Issues', '/issues'], ['Pull requests', '/pulls'], ['Commits', '/commits'],
      ...(isOwner(u, repo) ? [['Settings', '/settings']] : [])];
    return html`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title} · Gitnook</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body>
<header><a class="logo" href="/">Gitnook</a><nav>${u
    ? html`<a href="/new">New repository</a><a href="/settings">${u.name}</a><form method="post" action="/logout"><button class="link">Sign out</button></form>`
    : html`<a href="/login">Sign in</a>`}</nav></header>
${repo && html`<div class="repohead"><h1><a href="/${repo.owner}">${repo.owner}</a> / <a href="${base(repo)}">${repo.name}</a> ${badge(repo.private ? 'private' : 'public')}</h1>
<nav class="tabs">${tabs.map(([n, p]) => html`<a href="${base(repo)}${p}" ${n === tab && raw('aria-current="page"')}>${n}</a>`)}</nav></div>`}
<main>${body}</main></body></html>`;
  }

  function diffView({ text, truncated }) {
    if (!text) return html`<p class="empty">No changes.</p>`;
    const files = text.split(/^(?=diff --git )/m).filter(Boolean);
    return html`${files.map((f) => {
      const lines = f.replace(/\n$/, '').split('\n');
      const start = lines.findIndex((l) => l.startsWith('@@'));
      const head = start < 0 ? lines : lines.slice(0, start);
      const pick = (p) => head.find((l) => l.startsWith(p))?.slice(p.length);
      const name = pick('+++ b/') ?? pick('--- a/') ?? pick('rename to ') ?? /^diff --git a\/(.*) b\/\1$/.exec(lines[0])?.[1] ?? lines[0].slice(11);
      const body = start < 0 ? lines.slice(1) : lines.slice(start);
      return html`<details class="file" open><summary>${name}</summary><pre class="diff">${body.map((l) =>
        html`<span class="${{ '+': 'add', '-': 'del', '@': 'hunk' }[l[0]] ?? 'ctx'}">${l || ' '}</span>`)}</pre></details>`;
    })}${truncated && html`<p class="note">This diff is too large to show in full.</p>`}`;
  }
  const commitList = (r, list) => html`<ul class="list">${list.map((k) => html`<li><a href="${base(r)}/commit/${k.sha}">${k.subject || '(no message)'}</a>
<small>${k.author} · ${when(k.at)} · <code>${k.sha.slice(0, 7)}</code></small></li>`)}</ul>`;
  const repoList = (list) => list.length
    ? html`<ul class="list">${list.map((r) => html`<li><a href="${base(r)}">${r.owner}/${r.name}</a> ${badge(r.private ? 'private' : 'public')}<small>${r.description}</small></li>`)}</ul>`
    : html`<p class="empty">No repositories yet.</p>`;

  // --- site pages
  const site = {
    home(c) {
      const mine = c.user ? db.all(`SELECT repos.*, users.name AS owner FROM repos JOIN users ON users.id = owner_id
        WHERE owner_id = ?1 OR repos.id IN (SELECT repo_id FROM members WHERE user_id = ?1) ORDER BY repos.id DESC`, c.user.id) : [];
      const pub = db.all(`SELECT repos.*, users.name AS owner FROM repos JOIN users ON users.id = owner_id
        WHERE private = 0 ORDER BY repos.id DESC LIMIT 100`).filter((r) => !mine.some((m) => m.id === r.id));
      return page(c, 'Home', html`${c.user && html`<div class="row"><h2>Your repositories</h2><a class="button" href="/new">New repository</a></div>${repoList(mine)}`}
${(pub.length > 0 || !c.user) && html`<h2>Public repositories</h2>${repoList(pub)}`}`);
    },
    login: (c, error) => page(c, 'Sign in', html`<form method="post" action="/login" class="card narrow"><h2>Sign in</h2>${error && html`<p class="error">${error}</p>`}
<label>Username<input name="name" required autocomplete="username" autofocus></label>
<label>Password<input name="password" type="password" required autocomplete="current-password"></label><button>Sign in</button></form>`),
    signup: (c, error, code = c.query.get('code') ?? '', name = '') => page(c, 'Create account', html`<form method="post" action="/signup" class="card narrow"><h2>Create your account</h2>${error && html`<p class="error">${error}</p>`}
<label>Invite code<input name="code" required value="${code}"></label>
<label>Username<input name="name" required maxlength="64" autocomplete="username" value="${name}"></label>
<label>Password <small>At least 10 characters</small><input name="password" type="password" required minlength="10" autocomplete="new-password"></label><button>Create account</button></form>`),
    newRepo: (c, error, f = {}) => page(c, 'New repository', html`<form method="post" action="/new" class="card narrow"><h2>New repository</h2>${error && html`<p class="error">${error}</p>`}
<label>Name<input name="name" required maxlength="64" value="${f.name}"></label><label>Description<input name="description" maxlength="300" value="${f.description}"></label>
<label class="check"><input type="checkbox" name="public" value="1" ${f.public && raw('checked')}> Public: anyone who can reach this site can read it</label><button>Create repository</button></form>`),
    settings: (c, made = {}) => page(c, 'Settings', html`<h2>Access tokens</h2><p>Git asks for a username and password when you clone a private repository or push. Use a token as the password.</p>
${made.token && html`<p class="made">Copy your new token now. It won't be shown again.<br><code>${made.token}</code></p>`}
<ul class="list">${db.all('SELECT * FROM tokens WHERE user_id = ? ORDER BY id', c.user.id).map((t) => html`<li>${t.label} <small>${when(t.created)}</small>
<form method="post" action="/settings/revoke"><input type="hidden" name="id" value="${t.id}"><button class="danger">Revoke</button></form></li>`)}</ul>
<form method="post" action="/settings/token" class="inline"><label>Name<input name="label" required maxlength="60" placeholder="My laptop"></label><button>Create token</button></form>
${c.user.admin === 1 && html`<h2>Invite someone</h2><p>Accounts are by invitation. Each link works once, for 7 days.</p>
${made.invite && html`<p class="made">Send them this link:<br><code>${c.origin}/signup?code=${made.invite}</code></p>`}
<form method="post" action="/settings/invite"><button>Create invite link</button></form>`}`),
  };
  const signIn = (c, user) => {
    const t = token();
    db.run('DELETE FROM sessions WHERE expires < ?', Date.now());
    db.run('INSERT INTO sessions VALUES (?, ?, ?)', sha256(t), user.id, Date.now() + 30 * DAY);
    c.res.setHeader('Set-Cookie', `sid=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${c.secure ? '; Secure' : ''}`);
    return c.redirect('/');
  };

  async function siteRoute(c, path) {
    const post = c.req.method === 'POST';
    const f = c.form;
    if (path === '') return site.home(c);
    if (path === 'login') {
      if (!post) return site.login(c);
      throttle(f.name);
      const u = db.get('SELECT * FROM users WHERE name = ?', f.name);
      if (!(await checkPassword(f.password, u?.password))) { c.status = 401; return site.login(c, 'Wrong username or password.'); }
      attempts.delete(f.name.toLowerCase());
      return signIn(c, u);
    }
    if (path === 'signup') {
      if (!post) return site.signup(c);
      const bad = (m) => { c.status = 400; return site.signup(c, m, f.code, f.name); };
      if (!NAME.test(f.name) || RESERVED.has(f.name.toLowerCase())) return bad('Usernames can use letters, digits, dots, dashes and underscores.');
      if (f.password.length < 10) return bad('Use a password of at least 10 characters.');
      const password = await hashPassword(f.password);
      if (db.get('SELECT 1 FROM users WHERE name = ?', f.name)) return bad('That username is taken.');
      const inv = db.get('DELETE FROM invites WHERE hash = ? AND expires > ? RETURNING admin', sha256(f.code), Date.now());
      if (!inv) return bad('That invite code is wrong, used or expired.');
      db.run('INSERT INTO users (name, password, admin, created) VALUES (?, ?, ?, ?)', f.name, password, inv.admin, Date.now());
      return signIn(c, db.get('SELECT * FROM users WHERE name = ?', f.name));
    }
    if (!c.user) return c.redirect('/login');
    if (path === 'logout' && post) {
      db.run('DELETE FROM sessions WHERE hash = ?', sha256(cookieToken(c.req)));
      c.res.setHeader('Set-Cookie', 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
      return c.redirect('/');
    }
    if (path === 'new') {
      if (!post) return site.newRepo(c);
      const bad = (m) => { c.status = 400; return site.newRepo(c, m, f); };
      if (!NAME.test(f.name) || /\.git$/i.test(f.name)) return bad('Names can use letters, digits, dots, dashes and underscores, and can\'t end in ".git".');
      if (findRepo(c.user.name, f.name)) return bad('You already have a repository with that name.');
      const { lastInsertRowid: id } = db.run('INSERT INTO repos (owner_id, name, description, private, created) VALUES (?, ?, ?, ?, ?)',
        c.user.id, f.name, f.description.slice(0, 300), f.public ? 0 : 1, Date.now());
      try {
        await mkdir(dirOf({ id }), { mode: 0o700 });
        await G.initRepo(dirOf({ id }));
      } catch (e) { db.run('DELETE FROM repos WHERE id = ?', id); throw e; }
      return c.redirect(`/${c.user.name}/${f.name}`);
    }
    if (path === 'settings') return site.settings(c);
    if (path === 'settings/token' && post) {
      const t = `gn_${token()}`;
      db.run('INSERT INTO tokens (hash, user_id, label, created) VALUES (?, ?, ?, ?)', sha256(t), c.user.id, f.label.slice(0, 60) || 'token', Date.now());
      return site.settings(c, { token: t });
    }
    if (path === 'settings/revoke' && post) {
      db.run('DELETE FROM tokens WHERE id = ? AND user_id = ?', Number(f.id) || 0, c.user.id);
      return c.redirect('/settings');
    }
    if (path === 'settings/invite' && post && c.user.admin) return site.settings(c, { invite: invite(false) });
    throw notFound();
  }

  // --- repository pages
  async function codePage(c, r, ref, path) {
    const dir = dirOf(r), all = await G.branches(dir);
    if (!all.length) {
      const url = `${c.origin}${base(r)}.git`;
      return page(c, r.name, html`<div class="card"><h2>This repository is empty</h2>${canWrite(c.user, r)
        ? html`<p>Push something to it. When Git asks for a password, paste a token from <a href="/settings">your settings</a>.</p>
<pre>git init -b main\ngit add .\ngit commit -m "First commit"\ngit remote add origin ${url}\ngit push -u origin main</pre>` : html`<p>Nothing has been pushed yet.</p>`}</div>`, r, 'Code');
    }
    ref ??= await G.defaultBranch(dir);
    const sha = await G.resolve(dir, ref);
    const type = sha && await G.typeOf(dir, sha, path);
    if (!type) throw notFound();
    const at = (kind, p) => `${base(r)}/${kind}/${encodeURIComponent(ref)}${p ? `/${enc(p)}` : ''}`;
    const parts = path.split('/').filter(Boolean);
    const crumbs = html`<div class="row"><p class="crumbs"><a href="${at('tree', '')}">${r.name}</a>${parts.map((p, i) => html` / <a href="${at('tree', parts.slice(0, i + 1).join('/'))}">${p}</a>`)}</p>
<details class="menu"><summary>${/^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, 7) : ref}</summary><div>${all.map((b) => html`<a href="${base(r)}/tree/${encodeURIComponent(b)}">${b}</a>`)}</div></details></div>`;
    if (type === 'blob') {
      const b = await G.blob(dir, sha, path, 1024 * 1024);
      const rawLink = html`<a class="button" href="${at('raw', path)}">Raw</a>`;
      const binary = b.buf.subarray(0, 8000).includes(0);
      const view = b.truncated || binary ? html`<p class="empty">${binary ? 'This is a binary file.' : 'This file is too large to show.'}</p>`
        : html`<table class="code">${b.text.replace(/\n$/, '').split('\n').map((l, i) => html`<tr id="L${i + 1}"><td><a href="#L${i + 1}">${i + 1}</a></td><td>${l}</td></tr>`)}</table>`;
      return page(c, path, html`${crumbs}<div class="box"><div class="row boxhead"><strong>${parts.at(-1)}</strong>${rawLink}</div>${view}</div>`, r, 'Code');
    }
    if (type !== 'tree') throw notFound();
    const list = await G.tree(dir, sha, path);
    const [last] = await G.log(dir, sha, { limit: 1 });
    const readme = list.find((f) => f.type === 'blob' && /^readme(\.md|\.txt)?$/i.test(f.name));
    const text = readme && await G.blob(dir, sha, [...parts, readme.name].join('/'), 512 * 1024);
    return page(c, r.name, html`${r.description && !path && html`<p>${r.description}</p>`}${crumbs}
<div class="box"><div class="boxhead"><a href="${base(r)}/commit/${last.sha}">${last.subject}</a> <small>${last.author} · ${when(last.at)}</small></div>
<ul class="files">${list.map((f) => html`<li class="${f.type}">${f.type === 'commit' ? f.name : html`<a href="${at('tree', [...parts, f.name].join('/'))}">${f.name}</a>`}<small>${f.type === 'blob' && `${f.size} bytes`}</small></li>`)}</ul></div>
${!path && html`<p class="clone">Clone: <code>git clone ${c.origin}${base(r)}.git</code></p>`}
${text && html`<article class="box md">${/\.md$/i.test(readme.name) ? markdown(text.text) : html`<pre>${text.text}</pre>`}</article>`}`, r, 'Code');
  }

  async function pullInfo(r, it) {
    const dir = dirOf(r);
    if (it.state === 'merged') return { base: it.base_sha, head: it.head_sha, from: await G.mergeBase(dir, it.base_sha, it.head_sha) };
    const [b, h] = [await G.branchSha(dir, it.base), await G.branchSha(dir, it.head)];
    if (!b || !h) return { gone: true };
    const from = await G.mergeBase(dir, b, h);
    return { base: b, head: h, from, same: from === h, clean: !!from && from !== h && !!(await G.mergeTree(dir, b, h)) };
  }

  async function itemPage(c, r, it) {
    const pull = !!it.head, writer = canWrite(c.user, r);
    const comments = db.all('SELECT comments.*, users.name AS author FROM comments JOIN users ON users.id = user_id WHERE item_id = ? ORDER BY comments.id', it.id);
    const post = (author, t, body) => html`<div class="box"><div class="boxhead"><strong>${author}</strong> <small>${when(t)}</small></div><div class="md">${body.trim() ? markdown(body) : html`<p class="empty">No description.</p>`}</div></div>`;
    const url = `${base(r)}/${pull ? 'pulls' : 'issues'}/${it.number}`;
    let changes;
    if (pull) {
      const p = await pullInfo(r, it);
      const status = it.state !== 'open' ? null : p.gone ? 'One of the branches no longer exists.' : !p.from ? 'These branches share no history, so they can\'t be merged.'
        : p.same ? 'There is nothing to merge.' : !p.clean ? `This conflicts with ${it.base}. Merge ${it.base} into ${it.head} on your computer, fix the conflicts and push.` : null;
      changes = html`${status && html`<p class="note">${status}</p>`}
${it.state === 'open' && p.clean && (writer ? html`<form method="post" action="${url}/merge"><input type="hidden" name="head" value="${p.head}"><button class="merge">Merge into ${it.base}</button></form>` : html`<p class="note">Ready to merge.</p>`)}
${p.from && html`<h2>Commits</h2>${commitList(r, await G.log(dirOf(r), `${p.from}..${p.head}`, { limit: 100 }))}<h2>Changes</h2>${diffView(await G.diff(dirOf(r), p.from, p.head))}`}`;
    }
    return page(c, it.title, html`<h2 class="title">${it.title} <span class="num">#${it.number}</span></h2><p>${badge(it.state)} ${pull && html`<code>${it.head}</code> into <code>${it.base}</code>`}</p>
${post(it.author, it.created, it.body)}${comments.map((k) => post(k.author, k.created, k.body))}
${c.user && html`<form method="post" action="${url}/comment" class="card"><label>Comment<textarea name="body" rows="4" required maxlength="50000"></textarea></label><button>Comment</button></form>`}
${it.state !== 'merged' && c.user && (writer || c.user.id === it.user_id) && html`<form method="post" action="${url}/${it.state === 'open' ? 'close' : 'reopen'}"><button class="plain">${it.state === 'open' ? 'Close' : 'Reopen'}</button></form>`}
${changes}`, r, pull ? 'Pull requests' : 'Issues');
  }

  async function items(c, r, kind, rest) {
    const pull = kind === 'pulls', tab = pull ? 'Pull requests' : 'Issues', post = c.req.method === 'POST';
    const only = pull ? 'head IS NOT NULL' : 'head IS NULL';
    const [first, action] = rest;
    if (rest.length > 2) throw notFound();
    if (!first) {
      const open = c.query.get('state') !== 'closed';
      const list = db.all(`SELECT items.*, users.name AS author FROM items JOIN users ON users.id = user_id
        WHERE repo_id = ? AND ${only} AND (state = 'open') = ? ORDER BY number DESC LIMIT 200`, r.id, open ? 1 : 0);
      return page(c, tab, html`<div class="row"><p class="filter"><a href="?" ${open && raw('aria-current="page"')}>Open</a> <a href="?state=closed" ${!open && raw('aria-current="page"')}>Closed</a></p>
${(pull ? canWrite(c.user, r) : c.user) && html`<a class="button" href="${base(r)}/${kind}/new">New ${pull ? 'pull request' : 'issue'}</a>`}</div>
${list.length ? html`<ul class="list">${list.map((i) => html`<li><a href="${base(r)}/${kind}/${i.number}">${i.title}</a> ${!open && badge(i.state)}<small>#${i.number} by ${i.author} · ${when(i.created)}</small></li>`)}</ul>` : html`<p class="empty">Nothing here yet.</p>`}`, r, tab);
    }
    if (first === 'new' && !action) {
      if (!c.user) return c.redirect('/login');
      if (pull && !canWrite(c.user, r)) throw new Fail(403, 'Only people with write access can open pull requests.');
      const all = pull ? await G.branches(dirOf(r)) : [];
      const f = c.form, def = pull ? await G.defaultBranch(dirOf(r)) : '';
      const form = (error) => page(c, `New ${pull ? 'pull request' : 'issue'}`, html`<form method="post" class="card"><h2>New ${pull ? 'pull request' : 'issue'}</h2>${error && html`<p class="error">${error}</p>`}
${pull && html`<div class="inline"><label>Merge<select name="head">${all.filter((b) => b !== def || f.head === b).map((b) => html`<option ${b === f.head && raw('selected')}>${b}</option>`)}</select></label>
<label>into<select name="base">${all.map((b) => html`<option ${b === (f.base || def) && raw('selected')}>${b}</option>`)}</select></label></div>`}
<label>Title<input name="title" required maxlength="200" value="${f.title}"></label>${area(f.body)}<button>Create</button></form>`, r, tab);
      if (!post) return pull && all.length < 2 ? page(c, 'New pull request', html`<p class="empty">Push a second branch first. A pull request merges one branch into another.</p>`, r, tab) : form();
      const bad = (m) => { c.status = 400; return form(m); };
      if (!f.title.trim()) return bad('Add a title.');
      if (pull && (!all.includes(f.head) || !all.includes(f.base) || f.head === f.base)) return bad('Pick two different branches.');
      const { number } = db.get(`INSERT INTO items (repo_id, number, user_id, title, body, base, head, created)
        VALUES (?1, (SELECT COALESCE(MAX(number), 0) + 1 FROM items WHERE repo_id = ?1), ?2, ?3, ?4, ?5, ?6, ?7) RETURNING number`,
      r.id, c.user.id, f.title.trim().slice(0, 200), f.body.slice(0, 50000), pull ? f.base : null, pull ? f.head : null, Date.now());
      return c.redirect(`${base(r)}/${kind}/${number}`);
    }
    const it = /^\d{1,9}$/.test(first) && db.get(`SELECT items.*, users.name AS author FROM items JOIN users ON users.id = user_id WHERE repo_id = ? AND number = ? AND ${only}`, r.id, Number(first));
    if (!it) throw notFound();
    if (!action) return itemPage(c, r, it);
    if (!post) throw notFound();
    if (!c.user) return c.redirect('/login');
    const writer = canWrite(c.user, r);
    if (action === 'comment') {
      if (c.form.body.trim()) db.run('INSERT INTO comments (item_id, user_id, body, created) VALUES (?, ?, ?, ?)', it.id, c.user.id, c.form.body.slice(0, 50000), Date.now());
    } else if (action === 'close' || action === 'reopen') {
      if (!writer && c.user.id !== it.user_id) throw new Fail(403, "You can't change this.");
      const [from, to] = action === 'close' ? ['open', 'closed'] : ['closed', 'open'];
      db.run('UPDATE items SET state = ? WHERE id = ? AND state = ?', to, it.id, from);
    } else if (action === 'merge' && pull) {
      if (!writer) throw new Fail(403, 'Only people with write access can merge.');
      const p = await pullInfo(r, it);
      if (it.state !== 'open' || !p.clean) throw new Fail(409, "This pull request can't be merged right now.");
      // Merge exactly what was on screen, not something pushed a moment ago.
      if (c.form.head !== p.head) throw new Fail(409, 'New commits were pushed since you opened this page. Go back, reload and review them.');
      try {
        await G.merge(dirOf(r), { branch: it.base, base: p.base, head: p.head, user: c.user.name, message: `Merge pull request #${it.number}: ${it.title}\n` });
      } catch { throw new Fail(409, `${it.base} changed while merging. Go back and try again.`); }
      db.run("UPDATE items SET state = 'merged', base_sha = ?, head_sha = ? WHERE id = ?", p.base, p.head, it.id);
    } else throw notFound();
    return c.redirect(`${base(r)}/${kind}/${it.number}`);
  }

  async function repoSettings(c, r, action) {
    if (!isOwner(c.user, r)) throw notFound();
    const f = c.form;
    let error;
    if (c.req.method === 'POST') {
      if (action === 'edit') db.run('UPDATE repos SET description = ?, private = ? WHERE id = ?', f.description.slice(0, 300), f.public ? 0 : 1, r.id);
      else if (action === 'add') {
        const u = db.get('SELECT id FROM users WHERE name = ?', f.name);
        if (!u) error = 'There is no user with that name.';
        else if (u.id !== r.owner_id) db.run('INSERT OR IGNORE INTO members VALUES (?, ?)', r.id, u.id);
      } else if (action === 'remove') db.run('DELETE FROM members WHERE repo_id = ? AND user_id = ?', r.id, Number(f.id) || 0);
      else if (action === 'delete') {
        if (f.confirm !== r.name) error = 'Type the repository name exactly to delete it.';
        else {
          db.run('DELETE FROM repos WHERE id = ?', r.id);
          await rm(dirOf(r), { recursive: true, force: true });
          return c.redirect('/');
        }
      } else throw notFound();
      if (!error) return c.redirect(`${base(r)}/settings`);
      c.status = 400;
    } else if (action) throw notFound();
    const people = db.all('SELECT users.id, name FROM members JOIN users ON users.id = user_id WHERE repo_id = ?', r.id);
    const s = `${base(r)}/settings`;
    return page(c, 'Settings', html`${error && html`<p class="error">${error}</p>`}<form method="post" action="${s}/edit" class="card"><h2>General</h2>
<label>Description<input name="description" maxlength="300" value="${r.description}"></label><label class="check"><input type="checkbox" name="public" value="1" ${!r.private && raw('checked')}> Public: anyone who can reach this site can read it</label><button>Save</button></form>
<div class="card"><h2>People with write access</h2><ul class="list"><li>${r.owner} <small>owner</small></li>${people.map((u) => html`<li>${u.name}<form method="post" action="${s}/remove"><input type="hidden" name="id" value="${u.id}"><button class="danger">Remove</button></form></li>`)}</ul>
<form method="post" action="${s}/add" class="inline"><label>Username<input name="name" required></label><button>Add</button></form></div>
<form method="post" action="${s}/delete" class="card"><h2>Delete this repository</h2><p>This permanently deletes the code, issues and pull requests.</p><label>Type <strong>${r.name}</strong> to confirm<input name="confirm" required autocomplete="off"></label><button class="danger">Delete repository</button></form>`, r, 'Settings');
  }

  async function repoRoute(c, segs) {
    const [owner, name, kind, ...rest] = segs;
    const r = findRepo(owner, name);
    if (!r || !canRead(c.user, r)) throw notFound();
    const dir = dirOf(r), post = c.req.method === 'POST';
    if (kind === 'issues' || kind === 'pulls') return items(c, r, kind, rest);
    if (kind === 'settings' && rest.length < 2) return repoSettings(c, r, rest[0]);
    if (post) throw notFound();
    if (!kind) return codePage(c, r, null, '');
    if (kind === 'tree') return codePage(c, r, rest[0], rest.slice(1).join('/'));
    if (kind === 'raw') {
      const path = rest.slice(1).join('/');
      const sha = await G.resolve(dir, rest[0] ?? '');
      if (!sha || await G.typeOf(dir, sha, path) !== 'blob') throw notFound();
      const b = await G.blob(dir, sha, path, 100 * 1024 * 1024);
      if (b.truncated) throw new Fail(413, 'This file is too large to download here. Clone the repository instead.');
      // Never let the browser run a repository's files as pages of this site.
      c.res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      const binary = b.buf.subarray(0, 8000).includes(0);
      if (binary) c.res.setHeader('Content-Disposition', 'attachment');
      c.res.setHeader('Content-Type', binary ? 'application/octet-stream' : 'text/plain; charset=utf-8');
      c.res.end(b.buf);
      return null;
    }
    if (kind === 'commits' && rest.length < 2) {
      const ref = rest[0] ?? await G.defaultBranch(dir), sha = await G.resolve(dir, ref);
      if (!sha) { if (rest[0]) throw notFound(); return page(c, 'Commits', html`<p class="empty">No commits yet.</p>`, r, 'Commits'); }
      const n = Math.min(Math.max(parseInt(c.query.get('page'), 10) || 1, 1), 100000);
      const list = await G.log(dir, sha, { skip: (n - 1) * 30, limit: 31 });
      return page(c, 'Commits', html`<p>History of <code>${ref}</code></p>${commitList(r, list.slice(0, 30))}<p class="row">${n > 1 && html`<a href="?page=${n - 1}">Newer</a>`}${list.length > 30 && html`<a href="?page=${n + 1}">Older</a>`}</p>`, r, 'Commits');
    }
    if (kind === 'commit' && rest.length === 1 && /^[0-9a-f]{40}$/.test(rest[0])) {
      const sha = await G.resolve(dir, rest[0]);
      if (!sha) throw notFound();
      const [k] = await G.log(dir, sha, { limit: 1 });
      return page(c, k.subject, html`<h2>${k.subject}</h2>${k.body.trim() && html`<pre>${k.body.trim()}</pre>`}<p><small>${k.author} · ${when(k.at)} · <code>${k.sha}</code></small> <a href="${base(r)}/tree/${k.sha}">Browse files</a></p>${diffView(await G.commitDiff(dir, sha))}`, r, 'Commits');
    }
    throw notFound();
  }

  // --- git clone / fetch / push, through Git's own HTTP server program
  function gitRoute(req, res, url, m) {
    const [, owner, name, op] = m;
    const service = op === 'info/refs' ? url.searchParams.get('service') : op;
    if (!['git-upload-pack', 'git-receive-pack'].includes(service) || req.method !== (op === 'info/refs' ? 'GET' : 'POST')) return res.writeHead(403).end('Use a current Git client.\n');
    const user = tokenUser(req), r = findRepo(owner, name), push = service === 'git-receive-pack';
    if (!r || !(push ? canWrite(user, r) : canRead(user, r))) {
      if (!user) return res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Gitnook"' }).end('Sign in with your username and an access token.\n');
      return r && canRead(user, r) ? res.writeHead(403).end("You don't have write access.\n") : res.writeHead(404).end('Repository not found.\n');
    }
    const env = { ...G.gitEnv, GIT_PROJECT_ROOT: join(dataDir, 'repos'), GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: `/${r.id}.git/${op}`,
      REQUEST_METHOD: req.method, QUERY_STRING: op === 'info/refs' ? `service=${service}` : '', CONTENT_TYPE: req.headers['content-type'] ?? '' };
    if (user) env.REMOTE_USER = user.name;
    if (/^\d+$/.test(req.headers['content-length'] ?? '')) env.CONTENT_LENGTH = req.headers['content-length'];
    if (req.headers['content-encoding']) env.HTTP_CONTENT_ENCODING = req.headers['content-encoding'];
    if (/^[\w=:.-]{1,100}$/.test(req.headers['git-protocol'] ?? '')) env.GIT_PROTOCOL = req.headers['git-protocol'];
    const p = spawn('git', ['http-backend'], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    p.on('error', () => { if (!res.headersSent) res.writeHead(500); res.end(); });
    p.stdin.on('error', () => {});
    req.pipe(p.stdin);
    res.on('close', () => { if (!res.writableFinished) p.kill(); });
    let head = Buffer.alloc(0);
    const onData = (d) => {
      head = Buffer.concat([head, d]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) return;
      p.stdout.off('data', onData);
      let status = 200;
      for (const line of head.subarray(0, end).toString().split('\r\n')) {
        const i = line.indexOf(':'), k = line.slice(0, i), v = line.slice(i + 1).trim();
        if (/^status$/i.test(k)) status = parseInt(v, 10); else res.setHeader(k, v);
      }
      res.writeHead(status);
      res.write(head.subarray(end + 4));
      p.stdout.pipe(res, { end: false });
    };
    p.stdout.on('data', onData);
    p.on('close', async () => {
      if (push && op !== 'info/refs') await G.fixHead(dirOf(r)).catch((e) => console.error(e));
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  }

  async function readForm(req) {
    const chunks = [];
    let size = 0;
    for await (const d of req) { if ((size += d.length) > 1024 * 1024) throw new Fail(413, 'That is too much text.'); chunks.push(d); }
    return Buffer.concat(chunks).toString();
  }
  // Missing fields read as '', so handlers never meet undefined.
  const fields = (s) => new Proxy(Object.assign(Object.create(null), Object.fromEntries(new URLSearchParams(s))), { get: (o, k) => o[k] ?? '' });

  async function handle(req, res) {
    if (!req.url.startsWith('/') || !URL.canParse(`http://x${req.url}`)) return res.writeHead(400).end('Bad address.\n');
    const url = new URL(`http://x${req.url}`);
    if (url.pathname === '/healthz') return res.end('ok');
    const g = /^\/([^/]+)\/([^/]+?)\.git\/(info\/refs|git-upload-pack|git-receive-pack)$/.exec(url.pathname);
    if (g) return gitRoute(req, res, url, g);
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    if (url.pathname === '/style.css') return res.writeHead(200, { 'Content-Type': 'text/css', 'Cache-Control': 'max-age=300' }).end(CSS);
    res.setHeader('Cache-Control', 'no-store');
    const secure = req.headers['x-forwarded-proto'] === 'https';
    const c = { req, res, query: url.searchParams, status: 200, secure, origin: `${secure ? 'https' : 'http'}://${req.headers.host}`, form: fields(''),
      redirect(to) { res.writeHead(303, { Location: to }).end(); return null; } };
    let body;
    try {
      if (!['GET', 'HEAD', 'POST'].includes(req.method)) throw new Fail(405, 'Method not allowed.');
      c.user = sessionUser(req);
      if (req.method === 'POST') {
        // Browsers always say where a form was sent from; refuse other sites' forms.
        let from = null;
        try { from = new URL(req.headers.origin).host; } catch { /* missing or "null" */ }
        if (from !== req.headers.host) throw new Fail(403, 'That form was sent from another site.');
        c.form = fields(await readForm(req));
      }
      let segs;
      try { segs = url.pathname.split('/').filter(Boolean).map(decodeURIComponent); } catch { throw notFound(); }
      if (segs.some((s) => s.includes('\0'))) throw notFound();
      if (!segs.length || RESERVED.has(segs[0])) body = await siteRoute(c, segs.join('/'));
      else if (segs.length === 1) {
        const u = db.get('SELECT * FROM users WHERE name = ?', segs[0]);
        if (!u) throw notFound();
        const list = db.all('SELECT repos.*, ? AS owner FROM repos WHERE owner_id = ? ORDER BY id DESC', u.name, u.id).filter((r) => canRead(c.user, r));
        body = page(c, u.name, html`<h2>${u.name}</h2>${repoList(list)}`);
      } else body = await repoRoute(c, segs);
    } catch (e) {
      if (!(e instanceof Fail)) console.error(e);
      if (res.headersSent) return res.end();
      c.status = e.status ?? 500;
      body = page(c, 'Error', html`<div class="card narrow"><h2>${c.status === 404 ? 'Not found' : 'That didn\'t work'}</h2><p>${e.status ? e.message : 'Something went wrong on the server.'}</p></div>`);
    }
    if (body) res.writeHead(c.status, { 'Content-Type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? undefined : String(body));
  }

  const server = http.createServer((req, res) => handle(req, res).catch((e) => { console.error(e); if (!res.headersSent) res.writeHead(500); res.end(); }));
  server.requestTimeout = 30 * 60e3; // big pushes take a while
  return { server, setupCode, close: () => new Promise((ok) => { server.close(() => { db.close(); ok(); }); server.closeAllConnections(); }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { PORT = 3000, HOST = '127.0.0.1', DATA_DIR = './data' } = process.env;
  const app = createApp({ dataDir: DATA_DIR });
  app.server.listen(PORT, HOST, () => {
    console.log(`Gitnook is running at http://${HOST}:${PORT}`);
    if (app.setupCode) console.log(`Create the first (admin) account: http://${HOST}:${PORT}/signup?code=${app.setupCode}`);
  });
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => app.close().then(() => process.exit(0)));
}
