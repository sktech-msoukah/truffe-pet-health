// Exact-email user search [US-065] [FR-191] [NFR-022]: no list, no autocomplete (FR-191).
import { UserSearchRequestSchema } from '@truffe-pet-health/shared/api/admin';
import { useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useSearchUser } from '../api/admin.ts';
import { ApiClientError } from '../api/client.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import { Alert, Button, TextField } from '../components/ui/index.ts';
import { errorText } from '../pages/settings/messages.ts';

export function UserSearch(): ReactElement {
  const { t } = useTranslation(['admin', 'errors']);
  const navigate = useNavigate();
  const search = useSearchUser();
  const [email, setEmail] = useState('');
  const [invalid, setInvalid] = useState(false);

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    const parsed = UserSearchRequestSchema.safeParse({ email });
    setInvalid(!parsed.success);
    if (!parsed.success) return;
    search.mutate(parsed.data, {
      onSuccess: (user) => void navigate(`/admin/users/${encodeURIComponent(user.userId)}`),
    });
  }

  const notFound = search.error instanceof ApiClientError && search.error.status === 404;
  return (
    <section className="page">
      <PageHeading>{t('admin:search.title')}</PageHeading>
      <form noValidate onSubmit={onSubmit} className="form">
        <TextField
          label={t('admin:search.label')}
          hint={t('admin:search.hint')}
          type="email"
          name="email"
          autoComplete="off"
          spellCheck={false}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={invalid ? t('admin:search.invalid') : undefined}
          required
        />
        <Button type="submit" loading={search.isPending} loadingLabel={t('admin:search.searching')}>
          {t('admin:search.submit')}
        </Button>
      </form>
      <div aria-live="polite">
        {notFound ? <Alert tone="info">{t('admin:search.noResult')}</Alert> : null}
        {search.isError && !notFound ? (
          <Alert tone="danger">{errorText(t, search.error)}</Alert>
        ) : null}
      </div>
    </section>
  );
}
