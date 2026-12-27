import { describe, expect, it } from 'vitest';
import { EMAIL_TEMPLATE_NAMES, renderEmail, renderImportEmail } from './templates.ts';

const URL = 'https://app.example.test/app/settings/privacy?export=e1';

describe('002 mail templates', () => {
  it.each(['emailChangeRequested', 'emailChanged', 'deletionConfirmation', 'mfaResetBySupport'])(
    '[FR-018] [FR-025] [FR-192] %s exists and renders in FR and EN',
    (name) => {
      expect(EMAIL_TEMPLATE_NAMES).toContain(name);
      for (const lang of ['fr', 'en']) {
        const mail = renderEmail(name as never, lang, { date: '01/01/2026', time: '10:00' });
        expect(mail.subject.length).toBeGreaterThan(0);
        expect(mail.html).toContain(`<html lang="${lang}">`);
      }
    },
  );

  it('[FR-021] exportReady carries the link and availability date in text and html', () => {
    for (const lang of ['fr', 'en']) {
      const mail = renderEmail('exportReady', lang, { date: '15/02/2026', url: URL });
      expect(mail.text).toContain(URL);
      expect(mail.text).toContain('15/02/2026');
      expect(mail.html).toContain('15/02/2026');
      expect(mail.html).not.toMatch(/<img/);
    }
  });

  it('[FR-025] deletionConfirmation says the account is deleted now, 30 days / 35 days, with no cancel offer', () => {
    const fr = renderEmail('deletionConfirmation', 'fr', {}).text;
    const en = renderEmail('deletionConfirmation', 'en', {}).text;
    expect(fr).toContain('30 jours');
    expect(fr).toContain('35 jours');
    expect(fr).not.toMatch(/annul/i);
    expect(en).toContain('30 days');
    expect(en).toContain('35 days');
    expect(en).not.toMatch(/cancel/i);
  });

  it('[FR-215] inactivityWarning shows the deletion date', () => {
    for (const lang of ['fr', 'en']) {
      expect(
        renderEmail('inactivityWarning', lang, { date: '02/03/2027', time: '' }).text,
      ).toContain('02/03/2027');
    }
  });

  it('[FR-029] legalMaterialUpdate fills ICU params, escapes HTML and falls back to French', () => {
    const p = { document: '<b>CGU</b>', version: '3', date: '01/04/2026' };
    const en = renderEmail('legalMaterialUpdate', 'en', p);
    expect(en.html).toContain('&lt;b&gt;CGU&lt;/b&gt;');
    expect(en.text).toContain('version 3');
    expect(renderEmail('legalMaterialUpdate', 'de', p).subject).toBe(
      renderEmail('legalMaterialUpdate', 'fr', p).subject,
    );
  });

  it.each(['import_ready', 'import_failed'] as const)(
    '[FR-126] %s renders in FR and EN with the link, no extracted value and no image',
    (type) => {
      expect(EMAIL_TEMPLATE_NAMES).toContain(
        type === 'import_ready' ? 'importReady' : 'importFailed',
      );
      for (const lang of ['fr', 'en']) {
        const mail = renderImportEmail(type, lang, URL);
        expect(mail.subject.length).toBeGreaterThan(0);
        expect(mail.text).toContain(URL);
        expect(mail.html).toContain(`<html lang="${lang}">`);
        expect(mail.html).not.toMatch(/<img/);
        expect(mail.text).not.toMatch(/\{|\}/);
      }
    },
  );

  it('[FR-126] import emails fall back to French and name no vaccine, pet or file', () => {
    const mail = renderImportEmail('import_ready', 'de', URL);
    expect(mail.subject).toBe(renderImportEmail('import_ready', 'fr', URL).subject);
    expect(mail.text).not.toMatch(/rage|rabies|\.pdf|\.jpg/i);
  });
});
