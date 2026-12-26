// Vet contact card of the record page [US-058] [FR-175] [FR-176] (CL-14, CL-16): the saved contact behind the record,
// with its tap actions (call, email). A record whose contact was deleted shows nothing (the names stay in the fields).
import { type RecordView } from '@truffe-pet-health/shared/api/records';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EmergencyBadge, UserText } from '../../components/ui/index.ts';
import { ContactActions } from '../../contacts/components/ContactActions.tsx';
import { contactName } from '../../contacts/components/contact-utils.ts';
import '../../styles/contacts.css';

export interface RecordVetCardProps {
  contact: RecordView['vetContact'];
  /** Test seam for the maps platform. */
  platform?: 'ios' | 'android' | 'other';
}

export function RecordVetCard({ contact, platform }: RecordVetCardProps): ReactElement | null {
  const { t } = useTranslation('records');
  const { t: tc } = useTranslation('contacts');
  if (!contact) return null;
  const name = contactName(contact, tc('unnamed'));
  return (
    <section aria-labelledby="record-vet" className="records-section">
      <h2 id="record-vet">{t('vetContact.title')}</h2>
      <article className="contacts-card">
        <h3 className="contacts-card__title">
          <UserText>{name}</UserText>
        </h3>
        {contact.emergency ? (
          <p className="contacts-card__badges">
            <EmergencyBadge label={tc('emergency.badge')} />
          </p>
        ) : null}
        <ContactActions contact={contact} {...(platform ? { platform } : {})} />
        <p>
          <Link to={`/app/contacts/${encodeURIComponent(contact.contactId)}`}>
            {t('vetContact.open')}
          </Link>
        </p>
      </article>
    </section>
  );
}
