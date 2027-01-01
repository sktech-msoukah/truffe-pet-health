import { describe, expect, it } from 'vitest';
import { resources } from '@truffe-pet-health/shared/i18n';
import {
  formatDue,
  renderReminderEmail,
  type ReminderEmailItem,
  type RenderReminderEmailInput,
} from './templates.ts';

const item = (over: Partial<ReminderEmailItem> = {}): ReminderEmailItem => ({
  occurrenceId: 'occ#1',
  petId: 'p1',
  petName: 'Truffe',
  title: 'Rage <vaccin> & rappel',
  dueDate: '2027-03-15',
  state: 'due_soon',
  ...over,
});

const base: RenderReminderEmailInput = {
  lang: 'en',
  timeZone: 'Europe/Paris',
  webBase: 'https://app.example.test/',
  apiBase: 'https://api.example.test',
  token: 'tok.sig',
  env: 'dev',
  items: [
    item(),
    item({
      occurrenceId: 'o2',
      title: 'Worming',
      dueDate: '2027-03-16',
      dueTime: '09:30',
      state: 'overdue',
    }),
    item({
      occurrenceId: 'o3',
      petId: 'p2',
      petName: 'Milo',
      title: 'Checkup',
      state: 'due_today',
    }),
  ],
};

describe('[FR-103] formatDue', () => {
  it('[FR-103] formats a local date per locale without a day shift', () => {
    expect(formatDue('2027-03-15', undefined, 'en', 'Pacific/Auckland')).toEqual({
      date: 'March 15, 2027',
    });
    expect(formatDue('2027-03-15', '09:30', 'fr', 'Europe/Paris')).toEqual({
      date: '15 mars 2027',
      time: '09:30',
    });
  });
  it('[FR-103] formats an ISO instant in the user time zone', () => {
    expect(formatDue('2027-03-15T23:30:00Z', undefined, 'en', 'Europe/Paris').date).toBe(
      'March 16, 2027',
    );
    expect(formatDue('2027-03-15T23:30:00Z', undefined, 'fr', 'America/New_York').date).toBe(
      '15 mars 2027',
    );
    expect(formatDue('2027-03-15T10:00:00Z', '08:00', 'en', 'Europe/Paris').time).toBe('08:00');
    expect(formatDue('2027-03-15T10:00:00Z', undefined, 'en', 'Europe/Paris').time).toMatch(
      /11:00/,
    );
  });
  it('[FR-103] throws on an invalid value', () => {
    expect(() => formatDue('nope', undefined, 'en', 'UTC')).toThrow(RangeError);
  });
});

