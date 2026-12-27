# hue-control

A small self-hosted web app for controlling Philips Hue lights on your local
network — built for a family. It adds per-user access, scheduled sunrise
wake-ups, and a playful, themeable effects PWA on top of the Hue bridge.

> This is a personal hobby project I build for my own use and publish in case
> it's useful to someone else. I work on it in my spare time, so issues and PRs
> are welcome but replies may be slow. Use at your own risk.

## Features

- **Bridge integration (CLIP API v2)** — discovery (mDNS + cloud fallback),
  link-button pairing, and automatic recovery if the bridge changes IP (matched
  on the stable bridge id).
- **Per-user access** — name + PIN sign-in. Children only see and control the
  rooms assigned to them, so one child can't change a sibling's lights or
  wake-up.
- **Scheduled wake-ups** — a slow sunrise fade-in at a chosen time/days, run by
  an in-app scheduler on the always-on host. Each schedule is owned by a user;
  only the owner or an admin can edit it. A wake-up that could not run on the
  minute (app restarting, bridge not answering) is retried for 10 minutes
  instead of being dropped.
- **Coexistence with the Hue app's routines** — reads the bridge's own routines,
  warns when one would collide with a schedule, and can pause it (never delete).
  Everything we pause is tracked and restorable, and auto-restored when the
  schedule is removed.
- **Wall switch editor** — see and change what each button on an original Hue tap
  switch does (toggle, on, off, scene), rename it, and undo. The settings are
  stored on the bridge as rules, so the switch keeps working when this app is down.
- **Lamp management** — add a lamp by its serial number, remove one, and blink a
  lamp to find out which it is. Lamps the bridge cannot reach are marked, with a
  history of lost contact: exact times for 30 days, whole days for 3 years.
- **Effects PWA** — installable, offline-capable. Big touch targets and a
  per-light effect picker (candle, fire, prism, sparkle, …) showing only what
  each lamp supports.
- **Theme framework** — themes are declarative entries in a registry; the engine
  applies them as CSS variables and the switcher + ambient glow read the
  registry automatically, so adding a theme is a drop-in.

## Quick start (local)

```bash
npm install
cp .env.example .env          # set JWT_SECRET to a random string
npm start                     # http://localhost:3080
```

A default admin (name `admin`, PIN `0000`) is created on first run — change it
in **Rum & barn** after signing in. PINs are short, so sign-in locks a name for
15 minutes after 10 wrong attempts from the same address; give admins a long PIN.

Run the tests with `npm test`.

## Deploy with Docker

```bash
echo "JWT_SECRET=$(openssl rand -hex 32)" > .env
docker compose up -d --build  # http://<host>:8099
```

The SQLite database lives in `./data` (bind-mounted), so it survives restarts.
`TZ` defaults to `Europe/Stockholm` — set it to your timezone, since wake-up
times are evaluated in local time.

## Pairing the bridge

1. Sign in as an admin and open **Brygga**.
2. Press the round link button on the Hue bridge.
3. Click **Para brygga** within 30 seconds.

The application key is stored in the database; you only pair once.

## Configuration

| Variable | Default | Purpose |
|----------|---------|---------|
| `PORT` | `3080` | HTTP port inside the app |
| `JWT_SECRET` | — | Signing secret for session cookies (required) |
| `DB_PATH` | `./data/hue-control.db` | SQLite database file |
| `TZ` | `Europe/Stockholm` | Timezone for the scheduler |

## Architecture

- **Backend** — Node.js / Express, `better-sqlite3`, PIN-based JWT auth in an
  httpOnly cookie. A 30-second tick fires schedules that have come due.
- **Frontend** — a no-build vanilla PWA (ES modules, self-hosted fonts) served
  by Express from `public/`.
- **Bridge** — talked to over the local HTTPS CLIP API v2; the bridge's
  self-signed certificate is accepted on the trusted LAN.

In Docker's default bridge network mDNS does not reach the container, so a
bridge that changes IP is only found again through Hue's cloud discovery. Give
the bridge a fixed DHCP lease to avoid depending on that.

LAN-only by design: no public exposure, no port forwarding.
