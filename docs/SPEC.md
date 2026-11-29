# TimeTracker — cartoon-time tracker for a 7-year-old on iPad

Status: MVP spec, awaiting toolchain.
Working name: TimeTracker. Display name is localizable ("Cartoon Time" / "Мультвремя").

## 1. Goal

Give a 7-year-old a visible, agreed budget of cartoon time on his iPad, and give the
parent a trustworthy record of what was actually spent. Not a system-wide blocker:
see §3.

## 2. MVP scope

In:
- One kid, one iPad, one parent (local only, no accounts).
- Manual stopwatch logging: the kid taps Start when a cartoon starts, Stop when it ends.
- Shortcuts automation logging via URL scheme (App Opened / App Closed triggers).
- Daily budget, split weekday / weekend, measured in minutes.
- One or more allowed windows per day kind, each with its own budget (e.g. weekday
  07:00–08:00 = 20 min, 17:00–19:30 = 40 min). Minutes do not carry between windows.
- Full-screen "time's up" wall with parent PIN escape.
- One bonus per window per day, granted from the parent gate (never carries between windows).
- Parent dashboard: today's remaining time, session list, 7-day bar strip.
- English UI shipped; all strings in a String Catalog for later translation.

Out (deliberately):
- Blocking other apps (needs Apple Family Controls entitlement — not available).
- Reading YouTube Kids / Netflix usage automatically (same reason).
- iCloud/CloudKit sync (needs paid developer account).
- Widgets, extensions, App Groups (needs paid developer account).
- Multiple kids, multiple devices, reward/chore point systems, push notifications
  from a server.

## 3. The honest constraint

With no Family Controls entitlement the app cannot observe other apps. Enforcement is
social, not technical:

  kid opens YouTube Kids from the home screen  ->  app knows nothing.

What the app provides is (a) a ritual, (b) a visible clock, (c) a record the parent can
trust when the ritual is followed, and (d) a Shortcuts automation that stamps start/stop
without a tap when iOS fires it. Everything else is the parent-kid agreement.

## 4. Toolchain constraints (no Apple Developer account)

- Build and deploy from this Mac with a free Apple ID: app expires after 7 days and must
  be re-signed by rebuilding. Simulator for day-to-day dev; iPad for real validation.
- Local storage only. SwiftData on device, plus a JSON export the parent can share out.
- Single app target. No entitlements, no capabilities, no background modes.
- No TestFlight, no App Store. Distribution = cable + Xcode.
- Consequence to plan for: state must survive reinstall, so the store is the source of
  truth and export/import is a first-class feature, not a nice-to-have.

## 5. Architecture

SwiftUI + SwiftData, iOS 26 deployment target. One app target, four modules by folder:

    App/            entry point, app-level state, URL scheme router
    Domain/         pure Swift, no SwiftUI/SwiftData imports, fully unit-testable
    Data/           SwiftData @Model types, repositories, JSON export
    UI/             kid view, parent gate, parent dashboard, wall, settings

Rules:
- Domain holds the time engine: budget arithmetic, window evaluation, grace credit,
  state transitions. It takes a `now: Date` parameter (or a `Clock` protocol) — never
  reads the system clock itself. This is what makes it testable with a fake clock.
- Data maps @Model objects to Domain value types. Domain never imports SwiftData.
- UI is dumb: renders a Domain `SessionState`, sends intents back.
- No singletons; dependencies injected through the environment.

Session state machine (Domain):

    outsideWindow   -> can start, but the wall shows "not now"
    available       -> remaining > 5 min
    warning         -> remaining <= 5 min
    exhausted       -> remaining == 0, no grace left
    graceUsed       -> remaining == 0, grace consumed today, running
    running         -> a session is active; remaining counts down

## 6. Data model

    Settings         weekday: [Period]        // ordered, non-overlapping after normalize
                     weekend: [Period]
                     graceMinutes: Int (5)
                     graceEnabled: Bool
                     freePassUntil: Date?      // "family movie" override for today

    Period           id: String
                     start: "07:00", end: "08:00"   // same day, end > start
                     minutes: Int                   // this window's own budget

    GraceGrant       day: String, periodId: String   // one bonus per day, per window

    Session          startedAt: Date, endedAt: Date?
                     source: manual | shortcut | wall_grace
                     countedSeconds: Int        // clipped to the allowed window

    DayRecord        day: Date (start of day, local calendar)
                     usedSeconds: Int
                     graceUsed: Bool
                     computed on the fly, cached for the 7-day strip

