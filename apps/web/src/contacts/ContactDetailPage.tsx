// Contact detail [US-058] [FR-174] [FR-175] [NFR-022] (CL-16, CL-19): fields as text, the tap actions, the pets it is
// the primary vet of, edit and the delete dialog. The DISC-1 footer comes from the app layout.
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { contactErrorState, useContact, type ContactView } from '../api/contacts.ts';
import { useActivePets } from '../api/pets.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import {
  Alert,
  Button,
  DescriptionList,
  EmergencyBadge,
  Skeleton,
  UserText,
  type DescriptionItem,
} from '../components/ui/index.ts';
import { ContactActions } from './components/ContactActions.tsx';
import { contactName } from './components/contact-utils.ts';
import { DeleteContactDialog } from './components/DeleteContactDialog.tsx';
import '../styles/contacts.css';

const SAFE_WEB = /^https?:\/\//i;

export function ContactDetailPage(): ReactElement {
  const { t } = useTranslation('contacts');
  const { contactId } = useParams();
  const query = useContact(contactId);

  if (query.isPending) {
    return (
      <section className="page contacts-page">
        <PageHeading>{t('title')}</PageHeading>
        <Skeleton size="card" label={t('loading')} />
      </section>
    );
  }
  if (query.isError) {
    const notFound = contactErrorState(query.error).kind === 'not_found';
    return (
      <section className="page contacts-page">
        <PageHeading>{t('title')}</PageHeading>
        <Alert tone={notFound ? 'warning' : 'danger'}>
          <p>{t(notFound ? 'notFound' : 'error')}</p>
          {notFound ? null : (
            <Button
              variant="secondary"
              onClick={() => {
                void query.refetch();
              }}
            >
              {t('retry')}
            </Button>
          )}
        </Alert>
        <p>
          <Link to="/app/contacts">{t('back')}</Link>
        </p>
      </section>
    );
  }
  return <Detail contact={query.data} />;
}

function Detail({ contact }: { contact: ContactView }): ReactElement {
  const { t } = useTranslation('contacts');
  const navigate = useNavigate();
  const location = useLocation();
  const pets = useActivePets();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [saved] = useState(() => {
    const value = (location.state as { contactForm?: unknown } | null)?.contactForm;
    return value === 'saved' || value === 'created';
  });
  const name = contactName(contact, t('unnamed'));
  const primaryNames = (pets.data?.items ?? [])
    .filter((p) => contact.primaryForPetIds.includes(p.petId))
    .map((p) => p.name);

  const items: DescriptionItem[] = [];
  const add = (key: string, term: string, description: ReactElement | string | undefined): void => {
    if (description) items.push({ key, term, description });
  };
  add(
    'clinicName',
    t('field.clinicName'),
    contact.clinicName ? <UserText>{contact.clinicName}</UserText> : undefined,
  );
  add(
    'vetName',
    t('field.vetName'),
    contact.vetName ? <UserText>{contact.vetName}</UserText> : undefined,
  );
  add('phone', t('field.phone'), contact.phone ? <UserText>{contact.phone}</UserText> : undefined);
  add('email', t('field.email'), contact.email ? <UserText>{contact.email}</UserText> : undefined);
  add(
    'website',
    t('field.website'),
    contact.website && SAFE_WEB.test(contact.website) ? (
      <a href={contact.website} target="_blank" rel="noopener noreferrer">
        {contact.website}
      </a>
    ) : contact.website ? (
      <UserText>{contact.website}</UserText>
    ) : undefined,
  );
  add(
    'address',
    t('field.address'),
    contact.address ? (
      <UserText className="contacts-multiline">{contact.address}</UserText>
    ) : undefined,
  );
  add(
    'notes',
    t('field.notes'),
    contact.notes ? <UserText className="contacts-multiline">{contact.notes}</UserText> : undefined,
  );
  add(
    'primaryFor',
    t('field.primaryFor'),
    primaryNames.length > 0 ? <UserText>{primaryNames.join(', ')}</UserText> : t('detailNoPrimary'),
  );

  return (
    <section className="page contacts-page">
      <PageHeading>
        <UserText>{name}</UserText>
      </PageHeading>
      <div role="status">{saved ? <Alert tone="success">{t('form.saved')}</Alert> : null}</div>
      {contact.emergency ? (
        <p>
          <EmergencyBadge label={t('emergency.badge')} />
        </p>
      ) : null}
      <ContactActions contact={contact} />
      <DescriptionList items={items} />
      <div className="page-actions">
        <Link to={`/app/contacts/${encodeURIComponent(contact.contactId)}/edit`} className="button">
          {t('edit')}
        </Link>
        <Button
          variant="danger"
          onClick={() => {
            setDeleteOpen(true);
          }}
        >
          {t('delete')}
        </Button>
      </div>
      <p>
        <Link to="/app/contacts">{t('back')}</Link>
      </p>
      <DeleteContactDialog
        open={deleteOpen}
        contactId={contact.contactId}
        version={contact.version}
        name={name}
        primaryPetNames={primaryNames}
        onClose={() => {
          setDeleteOpen(false);
        }}
        onDeleted={() => {
          void navigate('/app/contacts', { replace: true, state: { contactDeleted: true } });
        }}
      />
    </section>
  );
}
