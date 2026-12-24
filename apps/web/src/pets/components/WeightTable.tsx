// Weight entries table [US-023] [FR-059] [NFR-022]: captioned, newest first, edit and delete per row.
import { type WeightEntry } from '@truffe-pet-health/shared/api/pets';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, DataTable, type DataTableColumn } from '../../components/ui/index.ts';
import { useUserFormat } from '../../account/useUserFormat.ts';

export interface WeightTableProps {
  petName: string;
  entries: readonly WeightEntry[];
  readOnly: boolean;
  /** Offline: the write actions stay visible but disabled (CL-22). */
  disabled?: boolean;
  onEdit: (entry: WeightEntry) => void;
  onDelete: (entry: WeightEntry) => void;
}

export function WeightTable({
  petName,
  entries,
  readOnly,
  disabled = false,
  onEdit,
  onDelete,
}: WeightTableProps): ReactElement {
  const { t } = useTranslation('pets');
  const format = useUserFormat();
  const kg = (value: number): string => format.formatNumber(value, { maximumFractionDigits: 1 });
  const rows = [...entries].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const columns: DataTableColumn<WeightEntry>[] = [
    {
      key: 'date',
      header: t('weight.table.date'),
      rowHeader: true,
      cell: (e) => format.formatDate(e.date),
    },
    {
      key: 'weight',
      header: t('weight.table.weight'),
      cell: (e) => t('weight.value', { value: kg(e.kg) }),
    },
    { key: 'note', header: t('weight.table.note'), cell: (e) => e.note ?? '' },
  ];
  if (!readOnly) {
    columns.push({
      key: 'actions',
      header: t('weight.table.actions'),
      cell: (e) => (
        <>
          <Button
            variant="ghost"
            disabled={disabled}
            onClick={() => {
              onEdit(e);
            }}
          >
            {t('weight.form.editTitle')}{' '}
            <span className="visually-hidden">{format.formatDate(e.date)}</span>
          </Button>
          <Button
            variant="ghost"
            disabled={disabled}
            onClick={() => {
              onDelete(e);
            }}
          >
            {t('weight.deleteConfirm.confirm')}{' '}
            <span className="visually-hidden">{format.formatDate(e.date)}</span>
          </Button>
        </>
      ),
    });
  }
  return (
    <DataTable
      caption={t('weight.table.caption', { name: petName })}
      columns={columns}
      rows={rows}
      rowKey={(e) => e.weightId}
    />
  );
}
