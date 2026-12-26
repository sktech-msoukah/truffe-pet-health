// Injectable clock of the documents domain (plan D18): tests set it through the module setter, handlers keep one argument.
let clock: () => Date = () => new Date();

/** Current time of the documents domain. */
export const documentsNow = (): Date => clock();

/** Tests only: pass `undefined` to restore the system clock. */
export const setDocumentsClock = (fn: (() => Date) | undefined): void => {
  clock = fn ?? (() => new Date());
};