describe('[FR-102] [FR-103] renderReminderEmail', () => {
  it('[FR-103] [NFR-022] renders subject with the ICU plural, grouped by pet, in EN', () => {
    const mail = renderReminderEmail(base);
    expect(mail.subject).toBe('Truffe: 3 care reminders');
    expect(mail.kind).toBe('reminder');
    expect(mail.text.indexOf('Truffe\n')).toBeLessThan(mail.text.indexOf('Milo\n'));
    expect(mail.text.match(/^Truffe$/gm)).toHaveLength(1);
    expect(mail.text).toContain('- Rage <vaccin> & rappel: Due on March 15, 2027 (Due soon)');
    expect(mail.text).toContain('Due on March 16, 2027 at 09:30 (Overdue)');
    expect(mail.html).toContain('<html lang="en">');
    expect(mail.html).toContain('<h2');
    expect(mail.html).toContain('<ul');
    expect(mail.html).toContain('Rage &lt;vaccin&gt; &amp; rappel');
    expect(mail.html).not.toContain('<vaccin>');
  });

  it('[FR-103] [R-15] a multi-line title never reaches the plain-text or HTML line', () => {
    const mail = renderReminderEmail({
      ...base,
      items: [item({ title: 'Annual\r\n check\n\nup' })],
    });
    expect(mail.text).toContain('- Annual check up: Due on March 15, 2027 (Due soon)');
    expect(mail.text).not.toContain('Annual\n');
    expect(mail.html).toContain('Annual check up');
  });

  it('[FR-103] uses the singular plural form and French texts', () => {
    const mail = renderReminderEmail({ ...base, lang: 'fr', items: [item()] });
    expect(mail.subject.replace(/\s/g, ' ')).toBe('Truffe : 1 rappel de soin');
    expect(mail.html).toContain('<html lang="fr">');
    expect(mail.text).toContain('Échéance le 15 mars 2027');
  });

  it('[FR-033] falls back to French for an unknown language', () => {
    expect(renderReminderEmail({ ...base, lang: 'de' }).html).toContain('lang="fr"');
  });

  it('[FR-103] never prints a raw ISO date or unresolved placeholder', () => {
    const mail = renderReminderEmail({
      ...base,
      items: [item({ dueDate: '2027-03-15T10:00:00.000Z' })],
    });
    for (const part of [mail.text, mail.html, mail.subject]) {
      expect(part).not.toMatch(/\d{4}-\d{2}-\d{2}/);
      expect(part).not.toMatch(/\{\w+\}/);
    }
  });

  it('[FR-103] links to the item, the preferences and the unsubscribe page', () => {
    const mail = renderReminderEmail(base);
    expect(mail.text).toContain('https://app.example.test/app/calendar?occurrence=occ%231');
    expect(mail.text).toContain('https://app.example.test/app/settings/notifications');
    expect(mail.text).toContain('https://app.example.test/email/unsubscribe#t=tok.sig');
    expect(mail.html).toContain('href="https://app.example.test/email/unsubscribe#t=tok.sig"');
    expect(mail.text).toContain(resources.en.email.unsubscribe.footer);
  });

  it('[FR-103] sets the RFC 8058 headers and the kind and env tags', () => {
    const mail = renderReminderEmail(base);
    expect(mail.headers).toEqual({
      'List-Unsubscribe': '<https://api.example.test/v1/email/unsubscribe?t=tok.sig>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
    expect(mail.tags).toEqual({ kind: 'reminder', env: 'dev' });
  });

  it('[FR-103] [NFR-022] has accessible HTML: semantic list, no image, no tracking, text part with the same content', () => {
    const mail = renderReminderEmail(base);
    expect(mail.html).not.toMatch(/<img|<script|<iframe/i);
    expect(mail.html).toMatch(/<title>.+<\/title>/);
    for (const t of ['Rage', 'Worming', 'Checkup', 'Milo']) {
      expect(mail.text).toContain(t);
      expect(mail.html).toContain(t);
    }
  });

  it('[FR-103] contains no notes, address, phone or documents (the input has no such field)', () => {
    const mail = renderReminderEmail({
      ...base,
      items: [
        {
          ...item(),
          notes: 'secret note',
          address: '1 rue X',
          phone: '0600000000',
        } as ReminderEmailItem,
      ],
    });
    expect(mail.text + mail.html).not.toMatch(/secret note|1 rue X|0600000000/);
  });

  it('[FR-104] renders a digest-only email with overdue and upcoming sections', () => {
    const mail = renderReminderEmail({
      ...base,
      items: [],
      digest: {
        overdue: [item({ state: 'overdue' })],
        upcoming: [item({ occurrenceId: 'o9', title: 'Next' })],
      },
    });
    expect(mail.subject).toBe('Your Truffe weekly digest');
    expect(mail.kind).toBe('digest');
    expect(mail.tags.kind).toBe('digest');
    expect(mail.text).toContain('Overdue');
    expect(mail.text).toContain('Coming up in the next 7 days');
    expect(mail.text).toContain('https://app.example.test/app/calendar\n');
    expect(mail.html).toContain('<h1');
  });

  it('[FR-102] [FR-104] merges the digest into the reminder email of the same slot', () => {
    const mail = renderReminderEmail({
      ...base,
      lang: 'fr',
      digest: { overdue: [], upcoming: [item({ occurrenceId: 'o9', title: 'Next' })] },
    });
    expect(mail.subject.replace(/\s/g, ' ')).toBe('Truffe : 3 rappels de soin');
    expect(mail.kind).toBe('reminder');
    expect(mail.text).toContain(resources.fr.email.digest.title);
    expect(mail.text).not.toContain(resources.fr.email.digest.overdueHeading + '\n');
    expect(mail.text).toContain('Next');
  });

  it('[FR-104] throws when there is nothing to render', () => {
    expect(() =>
      renderReminderEmail({ ...base, items: [], digest: { overdue: [], upcoming: [] } }),
    ).toThrow(RangeError);
  });
});

describe('[FR-072] [NFR-006] dose emails (CL-09, DISC-5)', () => {
  const dose = (over: Partial<ReminderEmailItem> = {}): ReminderEmailItem =>
    item({
      occurrenceId: 'd1',
      title: 'Amoxicilline',
      dueDate: '2027-03-15',
      dueTime: '08:00',
      state: 'due_today',
      dosageText: '1/2 <comprimé> & demi',
      ...over,
    });

  it('[FR-072] shows the dosage verbatim (escaped in HTML) and DISC-5 once, in EN', () => {
    const mail = renderReminderEmail({ ...base, items: [dose()] });
    expect(mail.subject).toBe('Truffe: dose of Amoxicilline for Truffe');
    expect(mail.text).toContain('Dosage: 1/2 <comprimé> & demi');
    expect(mail.text).toContain('Due on March 15, 2027 at 08:00');
    expect(mail.html).toContain('Dosage: 1/2 &lt;comprimé&gt; &amp; demi');
    const disc5 = resources.en.email.dose.disc5;
    expect(mail.text.split(disc5)).toHaveLength(2);
    expect(mail.html.split(disc5)).toHaveLength(2);
  });

  it('[FR-072] renders in FR with the FR DISC-5', () => {
    const mail = renderReminderEmail({ ...base, lang: 'fr', items: [dose()] });
    expect(mail.text).toContain(resources.fr.email.dose.disc5);
    expect(mail.text).toContain('1/2 <comprimé> & demi');
  });

  it('[FR-072] two doses make one count subject and one DISC-5; a plain reminder alone has none', () => {
    const two = renderReminderEmail({ ...base, items: [dose(), dose({ occurrenceId: 'd2' })] });
    expect(two.subject).toBe('Truffe: 2 care reminders');
    expect(two.text.split(resources.en.email.dose.disc5)).toHaveLength(2);
    const mixed = renderReminderEmail({ ...base, items: [dose(), item({ occurrenceId: 'r' })] });
    expect(mixed.text).toContain(resources.en.email.dose.disc5);
    const plain = renderReminderEmail({ ...base, items: [item()] });
    expect(plain.text).not.toContain(resources.en.email.dose.disc5);
    expect(plain.html).not.toContain('Dosage');
  });
});

describe('trip_change email (010 CL-16)', () => {
  const base = {
    timeZone: 'Europe/Paris',
    webBase: 'https://app.example.com',
    apiBase: 'https://api.example.com',
    token: 'tok',
    env: 'dev',
  };
  const change = { tripId: 'T1', destination: 'JP', from: 'pass', to: 'action_needed' };

  it('[FR-164] renders a trip change in FR with a link to the trip', () => {
    const out = renderReminderEmail({ ...base, lang: 'fr', tripChanges: [change] });
    expect(out.kind).toBe('trip_change');
    expect(out.subject).toContain('Japon');
    expect(out.text).toContain('https://app.example.com/app/trips/T1');
    expect(out.html).toContain('href="https://app.example.com/app/trips/T1"');
  });

  it('[FR-164] renders in EN', () => {
    const out = renderReminderEmail({ ...base, lang: 'en', tripChanges: [change] });
    expect(out.subject).toContain('Japan');
    expect(out.text).toContain('Action needed');
    expect(out.text).not.toContain('action_needed');
  });

  it('[FR-164] shows the overall and item labels, not raw codes, in FR and EN', () => {
    const c = { ...change, reasonItem: 'rabies_entry' };
    const fr = renderReminderEmail({ ...base, lang: 'fr', tripChanges: [c] });
    const en = renderReminderEmail({ ...base, lang: 'en', tripChanges: [c] });
    expect(en.text).toContain('Appears ready');
    expect(en.text).toContain('Action needed');
    expect(fr.text).not.toMatch(/action_needed|rabies_entry|“pass”/);
    expect(en.text).not.toMatch(/action_needed|rabies_entry|“pass”/);
  });
});
