# VitalConnect — notes for Claude

## Preferences

**Time zone: Pacific (America/Los_Angeles).** Report times in PT, not UTC —
GitHub and CI timestamps come back in UTC, so convert before quoting them.
This holds until the owner says otherwise; edit this line to change it.

## What this is

A personal wellbeing check-in, plus community tools for groups that run it as
their own space: a peer support wall, a marketplace for shared resources, and a
help board. Published by MyVital Harmony at
https://vitalconnect.myvitalharmony.com.

The public pitch leads with the personal check-in, because that is the part
that works for one person on one device. It originated as a Purdue Global IT499
capstone; that history is accurate but is not the product, and it does not
belong in user-facing copy.

**Brand.** The palette follows MyVital Harmony: brand teal `#00715a` (their own
`theme-color`), gold `#c9a227` as the accent. Keep `theme-color` on every page in
step with `--brand`, and re-check contrast after any palette change — the whole
light/dark token set is verified to WCAG AA.

**The architecture is a constraint, not an accident.** Plain HTML, CSS, and
JavaScript — no build step, no dependencies, no server, no framework. It has
to run from static hosting and from `file://`. Do not introduce npm packages,
a bundler, or a backend without being asked; suggest them instead.

## Layout

```
core.js          Pure logic: hashing, validation, formatting, statistics.
                 No browser APIs, so it unit tests directly under Node.
app.js           Storage, sessions, page chrome, theming, router, charts.
home.js          The homepage check-in: works with no account, writes to
                 STORE.guest, and is claimed into a real account on register.
auth.js          Login, registration, profile, dashboard.
mood.js          Mood check-in and mood history.
community.js     Prayer wall, marketplace, help board, my posts.
style.css        The whole design system.
sw.js            Service worker: precaches the shell so the app opens offline.
                 Network-first, so an online visitor never gets a stale deploy.
manifest.webmanifest
                 Makes the app installable to a phone home screen.
tests/           Unit tests (Node) and end-to-end tests (Playwright).
```

Every page loads `core.js`, then `app.js`, then one feature file. `app.js`
boots on `DOMContentLoaded` and routes to the page's `init*` function — it
must not boot earlier, or the feature file has not parsed yet.

Anything a feature file calls has to be re-exported on `VitalConnect` in
`app.js`. A missing re-export fails at runtime, not at load.

## Testing

```bash
node tests/core.test.mjs        # 45 unit tests, no dependencies
node tests/site.test.mjs        # 207 static checks, no dependencies

npx http-server -p 8127 -s .    # one terminal
node tests/e2e.mjs              # 137 browser checks (Playwright)
```

Playwright is installed globally, not in the project. Resolve it through
`npm root -g` — a bare `import 'playwright'` fails under ESM.

Run all three before pushing. The browser suite fails the run on any console
error.

It also guards installability: the manifest's `theme_color` tracks `--brand`,
every declared icon really is the size it claims (read out of the PNG header),
and **`sw.js` must precache every HTML page and every feature script**. Add a
page and that fails until `sw.js`, `sitemap.xml` and `robots.txt` all agree.

`tests/site.test.mjs` is the guard on everything the markup and the design
system promise: WCAG AA contrast for all 12 token pairings in both themes,
balanced CSS with no undefined `var()`, exactly one title/description/canonical
per page, `theme-color` tracking `--brand`, and — read straight out of
`PROTECTED_PAGES` in `app.js` — every session-guarded page `noindex`,
disallowed in `robots.txt`, and absent from `sitemap.xml`. Add a page and it
fails until `sitemap.xml` and `robots.txt` agree with it.

`.github/workflows/ci.yml` runs all three suites on every pull request, on
every push to `main`, and on every push to a `claude/**` branch — a working
branch with no pull request open would otherwise report no checks at all. It
pins Playwright to the version the browser job installs globally, so bump that
pin and the local install together.

## Things that will bite you

- **Escaping is context-aware.** `escapeHtml` for text, `escapeAttr` for
  attribute values, `safeUrl` for anything reaching `src`/`href`. Mixing them
  up reintroduces the attribute-injection XSS this project already had once.
- **Passwords** are `sha256$<rounds>$<salt>$<digest>`, 2000 rounds, compared
  in constant time. SHA-256 is hand-rolled because `crypto.subtle` needs a
  secure context and this must work over plain HTTP and `file://`.
- **Storage writes can fail** (quota, private mode). `setCollection` returns a
  boolean — check it before showing a success toast.
- **Profile photos are data URLs in LocalStorage.** The cropper exports a 512px
  square — WebP where the browser writes it, JPEG otherwise — which lands at
  tens of kilobytes, small enough to sit alongside everything else.
  `avatarMarkup()` in `app.js` is the only place that chooses between a photo
  and initials; the header chip and the profile header both call it.
- **Schema changes** need a bump to `SCHEMA_VERSION` and a forward migration
  in `migrate()`. Migrations are all-or-nothing: leave the version alone if
  any write fails.
- **The service worker is network-first on purpose.** Cache-first would be
  faster, but this ships by pushing static files to Pages with no version
  negotiation, and a visitor stuck on a stale cache is a support problem with
  no remedy. Online always hits the network; the cache is only consulted when
  there is none. Bump `CACHE` in `sw.js` when the shell changes shape —
  routine edits self-heal, because every successful fetch rewrites its entry.
