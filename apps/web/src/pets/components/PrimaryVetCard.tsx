// "Primary vet" card of the pet profile [US-058] [FR-174] [FR-175] (CL-15): the pet's primary vet with its tap
// actions, or "No primary vet"; "Choose a primary vet" sets it (`PUT /v1/pets/{petId}/primary-vet`), one per pet.
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useContacts, useSetPrimaryVet } from '../../api/contacts.ts';
import { ContactActions } from '../../contacts/components/ContactActions.tsx';
import { contactName, sortContacts } from '../../contacts/components/contact-utils.ts';
import {
  Alert,
  Button,
  EmergencyBadge,
  Select,
  Skeleton,
  UserText,
} from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { OfflineNote } from './OfflineNote.tsx';
import '../../styles/contacts.css';
import '../../styles/pets.css';

export interface PrimaryVetCardProps {
  petId: string;
  petName: string;
  /** `pet.primaryVetContactId` of the profile. */
  primaryVetContactId: string | undefined;
  /** Archived pets are read-only: the vet is shown, not changed. */
  readOnly: boolean;
}

export function PrimaryVetCard({
  petId,
  petName,
  primaryVetContactId,
  readOnly,
}: PrimaryVetCardProps): ReactElement {
  const { t, i18n } = useTranslation('contacts');
  const contacts = useContacts();
  const setPrimary = useSetPrimaryVet();
  const [choice, setChoice] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  const items = sortContacts(contacts.data?.items ?? [], i18n.language);
  const current = items.find((c) => c.contactId === primaryVetContactId);
  const selected = choice ?? current?.contactId ?? '';

  function save(): void {
    const contactId = selected === '' ? null : selected;
    setMessage(null);
    setPrimary.mutate(
      { petId, contactId },
      {
        onSuccess: () => {
          setChoice(null);
          const target = items.find((c) => c.contactId === contactId);
          setMessage({
            tone: 'success',
            text: target
              ? t('primary.changed', { name: contactName(target, t('unnamed')), petName })
              : t('primary.cleared', { petName }),
          });
        },
        onError: () => {
          setMessage({ tone: 'danger', text: t('primary.failed') });
        },
      },
    );
  }
  const offline = useOfflineAwareSubmit(save);

  let body: ReactElement;
  if (contacts.isPending) {
    body = <Skeleton size="line" label={t('primary.loading')} />;
  } else if (contacts.isError) {
    body = (
      <>
        <Alert tone="danger">{t('primary.error')}</Alert>
        <Button
          variant="secondary"
          onClick={() => {
            void contacts.refetch();
          }}
        >
          {t('retry')}
        </Button>
      </>
    );
  } else {
    body = (
      <>
        {current ? (
          <div className="contacts-primary">
            <p className="contacts-primary__name">
              <Link to={`/app/contacts/${encodeURIComponent(current.contactId)}`}>
                <UserText>{contactName(current, t('unnamed'))}</UserText>
              </Link>{' '}
              {current.emergency ? <EmergencyBadge label={t('emergency.badge')} /> : null}
            </p>
            <ContactActions contact={current} />
          </div>
        ) : (
          <p>{t('primary.none')}</p>
        )}
        {readOnly ? null : items.length === 0 ? (
          <p>
            {t('primary.noContacts')} <Link to="/app/contacts/new">{t('add')}</Link>
          </p>
        ) : (
          <div className="contacts-primary__choose">
            <Select
              label={t('primary.choose')}
              value={selected}
              onChange={(e) => {
                setChoice(e.target.value);
              }}
            >
              <option value="">{t('picker.none')}</option>
              {items.map((c) => (
                <option key={c.contactId} value={c.contactId}>
                  {contactName(c, t('unnamed'))}
                </option>
              ))}
            </Select>
            <Button
              variant="secondary"
              disabled={offline.disabled || selected === (current?.contactId ?? '')}
              loading={setPrimary.isPending}
              loadingLabel={t('form.saving')}
              onClick={() => {
                void offline.submit();
              }}
            >
              {t('primary.save')}
            </Button>
            <OfflineNote offline={offline.offline} />
          </div>
        )}
      </>
    );
  }

  return (
    <section aria-labelledby="pet-primary-vet" className="pets-section">
      <h2 id="pet-primary-vet">{t('primary.title')}</h2>
      {body}
      <div role="status">{message ? <Alert tone={message.tone}>{message.text}</Alert> : null}</div>
    </section>
  );
}
