// Back-office guard [US-007] [FR-014] [FR-190] [NFR-022]: no staff role -> NotFound (the area
// does not exist for others), staff without TOTP -> guidance, else the server decides (GET /v1/admin/me).
import { type AdminMeSchema, type StaffRole } from '@truffe-pet-health/shared/api/admin';
import { type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { z } from 'zod';
import { useAdminMe } from '../api/admin.ts';
import { ApiClientError } from '../api/client.ts';
import { useSession } from '../api/queries.ts';
import { NotFound } from '../app/NotFound.tsx';
import { Alert, Button } from '../components/ui/index.ts';
import { MfaRequired } from './MfaRequired.tsx';

export type AdminCapabilities = NonNullable<z.infer<typeof AdminMeSchema>['capabilities']>;

export interface AdminGuardProps {
  children: (roles: readonly StaffRole[], capabilities: AdminCapabilities) => ReactNode;
}

function Failure({ retry }: { retry: () => void }): ReactElement {
  const { t } = useTranslation(['admin', 'errors']);
  return (
    <section className="page">
      <Alert tone="danger">{t('admin:states.error')}</Alert>
      <p>
        <Button variant="secondary" onClick={retry}>
          {t('admin:states.retry')}
        </Button>
      </p>
    </section>
  );
}

export function AdminGuard({ children }: AdminGuardProps): ReactElement {
  const { t } = useTranslation('admin');
  const session = useSession();
  const staffRoles = session.data?.staffRoles ?? [];
  const needsMfa = staffRoles.length > 0 && session.data?.mfaEnabled === false;
  const me = useAdminMe(staffRoles.length > 0 && !needsMfa);

  if (session.isPending) return <p role="status">{t('states.loading')}</p>;
  if (session.isError) {
    return <Failure retry={() => void session.refetch()} />;
  }
  if (staffRoles.length === 0) return <NotFound />;
  if (needsMfa) return <MfaRequired />;
  if (me.isPending) return <p role="status">{t('states.loading')}</p>;
  if (me.isError) {
    if (
      me.error instanceof ApiClientError &&
      (me.error.status === 404 || me.error.status === 403)
    ) {
      return <NotFound />;
    }
    return <Failure retry={() => void me.refetch()} />;
  }
  // `useAdminMe` types the answer as `{ roles }`; the parsed body also carries `capabilities` (008).
  const capabilities = (me.data as z.infer<typeof AdminMeSchema>).capabilities ?? {};
  return <>{children(me.data.roles, capabilities)}</>;
}
