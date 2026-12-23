import type { ReactNode } from 'react';

export interface DataTableColumn<Row> {
  key: string;
  /** Plain text: used for the column header and as the label in the stacked layout. */
  header: string;
  cell: (row: Row) => ReactNode;
  /** Renders the cell as a row header (`<th scope="row">`). */
  rowHeader?: boolean;
}

export interface DataTableProps<Row> {
  caption: ReactNode;
  columns: readonly DataTableColumn<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  /** Shown instead of the body when `rows` is empty. */
  emptyMessage?: ReactNode;
  className?: string;
}

/** DataTable [T009] [US-065] [NFR-022]: captioned table, `scope` headers, stacked cards below 40 rem (320 px safe). */
export function DataTable<Row>({
  caption,
  columns,
  rows,
  rowKey,
  emptyMessage,
  className,
}: DataTableProps<Row>): ReactNode {
  return (
    <div className={['ui-table', className].filter(Boolean).join(' ')}>
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} scope="col">
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && emptyMessage ? (
            <tr>
              <td colSpan={columns.length} className="ui-table__empty">
                {emptyMessage}
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr key={rowKey(row)}>
                {columns.map((column) =>
                  column.rowHeader ? (
                    <th key={column.key} scope="row" data-label={column.header}>
                      {column.cell(row)}
                    </th>
                  ) : (
                    <td key={column.key} data-label={column.header}>
                      {column.cell(row)}
                    </td>
                  ),
                )}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
