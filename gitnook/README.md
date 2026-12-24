# Gitnook

Your own small GitHub: a private place to push code, read it in the browser, and
track issues and pull requests. It runs as one program, with no packages to
install, and keeps everything in one folder.

If GitHub is an apartment tower, this is a cottage: far fewer rooms, but you own
the building and hold the only keys.

## What it does

- Works with normal Git: `clone`, `fetch` and `push` over HTTP
- Private and public repositories, and collaborators who can push
- Browse files, branches, commits and changes, with READMEs shown on the front page
- Issues and pull requests with comments, conflict checks and one-click merging
- Accounts by invitation only, and access tokens you can revoke

It doesn't have forks, code search, notifications, SSH access or anything like
GitHub Actions. If you need those, use [Forgejo](https://forgejo.org), which is
free, full-featured and also self-hosted.

## Run it

You need [Node.js](https://nodejs.org) 22.13 or newer and Git 2.38 or newer.

```bash
cd gitnook
npm start
```

It prints a link for creating the first account, which is the admin. After that,
create a repository and follow the steps shown on its page. When Git asks for a
password, use a token from your settings page.

| Setting (environment variable) | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `HOST` | `127.0.0.1` | Only this computer can connect. `0.0.0.0` allows others |
| `DATA_DIR` | `./data` | Where code and accounts are kept |

## Put it on a server

Use a server with a permanent disk, such as a VPS. Free app hosts usually wipe
their disk on every restart, which would delete your code.

```bash
docker build -t gitnook .
docker run -d --restart unless-stopped -p 127.0.0.1:3000:3000 -v gitnook:/data --name gitnook gitnook
docker logs gitnook   # shows the link for the first account
```

- **Use HTTPS.** Without it, passwords and tokens can be read on the way. Put a
  web server such as [Caddy](https://caddyserver.com) in front; it sets up HTTPS
  itself. It must pass on the original `Host` and set `X-Forwarded-Proto`, which
  Caddy does by default.
- **Back up the data folder.** It holds all your code and accounts. Stop Gitnook
  while you copy it.
- "Public" repositories can be read by anyone who can reach the site.

## Test

`npm test` starts a real server and uses real Git against it.
