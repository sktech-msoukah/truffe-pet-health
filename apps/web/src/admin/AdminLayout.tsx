import { type StaffRole } from '@truffe-pet-health/shared/api/admin';
import { type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router';
import { FeedbackEntry } from '../feedback/FeedbackEntry.tsx';
import type { AdminCapabilities } from './AdminGuard.tsx';

export const canManageUsers = (roles: readonly StaffRole[]): boolean =>
  roles.includes('support') || roles.includes('admin');
export const canReadAudit = (roles: readonly StaffRole[]): boolean => roles.includes('admin');
export const canReadMetrics = (roles: readonly StaffRole[]): boolean =>
  roles.includes('support') || roles.includes('rules-editor') || roles.includes('admin');
export const canEditRules = (roles: readonly StaffRole[]): boolean =>
  roles.includes('rules-editor');

/** Back-office frame with a role-based navigation [US-065] [FR-190] [NFR-022]. */
export function AdminLayout({
  roles,
  capabilities = {},
  children,
}: {
  roles: readonly StaffRole[];
  capabilities?: AdminCapabilities;
  children: ReactNode;
}): ReactElement {
  const { t } = useTranslation('admin');
  return (
    <div className="admin-layout">
      <nav aria-label={t('nav.label')} className="admin-nav">
        <ul className="admin-nav__list">
          {canManageUsers(roles) ? (
            <li>
              <NavLink to="/admin/users" className="shell-nav__link">
                {t('nav.users')}
              </NavLink>
            </li>
          ) : null}
          {canReadAudit(roles) ? (
            <li>
              <NavLink to="/admin/audit" className="shell-nav__link">
                {t('nav.auditLog')}
              </NavLink>
            </li>
          ) : null}
          {capabilities.rulesCatalog === true ? (
            <li>
              <NavLink to="/admin/rules" className="shell-nav__link">
                {t('nav.rules')}
              </NavLink>
            </li>
          ) : null}
          {capabilities.aiConfig === true ? (
            <li>
              <NavLink to="/admin/ai" className="shell-nav__link">
                {t('nav.aiConfig')}
              </NavLink>
            </li>
          ) : null}
          {capabilities.feedbackInbox === true ? (
            <li>
              <NavLink to="/admin/feedback" className="shell-nav__link">
                {t('nav.feedback')}
              </NavLink>
            </li>
          ) : null}
          {canReadMetrics(roles) ? (
            <li>
              <NavLink to="/admin/metrics" className="shell-nav__link">
                {t('nav.metrics')}
              </NavLink>
            </li>
          ) : null}
          <li>
            <FeedbackEntry className="admin-nav__feedback" />
          </li>
        </ul>
      </nav>
      <div className="admin-content">{children}</div>
    </div>
  );
}
