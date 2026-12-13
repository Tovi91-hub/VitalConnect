/**
 * VitalConnect service worker.
 *
 * Why this exists: the product asks for one tap a day, which means it has to
 * open on a phone on a train, in a waiting room, anywhere. There is no server
 * to talk to — every entry already lives in LocalStorage — so the only thing
 * standing between this app and working offline is fetching the files.
 *
 * Strategy is network-first, deliberately. Cache-first would be faster, but
 * this project ships by pushing static files to Pages, and a visitor holding a
 * stale cache of a site with no version negotiation is a real support problem.
 * Network-first means an online visitor always sees what was last deployed and
 * the cache is refreshed as a side effect, so it is only ever consulted when
 * the network genuinely is not there.
 *
 * This file is only ever registered over https or on localhost (see app.js).
 * Opened from file://, the app runs exactly as it did before.
 */

// Bump when the shell changes shape. Old caches are deleted on activate, so a
// stale version never lingers. Routine edits do not need a bump: every
// successful online fetch overwrites that file's cached copy anyway.
const CACHE = 'vitalconnect-v1';

// Every page is precached, so the whole app is reachable offline and not just
// the one page that happened to be open when the connection dropped.
const SHELL = [
  './',
  './index.html',
  './about.html',
  './policies.html',
  './contact.html',
  './login.html',
  './register.html',
  './dashboard.html',
  './profile.html',
  './mood-check.html',
  './mood-history.html',
  './prayer-wall.html',
  './blessing-marketplace.html',
  './help-board.html',
  './my-posts.html',
  './404.html',
  './style.css',
  './core.js',
  './app.js',
  './home.js',
  './auth.js',
  './mood.js',
  './community.js',
  './logo.svg',
  './logo.png',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png',
  './manifest.webmanifest'
];

self.addEventListener('install', event => {
  // One bad URL must not fail the whole install, so each file is added on its
  // own and a miss is tolerated.
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => Promise.all(SHELL.map(url => cache.add(url).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;

  // Only this app's own GETs. Anything else is passed straight through, which
  // for this project means passed to a network that has nothing else on it.
  if (request.method !== 'GET') return;
  if (new URL(request.url).origin !== self.location.origin) return;

  event.respondWith(
    fetch(request)
      .then(response => {
        // An opaque or error response is served but never stored, or an
        // outage would be cached and replayed as though it were the site.
        if (response && response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(request).then(hit => {
        if (hit) return hit;
        // A page that was never visited while online still has to land
        // somewhere readable rather than on the browser's dinosaur.
        if (request.mode === 'navigate') return caches.match('./index.html');
        return Response.error();
      }))
  );
});
