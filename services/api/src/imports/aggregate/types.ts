// Types of the pure aggregation pipeline of 007 (D10) [FR-127] [FR-128] [FR-129] [FR-130] [FR-131] [FR-132] [FR-135].
import type {
  Confidence,
  FieldStatus,
  ItemKind,
  PageDocType,
} from '@truffe-pet-health/shared/imports/extraction';
import type { VetMatchContact } from '@truffe-pet-health/shared/contacts/match';

/** Normalised box [x0, y0, x1, y1] (CL-11). */
export type Box = [number, number, number, number];

/** Where a value was read (CL-11). `page` is the 1-based page of the file. */
export interface Source {
  fileId: string;
  page: number;
  box?: Box;
}

/** One validated page result handed to the aggregation (the worker passes the `done` pages only). */
export interface PageInput {
  fileId: string;
  /** Position of the file in the import (0-based): the deterministic order of files. */
  fileOrder: number;
  /** 1-based page number in the file. */
  page: number;
  /** Raw stored extraction; re-validated against the CL-09 schema. */
  extraction: unknown;
}

/** A field after validation and normalisation (CL-12, CL-13). */
export interface FieldValue {
  status: FieldStatus;
  value?: string;
  confidence?: Confidence;
  box?: Box;
}

/** An item of a page with its location. */
export interface PageItem {
  fileId: string;
  fileOrder: number;
  page: number;
  docType: PageDocType;
  kind: ItemKind;
  fields: Record<string, FieldValue>;
}

/** A field of a proposal (data-model 007 section 2.4). */
export interface ProposalField {
  status: FieldStatus;
  value?: string;
  confidence?: Confidence;
  /** At most 5 sources (T002). */
  sources: Source[];
  requiresAck: boolean;
}

export interface DuplicateOf {
  recordId: string;
  category: string;
  date: string;
}

export interface VetMatchInfo {
  kind: 'match' | 'candidates' | 'none';
  contactIds: string[];
  chosenContactId?: string;
  createContact: boolean;
  names: { vetName?: string; clinicName?: string };
}

export interface Proposal {
  proposalId: string;
  groupId: string;
  recordType: ItemKind;
  fields: Record<string, ProposalField>;
  duplicateOf?: DuplicateOf;
  duplicateAction?: 'skip' | 'add' | 'merge';
  vetMatch?: VetMatchInfo;
  decision: 'undecided';
  acknowledged: string[];
  edited: Record<string, never>;
  version: 1;
}

/** Existing pet of the caller, looked up by identification number (AP-09). */
export interface MatchPet {
  petId: string;
  name: string;
}

export interface TargetPet {
  petId: string;
  name: string;
  /** Normalised identification number of the target, when it has one. */
  normalisedNumber?: string;
}

/** A record of the candidate pet, for duplicate detection (CL-21, LSI2 `REC#<category>#<date>`). */
export interface DuplicateCandidate {
  recordId: string;
  category: string;
  date: string;
  product?: string;
  batch?: string;
}

export interface AggregateContext {
  /** Injected clock (CL-13 pivot). */
  now: Date;
  /** Owner id: seed of the deterministic proposal ids. */
  sub: string;
  importId: string;
  /** Pet the import targets, when any. */
  targetPet?: TargetPet;
  /** Active pets of the caller by normalised identification number. */
  petsByNumber?: ReadonlyMap<string, MatchPet>;
  /** Existing records of candidate pets (the target and the matched pets), by pet id. */
  recordsByPet?: ReadonlyMap<string, readonly DuplicateCandidate[]>;
  /** The caller's contacts (006). */
  contacts?: readonly VetMatchContact[];
}

export type MismatchOption = 'assign_other' | 'new_pet' | 'confirm_correction';

export interface PetMatch {
  /** Active pet found by the group's number (proposed). */
  matchedPet?: MatchPet;
  /** Pet the group is assigned to without a user choice (the target, or none). */
  assignedPetId?: string;
  /** Pet used for duplicate detection: the assigned pet, else the matched pet. */
  effectivePetId?: string;
  /** The user must assign the group before confirm (CL-14). */
  needsAssignment: boolean;
  /** Blocking mismatch (CL-15). */
  mismatch?: {
    targetPetId: string;
    extractedNumber: string;
    options: MismatchOption[];
    /** Offered as "Assign to <name>". */
    assignTo?: MatchPet;
  };
}

export interface Group {
  groupId: string;
  identity: 'number' | 'name' | 'unassigned';
  /** Normalised identification number. */
  identificationNumber?: string;
  name?: string;
  petMatch: PetMatch;
}

export interface PageRef {
  fileId: string;
  page: number;
}

export interface AggregateResult {
  groups: Group[];
  proposals: Proposal[];
  /** Pages the validation refused (the worker marks them `ai_invalid_output`). */
  invalidPages: PageRef[];
  /** Pages whose proposals did not fit (200 cap or 6 KB cap): `ai_invalid_output`, import `partially_completed`. */
  overflowPages: PageRef[];
}
