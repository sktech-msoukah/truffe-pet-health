import { type StaffRole } from '@truffe-pet-health/shared/api/admin';
import { type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router';

export const canManageUsers = (roles: readonly StaffRole[]): boolean =>
  roles.includes('support') || roles.includes('admin');
export const canReadAudit = (roles: readonly StaffRole[]): boolean => roles.includes('admin');
export const canEditRules = (roles: readonly StaffRole[]): boolean =>
  roles.includes('rules-editor');

/** Back-office frame with a role-based navigation [US-065] [FR-190] [NFR-022]. */
export function AdminLayout({
  roles,
  children,
}: {
  roles: readonly StaffRole[];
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
          {canEditRules(roles) ? (
            <li>
              <NavLink to="/admin/rules" className="shell-nav__link">
                {t('nav.rules')}
              </NavLink>
            </li>
          ) : null}
        </ul>
      </nav>
      <div className="admin-content">{children}</div>
    </div>
  );
}
