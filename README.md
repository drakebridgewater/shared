# Shared

https://shared.bridgewater.digital: share files, notes and todo lists by link.

- **Files**: drag and drop (or paste, or click). Photos, video, audio, PDFs and text/code files open in the browser.
- **Notes**: auto-save as you type, dark mode, live updates when changed elsewhere.
- **Todos**: add, check off, edit, clear done.

The look comes from the Bridgewater style, a dev dependency pinned to a release tag: `npm install` (and the Dockerfile's build stage) copies it into the git-ignored `public/brand/` and the favicons, as `bridgewater.json` says, and Renovate opens a pull request for each new release. `public/app.css` holds only what the brand does not cover, in tokens.

Signing in (through Authelia) is needed to add things. Each item starts **Only me**. The owner picks who else gets in:

| Item | Options |
|---|---|
| File | Only me · anyone with the link can view · view & download |
| Note / todo list | Only me · anyone with the link can view · can edit |

Links are unguessable (`/s/<12 random chars>`). Only the owner can rename, change sharing or delete.

## How sign-in works

Traefik has two routers for the host:

- `/auth/login` is behind Authelia, which sets `Remote-User`. The app turns that into its own signed 30-day cookie and sends you back.
- Everything else is public, so people without an account can open shared links. These routes ignore `Remote-User`, so a forged header does nothing.

## Run locally

```bash
npm run dev
```

Open http://localhost:3000 and click Sign in: `DEV_USER=dev` stands in for Authelia. No dependencies, Node 22+.

## Deploy

Same as timeoff: push to `main` → GitHub Actions builds `ghcr.io/drakebridgewater/shared` → Dockhand Git stack on `deploy/docker-compose.yml` (variables in `deploy/.env.example`). The `deploy` job then calls the `DOCKHAND_WEBHOOK_URL` repo secret (`https://docker.bridgewater.digital/api/git/stacks/<id>/webhook?secret=<secret>`, a GET) and Dockhand pulls the new image and recreates the container. The stack has "re-pull images" and "force redeploy" on, because Dockhand otherwise skips commits that leave `deploy/` unchanged.

Data is in `/mnt/user/appdata/shared`: `items.json` (all metadata, notes and todos), `files/` (uploads) and `secret` (cookie signing key). Back up the folder.

| Variable | Default | |
|---|---|---|
| `MAX_UPLOAD_MB` | 2048 | per file |
| `SESSION_DAYS` | 30 | |
| `AUTH_URL` | https://authelia.bridgewater.digital | Sign out goes to its `/logout` |
| `TRUST_USER_HEADER` | true | false if Authelia is not in front of `/auth/login` |
| `PUBLIC_MIDDLEWARE` | `crowdsec@file,default-no-auth@file` | |
| `AUTHELIA_MIDDLEWARE` | `default-secure@file` | |
