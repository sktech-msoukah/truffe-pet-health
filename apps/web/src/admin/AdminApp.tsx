// Back-office entry (lazy chunk `admin`) [US-007] [US-065] [US-066] [FR-190] [NFR-022].
import { type StaffRole } from '@truffe-pet-health/shared/api/admin';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, Route, Routes } from 'react-router';
import { RequireAuth } from '../auth/RequireAuth.tsx';
import { NotFound } from '../app/NotFound.tsx';
import { PageHeading } from '../app/PageHeading.tsx';
import { AdminGuard } from './AdminGuard.tsx';
import { AdminLayout, canEditRules, canManageUsers, canReadAudit } from './AdminLayout.tsx';
import { AiConfigPage } from './AiConfigPage.tsx';
import { AuditLog } from './AuditLog.tsx';
import { FeedbackDetail } from './FeedbackDetail.tsx';
import { FeedbackInbox } from './FeedbackInbox.tsx';
import { UserDetail } from './UserDetail.tsx';
import { UserSearch } from './UserSearch.tsx';

function RulesPlaceholder(): ReactElement {
  const { t } = useTranslation('admin');
  return (
    <section className="page">
      <PageHeading>{t('rules.title')}</PageHeading>
      <p>{t('rules.empty')}</p>
    </section>
  );
}

function home(roles: readonly StaffRole[]): string {
  if (canManageUsers(roles)) return '/admin/users';
  if (canReadAudit(roles)) return '/admin/audit';
  return '/admin/rules';
}

export function AdminApp(): ReactElement {
  return (
    <RequireAuth>
      <AdminGuard>
        {(roles, capabilities) => (
          <AdminLayout roles={roles} capabilities={capabilities}>
            <Routes>
              <Route index element={<Navigate to={home(roles)} replace />} />
              {canManageUsers(roles) ? (
                <>
                  <Route path="users" element={<UserSearch />} />
                  <Route path="users/:userId" element={<UserDetail roles={roles} />} />
                </>
              ) : null}
              {canReadAudit(roles) ? <Route path="audit" element={<AuditLog />} /> : null}
              {canEditRules(roles) ? <Route path="rules" element={<RulesPlaceholder />} /> : null}
              {capabilities.aiConfig === true ? (
                <Route path="ai" element={<AiConfigPage />} />
              ) : null}
              {capabilities.feedbackInbox === true ? (
                <>
                  <Route path="feedback" element={<FeedbackInbox roles={roles} />} />
                  <Route
                    path="feedback/:userId/:feedbackId"
                    element={<FeedbackDetail roles={roles} />}
                  />
                </>
              ) : null}
              <Route path="*" element={<NotFound />} />
            </Routes>
          </AdminLayout>
        )}
      </AdminGuard>
    </RequireAuth>
  );
}
