# 006 visual and accessibility pass (T025) [NFR-022] [NFR-024]

Captured with Playwright (Chromium, reduced motion) on the production build served by `vite preview`, with the e2e mock fixtures
(`documents-api`, `contacts-api`, pets overlay) and synthetic data (a long French file name, a long clinic name and e-mail, documents
in every status). Viewports: 320 px, 768 px, desktop (1280 px). Files: `<screen>-<320|768|desktop>.png`. Dialog shots are full-page
captures, so the fixed dialog appears mid-page.

Checked on every screen: horizontal overflow (none), `[style]` attributes (none in the source; the empty `style=""` seen after axe runs
is axe's own temporary change), axe WCAG 2.1 A/AA (0 violations on every screen), targets under 44 px, focus return after dialogs.

| Screen | Files | Finding fixed |
|---|---|---|
| Vault list, filters, empty state | `vault-list`, `vault-filtered`, `vault-empty` | none: thumbnails reserved, statuses with icon plus text, long titles wrap, usage meter, no overflow |
| Upload dialog (empty, files, validation) | `upload-dialog-*` | none |
| Viewer, zoom 200 and 300 %, edit, delete dialog | `viewer*`, `dialog-delete-viewer` | "Back to documents" link was 21 px high: now 44 px |
| Record page: documents section, vet card, picker | `record-detail-documents-vet`, `record-link-picker` | the vet card lost its styles on the record page (contacts.css was only loaded by the contacts screens: bullets next to the tap actions, no card border). `RecordVetCard` now imports contacts.css |
| Contacts list, form, errors, detail, conflict and delete dialogs | `contacts-list`, `contact-*`, `dialog-contact-conflict`, `dialog-delete-contact` | "Back to vets" link 21 px and the website link 21 px: now 44 px; long URLs wrap |
| Pet profile: Documents section and Primary vet card | `pet-profile-vet-docs`, `pet-profile-no-vet` | none |

## Open items (not fixed here)

- Checkbox inputs (`ui-check__input`, emergency flag, pet choices) are 24 px wide; their label row is 44 px high (shared component, same as 005).
- The pet profile shot "with vet" shows "No primary vet": the e2e pets mock does not return `primaryVetContactId`, so the filled card
  is only covered by the component tests and by the record vet card shot.
- The Doses error on the record shot comes from the 005 doses endpoint, not mocked here.