- **The service worker is only registered over https or on localhost.** It
  needs a secure context, and this app must still run from `file://`, where
  registration would throw. Never make it unconditional.
- **CSS avoids `color-mix()` and `:has()`** on purpose, for older browsers.
  Use the explicit tint tokens and sibling selectors already in `style.css`.
- **Breakpoints are separate for a reason.** The nav collapses to the drawer
  at 1180px, where it stops fitting; the rest of the layout reflows at 940px
  and 620px. Do not merge them.
- **Grid and flex children need `min-width: 0`** or a wide child stretches its
  track past the viewport instead of scrolling inside its own box.

## Deploying

GitHub Pages builds from `main` and serves https://vitalconnect.myvitalharmony.com.
Nothing is live until a PR merges. Hard-refresh after a CSS change.

The `CNAME` file at the repository root is what binds the hostname to Pages.
**Never delete or rename it** — doing so drops the site back to
`tovi91-hub.github.io/VitalConnect/` and breaks every canonical URL.

`myvitalharmony.com` is registered under the **`Sedjro Digital`** Vercel team,
but its **DNS zone is on Cloudflare** (`karsyn.ns.cloudflare.com` /
`jacob.ns.cloudflare.com`). Vercel holds no records for it, so subdomain
records are added in Cloudflare, not Vercel — the Vercel DNS API will accept a
record and it will never be served. The apex serves the MyVital Harmony app
from Vercel; `vitalconnect` is a separate `CNAME` to `tovi91-hub.github.io`,
set to **DNS only** (grey cloud) so GitHub can issue the TLS certificate.

Once the `CNAME` file is on `main`, GitHub redirects the old github.io address
to the custom domain, so the site is unreachable until the DNS record exists.
`myvitalharmony.com` sends HSTS with `includeSubDomains`, so browsers insist on
HTTPS here too: after DNS resolves, wait for GitHub's certificate, then turn on
**Enforce HTTPS** in Settings → Pages. Order: CNAME merged → DNS record → certificate
→ Enforce HTTPS, back to back. DNS changes are an owner approval gate.

Icons are generated, not hand-drawn: `icon-192.png`, `icon-512.png` and
`apple-touch-icon.png` all come from one Pillow script (full-bleed brand teal,
artwork inside the central 60% so Android can crop it to any shape). There is
no SVG rasteriser in this environment, so redraw them rather than converting
`logo.svg` — the wordmark is far too wide for a square tile anyway.

`sitemap.xml` lists only the six public pages. The eight session-guarded pages
and `404.html` carry `noindex` and are disallowed in `robots.txt`, because a
crawler only ever sees their redirect to the sign-in screen. If you add a page,
update both files.

## Positioning and marketing copy

The site speaks to **the person using it**, not to a clinic buying it. The hook
is a problem anyone recognises: you do not notice a bad stretch until you are
already in it. The homepage hero *is* the product — a working check-in that
needs no account — not a button to a signup wall.

**Confidence, not apology.** Earlier copy led with what the app is not, which
read as a student project. Do not reintroduce that register. The on-device
architecture is the strongest claim available in this category: *nothing you
write ever leaves your device.* Frame it as a promise, never as a confession.
Words like "preview", "demo", "capstone" and "academic" have been removed from
user-facing copy on purpose.

Honesty is kept, but moved to where it is relevant rather than deleted:

- **Never fabricate** testimonials, customer logos, case studies, user counts,
  uptime figures, or certifications (HIPAA, SOC 2, ISO). If a claim needs a real
  number, ask for it rather than inventing a plausible one.
- **Never imply posts reach strangers.** Nothing is shared between members or
  devices. The seeded accounts in `SAMPLE_EMAILS` (app.js) are labelled with a
  `Sample` tag wherever their content appears, via `isSampleAuthor()`. Keep that
  tag: it is what lets the boards look populated without deceiving anyone. If
  you add seeded content, add its author to `SAMPLE_EMAILS`.
- **Never invent metrics** (time-to-check-in, engagement) or features it lacks
  (white-label branding, practice-side deployment). There is no measured
  time-to-check-in, so copy says "one tap", which is literally what the
  homepage widget takes. The password handling is deliberately *not* described
  as server-grade: `policies.html` says it isn't.
- **Never suggest it is fit for real client or patient data.** It has no server,
  no secret, and no access control beyond a LocalStorage session. `policies.html`
  states this under `Account security, honestly`.
- Claims that *are* true and worth making: no data transmitted, no third-party
  scripts, no external dependencies, salted and stretched passwords, account
  deletion that scrubs other members' records, WCAG AA contrast in both themes.

**Signed-out visitors get `PUBLIC_NAV`, members get `MEMBER_NAV`** (app.js).
Never link a signed-out visitor to a guarded page: the guard bounces them to
sign-in, and `tests/e2e.mjs` fails the run if the public nav contains one.

Browser-only, no server and no secret. Anyone with the device can read or edit
LocalStorage. It is not a medical, counselling, or emergency service, and the
crisis line in the footer stays.
