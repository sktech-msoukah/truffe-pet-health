// Pet group assignment of the review [US-048] [FR-132] [FR-136] (CL-14, CL-15, CL-17): each group of proposals is
// assigned to an active pet or to a new pet; a shared target and an unresolved identification mismatch are flagged.
// The change is saved at once through `PATCH /v1/imports/{importId}` (the caller). Pet names are user text.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Select } from '../../components/ui/index.ts';
import type { ImportGroupView, ImportTarget } from '@truffe-pet-health/shared/api/imports';
import '../../styles/imports-review.css';

export interface AssignablePet {
  petId: string;
  name: string;
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** Translated title of a group ("Pet 1 (chip …123)", "Pet 2 (Rex)", "Unassigned pages"). */
export function useGroupTitle(): (
  group: Pick<ImportGroupView, 'groupId' | 'labelParams'>,
) => string {
  const { t } = useTranslation('imports');
  const tt = t as unknown as Translate;
  return (group) => {
    if (group.groupId === 'unassigned') return tt('group.unassigned');
    const p = group.labelParams ?? {};
    const n = p.index ?? Number(group.groupId.slice(1));
    if (p.chipSuffix) return tt('group.label', { n, last3: p.chipSuffix });
    if (p.name) return tt('group.labelName', { n, name: p.name });
    return tt('group.labelPlain', { n });
  };
}

export interface GroupAssignmentProps {
  group: ImportGroupView;
  title: string;
  pets: readonly AssignablePet[];
  onAssign: (groupId: string, assignment: ImportTarget) => void;
  /** Opens the mismatch dialog of this group. */
  onResolve: (groupId: string) => void;
  disabled?: boolean;
}

const NEW_PET = 'new';

export function GroupAssignment({
  group,
  title,
  pets,
  onAssign,
  onResolve,
  disabled = false,
}: GroupAssignmentProps): ReactElement {
  const { t } = useTranslation('imports');
  const assignment = group.assignment;
  const value =
    assignment === undefined ? '' : assignment.kind === 'new_pet' ? NEW_PET : assignment.petId;
  const unresolved = group.mismatch !== undefined && group.mismatch.resolution === undefined;
  return (
    <div className="imports-group">
      <Select
        label={`${t('group.assignLabel')}: ${title}`}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const next = event.target.value;
          if (next === '') return;
          onAssign(
            group.groupId,
            next === NEW_PET ? { kind: 'new_pet' } : { kind: 'pet', petId: next },
          );
        }}
      >
        {value === '' ? <option value="">{t('reviewScreen.unassignedOption')}</option> : null}
        {pets.map((pet) => (
          <option key={pet.petId} value={pet.petId}>
            {pet.name}
          </option>
        ))}
        <option value={NEW_PET}>{t('group.assignNewPet')}</option>
      </Select>
      {assignment?.kind === 'new_pet' ? (
        <p className="imports-group__note">{t('group.newPetNote')}</p>
      ) : null}
      {group.sharedTargetWarning ? <Alert tone="warning">{t('group.sameAsOther')}</Alert> : null}
      {unresolved ? (
        <Alert tone="danger" title={t('mismatch.title')}>
          <p>{t('mismatch.blocking')}</p>
          <Button
            variant="secondary"
            onClick={() => {
              onResolve(group.groupId);
            }}
          >
            {t('reviewScreen.resolve')}
          </Button>
        </Alert>
      ) : null}
    </div>
  );
}
