# `src/platform/`: platform adapters

Rule from architecture §18 (native mobile readiness) and ADR-0008 (PWA first, Capacitor wrapper
in v2-mobile, slice 017): **feature code never calls a browser-only API directly**. Every API that
differs between the web PWA and the Capacitor native shell sits behind a small adapter in this
folder, so v2 swaps in a Capacitor implementation without touching the features.

## Rules

1. **One adapter per capability**, one folder each: `share/`, `notifications/`, `file-input/`
   (camera and file picker, FR-040 / FR-209), `secure-storage/`, `service-worker/`.
2. Each adapter exports a **TypeScript interface** (`index.ts`) and a **web implementation**
   (`web.ts`). v2 adds `native.ts` (Capacitor plugin) without changing the interface.
3. The implementation is chosen **once at startup** (`Capacitor.isNativePlatform()`), never by
   scattered `if (native)` checks in feature code.
4. Adapters are **async and fallible**: they return a result or a typed "unsupported" value, and
   the UI handles the unsupported case (for example, no Web Share API: show a copy-link button).
5. Feature code and `packages/shared` import the interface only. No `window`, `navigator.*`,
   `Notification`, `serviceWorker` or `localStorage` access outside `src/platform/` and
   `src/pwa/` (the reviewers check this).
6. Each adapter has unit tests with the platform API mocked, named with the requirement IDs.
7. Tokens: Amplify Auth v6 handles storage on the web. In v2, token storage moves to the
   secure-storage adapter (Keychain / Keystore). Our own code never writes tokens.

## Planned adapters

| Adapter          | Web (MVP)                                                                       | Native (v2, Capacitor)                                 | First slice                                                                                 |
| ---------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `service-worker` | `src/pwa/register-sw.ts` (`vite-plugin-pwa`, prompt updates)                    | disabled: the shell serves bundled assets (§18 item 7) | 000 (already skips registration when `Capacitor.isNativePlatform()`), 001 for the update UX |
| `file-input`     | `<input type="file" accept="image/*,application/pdf" capture>`                  | Camera / File Picker plugins                           | documents slice                                                                             |
| `share`          | Web Share API, copy-link fallback                                               | Share plugin                                           | sharing slice                                                                               |
| `notifications`  | Web Push (v1.1, slice 012), device registration `/v1/devices {platform: 'web'}` | FCM / APNs, `{platform: 'ios' \| 'android'}`           | 012                                                                                         |
| `secure-storage` | Amplify default                                                                 | Keychain / Keystore plugin                             | 017                                                                                         |

## Other guarantees kept by the web app (§18)

- Bearer-token API calls, no cookies; the API accepts the Capacitor origins
  (`capacitor://localhost`, `https://localhost`) through CORS.
- Links in emails are `https://<web-domain>/...` paths, ready for App Links / Universal Links.
- One build for every target: configuration is read at runtime from `/config.json`, never baked in.
