// Test helpers of the 007 web screens T023: ids and view builders.
export const IMP = '01JIIIIIIIIIIIIIIIIIIIIIII';
export const FILE1 = '01JFFFFFFFFFFFFFFFFFFFFF01';
export const FILE2 = '01JFFFFFFFFFFFFFFFFFFFFF02';
export const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ';

export function importView(
  status: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    importId: IMP,
    status,
    target: { kind: 'pet', petId: PET },
    files: [
      { fileId: FILE1, index: 0, source: 'upload', status: 'done', pages: 2 },
      { fileId: FILE2, index: 1, source: 'upload', status: 'processing' },
    ],
    fileCount: 2,
    keepOriginals: false,
    createdAt: '2026-12-01T10:00:00Z',
    version: 3,
    ...extra,
  };
}
