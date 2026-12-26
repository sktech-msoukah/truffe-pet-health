// Tap actions of a contact [US-058] [FR-175] (CL-16): call (`tel:` + E.164), email (`mailto:`), open in maps (by
// platform). 44 x 44 px targets with a visible label and the value as text. Nothing leaves the app until a tap.
import { mapsHref } from '@truffe-pet-health/shared/contacts/maps';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { TapAction } from '../../components/ui/index.ts';
import { currentMapsPlatform, mailtoHref } from './contact-utils.ts';

export interface ContactActionsContact {
  phone?: string | undefined;
  phoneE164?: string | undefined;
  email?: string | undefined;
  address?: string | undefined;
}

export interface ContactActionsProps {
  contact: ContactActionsContact;
  /** Test seam: forces the platform instead of reading the user agent. */
  platform?: 'ios' | 'android' | 'other';
}

export function ContactActions({ contact, platform }: ContactActionsProps): ReactElement | null {
  const { t } = useTranslation('contacts');
  const { phone, phoneE164, email, address } = contact;
  const maps = platform ?? currentMapsPlatform();
  const hasAny = Boolean(phoneE164 ?? email ?? address);
  if (!hasAny) return null;
  const oneLineAddress = address
    ? address
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .join(', ')
    : '';
  return (
    <ul className="contacts-actions">
      {phoneE164 ? (
        <li>
          <TapAction
            icon="phone"
            href={`tel:${phoneE164}`}
            label={t('actions.callText')}
            value={phone ?? phoneE164}
          />
        </li>
      ) : null}
      {email ? (
        <li>
          <TapAction
            icon="email"
            href={mailtoHref(email) ?? ''}
            label={t('actions.emailText')}
            value={email}
          />
        </li>
      ) : null}
      {address ? (
        <li>
          <TapAction
            icon="map"
            href={mapsHref(address, maps)}
            label={t('actions.maps')}
            value={oneLineAddress}
          />
        </li>
      ) : null}
    </ul>
  );
}
