// Vets list [US-058] [FR-174] [FR-175] [NFR-022] (CL-15): emergency clinics first, then name order; loading, error,
// empty ("No vets saved" + "Add a vet") and populated states. The DISC-1 footer comes from the app layout.
import { useMemo, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useContacts } from '../api/contacts.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import { Alert, Button, Skeleton } from '../components/ui/index.ts';
import { ContactCard } from './components/ContactCard.tsx';
import { sortContacts } from './components/contact-utils.ts';
import '../styles/contacts.css';

export function ContactsPage(): ReactElement {
  const { t, i18n } = useTranslation('contacts');
  const query = useContacts();
  const location = useLocation();
  const deleted = (location.state as { contactDeleted?: unknown } | null)?.contactDeleted === true;
  const items = useMemo(
    () => sortContacts(query.data?.items ?? [], i18n.language),
    [query.data, i18n.language],
  );

  let body: ReactElement;
  if (query.isPending) {
    body = <Skeleton size="list" label={t('loading')} />;
  } else if (query.isError) {
    body = (
      <Alert tone="danger">
        <p>{t('error')}</p>
        <Button
          variant="secondary"
          onClick={() => {
            void query.refetch();
          }}
        >
          {t('retry')}
        </Button>
      </Alert>
    );
  } else if (items.length === 0) {
    body = (
      <div className="contacts-empty">
        <h2>{t('empty.title')}</h2>
        <p>{t('empty.body')}</p>
        <Link to="/app/contacts/new" className="button">
          {t('empty.cta')}
        </Link>
      </div>
    );
  } else {
    body = (
      <>
        <p role="status" className="contacts-count">
          {t('count', { count: items.length })}
        </p>
        <ul className="contacts-list">
          {items.map((contact) => (
            <li key={contact.contactId}>
              <ContactCard contact={contact} />
            </li>
          ))}
        </ul>
      </>
    );
  }

  return (
    <section className="page contacts-page">
      <PageHeading>{t('title')}</PageHeading>
      <div role="status">
        {deleted ? <Alert tone="success">{t('deleteDialog.success')}</Alert> : null}
      </div>
      <p>{t('intro')}</p>
      {items.length > 0 ? (
        <div className="page-actions">
          <Link to="/app/contacts/new" className="button">
            {t('add')}
          </Link>
        </div>
      ) : null}
      {body}
    </section>
  );
}
