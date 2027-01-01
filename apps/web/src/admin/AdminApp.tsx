// Back-office entry (lazy chunk `admin`) [US-007] [US-065] [US-066] [FR-190] [NFR-022].
import { type StaffRole } from '@truffe-pet-health/shared/api/admin';
import { type ReactElement } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { RequireAuth } from '../auth/RequireAuth.tsx';
import { NotFound } from '../app/NotFound.tsx';
import { AdminGuard } from './AdminGuard.tsx';
import { AdminLayout, canManageUsers, canReadAudit, canReadMetrics } from './AdminLayout.tsx';
import { AiConfigPage } from './AiConfigPage.tsx';
import { AuditLog } from './AuditLog.tsx';
import { FeedbackDetail } from './FeedbackDetail.tsx';
import { FeedbackInbox } from './FeedbackInbox.tsx';
import { MetricsPage } from './metrics/MetricsPage.tsx';
import { RulesDraftEditor } from './RulesDraftEditor.tsx';
import { RulesOverview } from './RulesOverview.tsx';
import { RulesVersionView } from './RulesVersionView.tsx';
import { UserDetail } from './UserDetail.tsx';
import { UserSearch } from './UserSearch.tsx';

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
              {capabilities.rulesCatalog === true ? (
                <>
                  <Route path="rules" element={<RulesOverview />} />
                  <Route path="rules/versions/:version" element={<RulesVersionView />} />
                  <Route path="rules/drafts/:version" element={<RulesDraftEditor />} />
                </>
              ) : null}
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
              {canReadMetrics(roles) ? <Route path="metrics" element={<MetricsPage />} /> : null}
              <Route path="*" element={<NotFound />} />
            </Routes>
          </AdminLayout>
        )}
      </AdminGuard>
    </RequireAuth>
  );
}
