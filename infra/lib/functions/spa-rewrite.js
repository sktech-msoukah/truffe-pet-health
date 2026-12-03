// CloudFront Function `truffe-pet-health-<env>-spa-rewrite` (viewer request, cloudfront-js-2.0),
// deployed from this file by infra/lib/stacks/web-stack.ts (T054). [PLT-03] [PFR-017]
//
// SPA deep links: a path whose last segment has no extension (`/`, `/app/dashboard`, `/admin/`)
// is a client-side route, so the request is rewritten to `/index.html`. Paths with an extension
// (`/assets/index-abc.js`, `/config.json`, `/sw.js`) are files and pass through unchanged, so a
// missing asset still gets a real 403/404 from the private bucket instead of the shell.
//
// Runtime limits: plain JavaScript, no imports, no `export`, the entry point MUST be the global
// `handler` function (CloudFront Functions do not load modules). Tested in Node by
// infra/test/stacks/web-stack.test.ts.

// eslint-disable-next-line no-unused-vars -- CloudFront Functions entry point.
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  var lastSegment = uri.substring(uri.lastIndexOf('/') + 1);
  if (lastSegment.indexOf('.') === -1) {
    request.uri = '/index.html';
  }
  return request;
}
