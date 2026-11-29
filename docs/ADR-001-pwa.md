# ADR-001 — Ship a Home Screen web app, not a native iOS app

Date: 2026-11-28
Status: accepted

## Context

The MVP is a timer: a visible countdown, a daily budget, allowed hours, a parent log for
one 7-year-old on one iPad. The candidate platforms:

1. Native SwiftUI with Apple's Family Controls (FamilyControls + DeviceActivity +
   ManagedSettings) — the only way to read or block other apps.
2. Native SwiftUI without Family Controls — needs Xcode, an iOS SDK, a signing identity,
   and without a paid account expires every 7 days.
3. Home Screen web app (PWA) — Safari, no toolchain beyond Node.

Machine state at the decision point: macOS with Command Line Tools only, no Xcode, no
iOS SDK, no simulator runtimes, no codesigning identity, no paid Apple Developer account,
and 18 GB free disk against the ~25–30 GB Xcode plus one simulator runtime needs.

## Decision

Ship option 3.

## Why

- The product is a timer, a local store and a PIN gate. None of it needs native APIs.
- Family Controls was ruled out by the product owner (tracker-only), which removes the
  one capability that genuinely requires a native app.
- Free provisioning for option 2 means rebuilding from a Mac over cable every seven days,
  plus the Xcode install above. That is a weekly chore for the rest of the app's life.
- iOS 26 opens any Home Screen site as a web app by default, with no installability
  requirements; Home Screen web apps get storage isolated from Safari and exempt from
  the 7-day script-writable-storage eviction. So the two historic PWA objections —
  "must add a manifest to install" and "Safari wipes your data" — no longer apply.
- Deploy is a push. Iteration is seconds, not a 10-minute archive and upload.

## Accepted losses

- No automatic start/stop from Shortcuts. `webapp://<url>` opened an installed web app
  in the iOS 26 betas; as of April 2026 it errors with "Safari cannot open the page
  because the address is invalid", and an Open URL action otherwise lands in Safari, not
  in the installed app. Logging is the manual button.
- No scheduled local notifications: Web Push on iOS needs a HTTPS push service and VAPID
  keys, i.e. a server. Warnings are in-app (the ring turns amber under 5 minutes).
- No background execution. Accounting does not depend on it: sessions store absolute
  timestamps, so suspension and app kills are reconciled on the next open.
- Local storage only, per device. Deleting the Home Screen icon deletes the log; export
  JSON exists for that reason.

## Revisit when

- The kid needs enforcement rather than a ritual, i.e. YouTube Kids must actually be
  blocked → Family Controls, which means a paid account and a native app.
- A second device or a parent's iPhone needs the same data → CloudKit or a server.
- Someone wants it from the App Store.

The domain engine (`src/domain.ts`) is framework-free and clock-injected precisely so
that a later native port rewrites the UI and storage only.
