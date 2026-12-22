// Role management [US-065] [FR-193] [NFR-014] (spec CL-20, CL-19): `PUT /v1/admin/users/{userId}/roles`, admin only.
// Sets the staff groups of the target: the diff with the live Cognito groups is applied with `AdminAddUserToGroup` /
// `AdminRemoveUserFromGroup`, one audit entry per change. Never one's own roles (403 `self_role_change`). Grants take
// effect at the target's next token refresh (`effectiveAfterTokenRefresh`), removals within 60 s (staff guard cache).
import {
  AdminAddUserToGroupCommand,
  AdminRemoveUserFromGroupCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  SetRolesSchema,
  UserIdParamsSchema,
  STAFF_ROLES,
  type SetRoles,
  type StaffRole,
} from '@truffe-pet-health/shared/api/admin';
import { ACCOUNT_LIMITS, ACCOUNT_RATE_SCOPES } from '@truffe-pet-health/shared/account/limits';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { cognitoClient } from '../identity/cognito.ts';
import { writeAudit } from '../platform/audit.ts';
import { ForbiddenError, NotFoundError } from '../platform/errors.ts';
import { ok } from '../platform/http.ts';
import { invalidateStaff, route } from '../platform/middleware/index.ts';
import { loadUser, listStaffRoles } from './user-metadata.ts';

const MAX_REASON = 500;

const userPool = (): string => {
  const value = process.env.USER_POOL_ID;
  if (!value) throw new Error('Missing environment variable USER_POOL_ID');
  return value;
};

/** Diff between the current and the wanted roles, in contract order. */
export const diffRoles = (
  current: readonly StaffRole[],
  wanted: readonly StaffRole[],
): { grant: StaffRole[]; remove: StaffRole[] } => ({
  grant: STAFF_ROLES.filter((r) => wanted.includes(r) && !current.includes(r)),
  remove: STAFF_ROLES.filter((r) => current.includes(r) && !wanted.includes(r)),
});

export const putRoles = route<{ userId: string }, undefined, SetRoles>(
  {
    staff: { roles: ['admin'] },
    schemas: { path: UserIdParamsSchema, body: SetRolesSchema },
    rateLimit: [
      {
        scope: ACCOUNT_RATE_SCOPES.adminWrite,
        key: 'sub',
        ...ACCOUNT_LIMITS.adminWrite,
      },
    ],
  },
  async (req) => {
    const sub = req.path.userId;
    if (sub.toLowerCase() === req.auth.sub.toLowerCase()) {
      throw new ForbiddenError({ details: { reason: 'self_role_change' } });
    }
    const target = await loadUser(sub);
    if (target.metadata.status === 'deleting') throw new NotFoundError();
    const current = await listStaffRoles(target.userId);
    const { grant, remove } = diffRoles(current, req.body.roles);

    for (const role of grant) {
      await cognitoClient.send(
        new AdminAddUserToGroupCommand({
          UserPoolId: userPool(),
          Username: target.userId,
          GroupName: role,
        }),
      );
      await audit(AuditAction.ADMIN_ROLE_GRANTED, role);
    }
    for (const role of remove) {
      await cognitoClient.send(
        new AdminRemoveUserFromGroupCommand({
          UserPoolId: userPool(),
          Username: target.userId,
          GroupName: role,
        }),
      );
      await audit(AuditAction.ADMIN_ROLE_REMOVED, role);
    }
    invalidateStaff(target.userId);

    async function audit(
      action: typeof AuditAction.ADMIN_ROLE_GRANTED | typeof AuditAction.ADMIN_ROLE_REMOVED,
      role: StaffRole,
    ): Promise<void> {
      await writeAudit({
        action,
        actorId: req.auth.sub,
        actorRoles: req.context.staffRoles ?? [],
        targetType: 'user',
        targetId: target.userId,
        correlationId: req.correlationId ?? 'unknown',
        reason: `role=${role}; ${req.body.reason}`.slice(0, MAX_REASON),
        details: { role },
      });
    }

    return ok(
      {
        roles: STAFF_ROLES.filter((r) => req.body.roles.includes(r)),
        effectiveAfterTokenRefresh: grant.length > 0,
      },
      { correlationId: req.correlationId },
    );
  },
);
