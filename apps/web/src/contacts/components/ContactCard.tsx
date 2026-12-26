// One contact of the list [US-058] [FR-174] [FR-175] (CL-15, CL-16): name (link to the detail), emergency badge,
// primary-vet badge and the tap actions.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { type ContactView } from '../../api/contacts.ts';
import { EmergencyBadge, UserText } from '../../components/ui/index.ts';
import { ContactActions } from './ContactActions.tsx';
import { contactName } from './contact-utils.ts';

export interface ContactCardProps {
  contact: ContactView;
  /** Test seam for the maps platform. */
  platform?: 'ios' | 'android' | 'other';
}

export function ContactCard({ contact, platform }: ContactCardProps): ReactElement {
  const { t } = useTranslation('contacts');
  const name = contactName(contact, t('unnamed'));
  return (
    <article className="contacts-card">
      <h2 className="contacts-card__title">
        <Link
          to={`/app/contacts/${encodeURIComponent(contact.contactId)}`}
          aria-label={t('open', { name })}
        >
          <UserText>{name}</UserText>
        </Link>
      </h2>
      {contact.emergency || contact.primaryForPetIds.length > 0 ? (
        <p className="contacts-card__badges">
          {contact.emergency ? <EmergencyBadge label={t('emergency.badge')} /> : null}
          {contact.primaryForPetIds.length > 0 ? (
            <span className="contacts-badge">{t('primary.badge')}</span>
          ) : null}
        </p>
      ) : null}
      <ContactActions contact={contact} {...(platform ? { platform } : {})} />
    </article>
  );
}
