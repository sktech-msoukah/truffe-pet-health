# 0008. PWA first (React + Vite), native store apps later through a Capacitor wrapper of the same build

- **Status**: Accepted (user decision of 2026-11-28; React + Vite SPA on S3 + CloudFront is the default stack)
- **Date**: 2026-11-28
- **Requirements**: F-009, F-045, FR-037 to FR-041, FR-207 to FR-210, NFR-002, NFR-024

## Context

The MVP must be a responsive, installable web app (FR-038), with store apps in v2-mobile at about 90% code reuse (FR-207). The idea assessment mentioned Next.js static export. The factory default is React + Vite. iOS web push only works for home-screen PWAs (v1.1 F-022).

## Options considered

| Option | Reuse for mobile | Notes |
|---|---|---|
| **React + Vite SPA + `vite-plugin-pwa`, Capacitor wrapper in v2** | about 90% (same bundle; native plugins behind adapters) | default stack, no SSR needed (the app is behind sign-in, and the public pages are few) |
| Next.js static export | same as above | no added value for an authenticated SPA. Not the default |
| React Native / Expo now | UI rewrite | +30-50% MVP effort. Rejected by the user |

## Decision

- `apps/web`: React + Vite + TypeScript, React Router, TanStack Query, react-hook-form + Zod (shared schemas), i18next, `vite-plugin-pwa` (Workbox) with **prompt-to-reload** updates (FR-041), an offline app shell with a read-only offline indicator, and form drafts persisted locally so nothing typed is lost (FR-039).
- Architectural guarantees for Capacitor (also listed in architecture §18):
  - bearer-token API, no cookies;
  - CORS ready for the Capacitor origins;
  - a separate `mobile` Cognito client and deep-link callbacks added in v2;
  - platform adapters in `apps/web/src/platform/` (share, notifications, camera/file input, secure storage);
  - generic notification channels and device registration;
  - email links on the web domain, ready for App Links and Universal Links;
  - the service worker disabled in the native shell.
- v2-mobile (slice 017) will get specialised agents created with meta-agent-v3 (Capacitor, native build and signing, store publication).

## Consequences

- No mobile-specific work in the MVP beyond the adapters and the camera capture input (FR-040: `<input type="file" accept="image/*,application/pdf" capture>` and a picker).
- The store review guidelines (Apple 4.2, minimum functionality) are a v2 concern: native push, camera and share make the app more than a wrapped site.
