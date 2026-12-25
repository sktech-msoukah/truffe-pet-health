import { type FormContext, type Errors, type FormValues } from './form-model.ts';

/** Props shared by the field groups of the record forms. */
export interface SectionProps {
  values: FormValues;
  errors: Errors;
  change: (patch: Partial<FormValues>) => void;
  ctx: FormContext;
  /** Edit mode: creation-only parts are not offered. */
  editing: boolean;
}
