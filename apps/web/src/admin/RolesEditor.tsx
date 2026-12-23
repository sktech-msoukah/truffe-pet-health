// Staff roles editor [US-066] [FR-193] [NFR-022]: admin only, disabled for the caller's own account.
import {
  SetRolesSchema,
  STAFF_ROLES,
  type StaffRole,
  type UserMetadata,
} from '@truffe-pet-health/shared/api/admin';
import { useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useSetUserRoles } from '../api/admin.ts';
import { Alert, Button, Checkbox, TextField } from '../components/ui/index.ts';
import { errorText } from '../pages/settings/messages.ts';

export interface RolesEditorProps {
  user: Pick<UserMetadata, 'userId' | 'roles'>;
  /** Identifier (sub) of the signed-in staff member. */
  selfId: string | undefined;
}

export function RolesEditor({ user, selfId }: RolesEditorProps): ReactElement {
  const { t } = useTranslation(['admin', 'errors']);
  const mutation = useSetUserRoles();
  const [selected, setSelected] = useState<readonly StaffRole[]>(user.roles);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState(false);
  const [saved, setSaved] = useState(false);
  const isSelf = selfId !== undefined && selfId === user.userId;
  const roleLabel = t as unknown as (key: string) => string;

  function toggle(role: StaffRole, on: boolean): void {
    setSaved(false);
    setSelected((current) => (on ? [...current, role] : current.filter((r) => r !== role)));
  }

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    const parsed = SetRolesSchema.safeParse({ roles: selected, reason });
    setReasonError(!parsed.success);
    if (!parsed.success) return;
    mutation.mutate(
      { userId: user.userId, body: parsed.data },
      {
        onSuccess: () => {
          setSaved(true);
          setReason('');
        },
      },
    );
  }

  return (
    <section aria-labelledby="roles-title" className="admin-section">
      <h2 id="roles-title">{t('admin:roles.title')}</h2>
      {isSelf ? <Alert tone="info">{t('admin:roles.self')}</Alert> : null}
      <form noValidate onSubmit={onSubmit} className="form">
        <fieldset disabled={isSelf || mutation.isPending}>
          <legend>{t('admin:roles.legend')}</legend>
          {STAFF_ROLES.map((role) => (
            <Checkbox
              key={role}
              label={roleLabel(`admin:roles.role.${role}`)}
              checked={selected.includes(role)}
              onChange={(event) => toggle(role, event.target.checked)}
            />
          ))}
          <TextField
            label={t('admin:reason.label')}
            hint={t('admin:reason.hint')}
            name="roles-reason"
            autoComplete="off"
            value={reason}
            maxLength={500}
            onChange={(event) => setReason(event.target.value)}
            error={reasonError ? t('admin:reason.required') : undefined}
          />
        </fieldset>
        <p>{t('admin:roles.notice')}</p>
        <Button
          type="submit"
          disabled={isSelf}
          loading={mutation.isPending}
          loadingLabel={t('admin:reason.working')}
        >
          {t('admin:roles.save')}
        </Button>
        <div aria-live="polite">
          {saved ? <Alert tone="success">{t('admin:roles.saved')}</Alert> : null}
          {mutation.isError ? <Alert tone="danger">{errorText(t, mutation.error)}</Alert> : null}
        </div>
      </form>
    </section>
  );
}