Parent PIN: 4–6 digits, stored as a salted hash in Keychain, never in SwiftData,
never in the export file. Five wrong attempts lock the gate for 60 seconds.

Time accounting rule: a session that straddles a window boundary is clipped —
only time inside the allowed window is charged. Weekend/weekday budget is picked from
the day the session started.

## 7. Logging via URL scheme

    timetracker://session/start
    timetracker://session/stop

Shortcuts personal automations (the parent sets these up once, on the iPad):
    Automation 1: App -> YouTube Kids -> Is Opened -> Open URL timetracker://session/start
    Automation 2: App -> YouTube Kids -> Is Closed -> Open URL timetracker://session/stop
Same pair for Netflix if used. Set "Ask Before Running" off if iOS allows it for App
triggers; if it forces a confirmation, the manual stopwatch carries the load.
Start while running = no-op. Stop while idle = no-op. Both idempotent.

## 8. UI

Kid view (default screen, no reading required):
- One big circular ring, remaining time as an arc, colour: green -> amber (<=5 min) ->
  red (0). Remaining minutes as a number, large.
- One huge Start / Stop button (>= 120 pt), haptic on tap.
- No settings, no history, no text menus on this screen.

Parent gate: long-press the clock face 2 s -> 4–6 digit PIN keypad -> parent dashboard.

Parent dashboard:
- Today: used / remaining, window state, grace button, free-pass toggle for today.
- Sessions list for today with source badge (manual / automation / grace).
- 7-day bar strip, one bar per day, budget line drawn across.
- Settings: budgets, windows, grace, PIN change, export JSON, import JSON, reset day.

Wall: full screen, friendly, "Time's up for today", a single "I'm the parent" affordance
leading to the PIN. No cartoon art (copyright); simple shapes and the ring motif.

## 9. Internationalization

- Base English in a String Catalog (.xcstrings), keys are semantic
  (`kid.remaining.minutes`, `wall.title`), never the English sentence.
- No literal user-facing strings anywhere in code; no string concatenation for
  sentences. Localized plurals and durations via `Duration.FormatStyle` /
  `DateComponentsFormatter` with the current locale.
- Russian is a translation pass, not a code change: add ru.lproj strings to the catalog.
- Layout must tolerate long words (German/Russian) — no fixed-width text, rings scale.

## 10. Testing

- Swift Testing unit tests over Domain: window clipping, weekday/weekend switch,
  grace consumption once per day, DST and midnight-boundary days, idempotent
  start/stop, budget change mid-day.
- Deterministic clock injected; no `Date()` inside Domain.
- Simulator smoke test for the four screens; iPad manual pass for URL scheme +
  Shortcuts automations.

## 11. Milestones

    M0  Toolchain: Xcode + iOS 26 simulator installed, project scaffolded (XcodeGen),
        empty app runs in the simulator. BLOCKED: needs ~25–40 GB free, currently 18 GB.
    M1  Domain engine + unit tests green (no UI yet).
    M2  Kid view + manual stopwatch + persistence; sessions survive relaunch.
    M3  Budget, windows, wall, parent gate, grace.
    M4  Parent dashboard, 7-day strip, export/import, settings.
    M5  iPad deploy via free provisioning; Shortcuts automations verified on device.

## 12. Risks

- Disk: Xcode + simulators need more free space than the machine has (18 GB free).
  Must be resolved before M0.
- 7-day expiry: rebuilding weekly is the cost of no developer account. If that becomes
  unacceptable, $99/yr buys TestFlight and CloudKit — architecture already allows it.
- Shortcuts App triggers may require a confirmation tap on each launch; verify at M5.
- Kid bypass: not solvable in-app. Mitigations are the free-pass ritual and the log.

## 13. Open questions

- iPad model / screen size (affects layout testing only).
- Whether "family movie night" should be a scheduled weekly exclusion or the manual
  free-pass toggle. MVP ships the toggle; scheduled exclusion is a v1.1 candidate.
