# Cartoon Time

A cartoon-time tracker for one 7-year-old on an iPad: a visible clock, a daily budget,
allowed hours, and a parent log. Ships as a Home Screen web app — no Xcode, no Apple
Developer account, no weekly re-sign.

    npm install
    npm run dev        # local, http://localhost:5173
    npm test           # domain engine, 14 tests, no browser needed
    npm run build      # dist/, ~18 kB js

## What it does

- Kid screen: one ring, one button. Start when the cartoon starts, stop when it ends.
- Budget: separate weekday / weekend window lists, each window with its own minutes.
- Windows: one or more per day kind; outside all of them the button stays disabled.
- Wall: at zero the kid screen locks with "Time's up for today".
- Parent gate: hold the ring for a second, then a 4-digit PIN.
- Parent screen: used / budget, 7-day strip, today's sessions, grace (+5 min, once a
  day), free pass for today, JSON export/import.

## What it cannot do

Without Apple's Family Controls entitlement no app can watch another app. The tracker
never sees YouTube Kids or Netflix. It counts what the kid (or the parent) starts and
stops in this app, and stops counting at the end of the allowed hours. Enforcement is the
agreement with the child, not the software.

The Shortcuts → web-app bridge (`webapp://`) worked in the iOS 26 betas and is broken as
of April 2026, so automatic start/stop stamping from a Shortcuts automation is not
available to a PWA. Manual button only.

## Install on the iPad

1. Open the deployed URL in Safari.
2. Share → Add to Home Screen, keep "Open as Web App" on.
3. Launch from the icon, set the PIN, then set budgets and hours.

Data lives in the web app's own container on that device. Deleting the icon deletes the
log — use Export from the parent screen if the history matters.

## Deploy

`main` builds, tests and publishes to GitHub Pages via `.github/workflows/pages.yml`.
Bump `CACHE` in `public/sw.js` when shipping, or an installed app keeps the old shell
until its second launch.

## Layout

    src/domain.ts    budget/window/grace engine — pure, clock-injected, ported first if
                     this ever becomes native Swift
    src/store.ts     localStorage persistence, PIN hashing (salted SHA-256, Keychain-less)
    src/main.ts      screens and wiring, no framework
    src/locales/     String Catalog-style key map; add ru.json + one line in i18n.ts
    scripts/         icon generator (stdlib Python, no ImageMagick)
    docs/            SPEC.md, ADR-001-pwa.md
