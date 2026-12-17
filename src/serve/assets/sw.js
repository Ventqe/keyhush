/* keyhush phone app shell cache. The PC is the only source of chat data. */
'use strict';

var CACHE = 'keyhush-shell-v3';
var SHELL = [
  '/',
  '/index.html',
  '/app.css',
  '/app.js',
  '/keys.js',
  '/markdown.js',
  '/manifest.webmanifest',
  '/hush.png',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png'
];

function offlineResponse() {
  return new Response('You are offline.', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' }
  });
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(function (cache) {
        return cache.addAll(SHELL);
      })
      .then(function () {
        return self.skipWaiting();
      })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches
      .keys()
      .then(function (keys) {
        return Promise.all(
          keys.map(function (key) {
            if (key.indexOf('keyhush-shell-') === 0 && key !== CACHE) {
              return caches.delete(key);
            }
            return undefined;
          })
        );
      })
      .then(function () {
        return self.clients.claim();
      })
  );
});

function cacheShellResponse(request, response) {
  if (!response || !response.ok) return Promise.resolve(response);
  var path = request.mode === 'navigate' ? '/index.html' : new URL(request.url).pathname;
  var copy = response.clone();
  var rootCopy = request.mode === 'navigate' ? copy.clone() : null;
  return caches
    .open(CACHE)
    .then(function (cache) {
      return cache.put(path, copy).then(function () {
        if (rootCopy) return cache.put('/', rootCopy);
        return undefined;
      });
    })
    .catch(function () {})
    .then(function () {
      return response;
    });
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;

  var url;
  try {
    url = new URL(request.url);
  } catch (error) {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('/api/') === 0) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(function (response) {
          if (response && response.ok) return cacheShellResponse(request, response);
          return caches
            .open(CACHE)
            .then(function (cache) {
              return cache.match('/index.html').then(function (match) {
                return match || cache.match('/');
              });
            })
            .then(function (match) {
              return match || response || offlineResponse();
            });
        })
        .catch(function () {
          return caches
            .open(CACHE)
            .then(function (cache) {
              return cache.match('/index.html').then(function (match) {
                return match || cache.match('/');
              });
            })
            .then(function (match) {
              return match || offlineResponse();
            });
        })
    );
    return;
  }

  event.respondWith(
    caches.open(CACHE).then(function (cache) {
      return cache.match(request).then(function (cached) {
        var network = fetch(request)
          .then(function (response) {
            if (!response || !response.ok) return response;
            return cache
              .put(request, response.clone())
              .catch(function () {})
              .then(function () {
                return response;
              });
          })
          .catch(function () {
            return cached || offlineResponse();
          });
        if (cached) {
          event.waitUntil(network.catch(function () {}));
          return cached;
        }
        return network;
      });
    })
  );
});
