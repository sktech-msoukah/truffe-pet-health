// Review screen of the AI import [US-047] [US-048] [FR-130] [FR-132] [FR-136] [FR-137] [FR-138] [FR-139] [FR-140]
// [FR-141] [FR-142] [FR-143] [FR-144] [FR-145] [FR-214] [NFR-022] (CL-17 to CL-24), `/app/imports/:importId/review`.
// - Source page (006 `PageImage` + `ZoomControls`, page navigation over all files, SVG highlight of the selected field)
//   and the proposals side by side from 1,024 px (`SplitView`), stacked with a tab list below.
// - Everything is saved at once (800 ms debounce for edits) through `useProposalAutosave` and `PATCH /v1/imports/{id}`;
//   nothing is kept in browser storage and the page addresses stay in the query cache only. Nothing reaches the pet
//   records before the confirmation (DISC-3), which is posted until the server answers 200.
// - Keyboard: arrow keys move between fields, Enter edits, Space toggles "Checked", `+` `-` `0` zoom, PageUp/PageDown.
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { ApiClientError } from '../../api/client.ts';
import { useContacts } from '../../api/contacts.ts';
import { useActivePets } from '../../api/pets.ts';
import { PageHeading } from '../../app/PageHeading.tsx';
import { PageImage } from '../../documents/components/PageImage.tsx';
import { ConflictDialog } from '../../records/components/ConflictDialog.tsx';
import {
  Alert,
  Button,
  Dialog,
  Skeleton,
  SplitView,
  ZOOM_STEPS,
  ZoomControls,
  zoomClass,
  type SplitViewPane,
  type ZoomStep,
} from '../../components/ui/index.ts';
import {
  ConfirmStillRunningError,
  type ConfirmResult,
  type ImportReview,
  type ProposalPatch,
  type ProposalView,
} from './api.ts';
import type { SourceRef } from '@truffe-pet-health/shared/api/imports';
import { ConfirmFooter, type ConfirmError } from './ConfirmFooter.tsx';
import { GroupAssignment, useGroupTitle } from './GroupAssignment.tsx';
import {
  refreshImportPageUrls,
  useAcceptRemaining,
  useConfirmImport,
  useDiscardImport,
  useFilePageUrls,
  useImportReview,
  usePatchImport,
  useProposalAutosave,
} from './hooks.ts';
import { MismatchDialog, type MismatchResolution } from './MismatchDialog.tsx';
import { PageHighlight } from './PageHighlight.tsx';
import { ProposalCard } from './ProposalCard.tsx';
import {
  fileNumberOf,
  groupIdsOf,
  isReviewable,
  orderedPages,
  proposalsOfGroup,
  readOnlyReasonOf,
  samePage,
} from './reviewHelpers.ts';
import '../../styles/imports-review.css';

type Translate = (key: string, options?: Record<string, unknown>) => string;

interface Selection {
  key: string;
  source: SourceRef;
}

/** Normalises a patch (edits and decision only) for the conflict dialog: `field -> value`. */
function conflictFields(
  mine: ProposalPatch,
  current: Record<string, unknown> | undefined,
): { mine: Record<string, unknown>; current: Record<string, unknown> } {
  const fields = (current?.fields ?? {}) as Record<string, { value?: string } | undefined>;
  const outMine: Record<string, unknown> = {};
  const outCurrent: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(mine.edits ?? {})) {
    outMine[name] = value;
    outCurrent[name] = fields[name]?.value;
  }
  if (mine.decision) {
    outMine.decision = mine.decision;
    outCurrent.decision = current?.decision;
  }
  if (mine.duplicateAction) {
    outMine.duplicateAction = mine.duplicateAction;
    outCurrent.duplicateAction = current?.duplicateAction;
  }
  return { mine: outMine, current: outCurrent };
}

function confirmErrorOf(error: unknown): ConfirmError {
  if (error instanceof ApiClientError) {
    const limit = error.details?.limit;
    if (error.code === 'LIMIT_REACHED' && limit === 'storage_quota') return 'storage';
    if (error.status === 404) return 'petMissing';
    // R-27: the target pet is archived, deleted or missing (409 RESOURCE_READ_ONLY, reason pet_not_active) [FR-142].
    if (error.code === 'RESOURCE_READ_ONLY' && error.details?.reason === 'pet_not_active')
      return 'petMissing';
  }
  return 'failed';
}

function affectedGroupOf(error: unknown): string | undefined {
  const id = error instanceof ApiClientError ? error.details?.groupId : undefined;
  return typeof id === 'string' ? id : undefined;
}

export function ReviewScreen(): ReactElement {
  const { t, i18n } = useTranslation(['imports', 'documents']);
  const tt = t as unknown as Translate;
  const format = useUserFormat();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const params = useParams();
  const importId = params.importId;
  const groupTitle = useGroupTitle();

  const reviewQuery = useImportReview(importId);
  const review: ImportReview | undefined = reviewQuery.data;
  const pets = useActivePets();
  const contacts = useContacts({ enabled: review !== undefined });
  const autosave = useProposalAutosave(importId ?? '');
  const patchImport = usePatchImport();
  const acceptRemaining = useAcceptRemaining();
  const confirm = useConfirmImport();

  const [pane, setPane] = useState<SplitViewPane>('proposals');
  const [zoom, setZoom] = useState<ZoomStep>(100);
  const [pageIndex, setPageIndex] = useState(0);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [activeRow, setActiveRow] = useState<string | null>(null);
  const [mismatchGroup, setMismatchGroup] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const [confirmError, setConfirmError] = useState<ConfirmError | undefined>(undefined);
  const [affectedGroup, setAffectedGroup] = useState<string | null>(null);
  const [progress, setProgress] = useState<ConfirmResult['progress']>(undefined);
  const [result, setResult] = useState<ConfirmResult | null>(null);
  const [savedVisible, setSavedVisible] = useState(false);
  const proposalsRef = useRef<HTMLDivElement>(null);
  const backToField = useRef<string | null>(null);
  const doneRef = useRef<HTMLDivElement>(null);

  // "Saved" shows once a burst of saves ended without error (state adjusted while rendering, not in an effect).
  const [prevSaving, setPrevSaving] = useState(false);
  if (autosave.saving !== prevSaving) {
    setPrevSaving(autosave.saving);
    setSavedVisible(!autosave.saving && autosave.error === null);
  }

  useEffect(() => {
    if (result) doneRef.current?.focus();
  }, [result]);

  // After a "pet not active" refusal, the group to reassign is scrolled into view and focused.
  useEffect(() => {
    if (affectedGroup === null || !review) return;
    const section = [
      ...(proposalsRef.current?.querySelectorAll<HTMLElement>('[data-group-id]') ?? []),
    ].find((el) => el.dataset.groupId === affectedGroup);
    if (section) {
      section.scrollIntoView?.({ block: 'center' });
      section.focus();
    }
  }, [affectedGroup, review]);

  const pages = useMemo(() => (review ? orderedPages(review) : []), [review]);
  const current = pages[Math.min(pageIndex, Math.max(pages.length - 1, 0))];
  const urls = useFilePageUrls(importId, current?.fileId, { enabled: review !== undefined });
  const urlPage = urls.data?.pages.find((p) => p.page === current?.page);
  const filePages = current ? pages.filter((p) => p.fileId === current.fileId).length : 0;

  const contactNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of contacts.data?.items ?? [])
      map.set(c.contactId, c.clinicName ?? c.vetName ?? c.contactId);
    return map;
  }, [contacts.data]);

  const petNames = useMemo(
    () => new Map((pets.data?.items ?? []).map((p) => [p.petId, p.name])),
    [pets.data],
  );

  // ---- states without a review ------------------------------------------------------------------------------
  if (importId === undefined) return <ReviewMessage tone="danger" text={t('error')} />;
  if (reviewQuery.isPending) {
    return (
      <section className="page imports-review">
        <PageHeading>{t('review.title')}</PageHeading>
        <Skeleton size="card" label={t('loading')} />
      </section>
    );
  }
  if (reviewQuery.isError || !review) {
    const gone = reviewQuery.error instanceof ApiClientError && reviewQuery.error.status === 404;
    return (
      <section className="page imports-review">
        <PageHeading>{t('review.title')}</PageHeading>
        <Alert tone="danger">{gone ? t('review.expiredNote') : t('error')}</Alert>
        <p className="page-actions">
          {gone ? null : (
            <Button
              variant="secondary"
              onClick={() => {
                void reviewQuery.refetch();
              }}
            >
              {t('retryLoad')}
            </Button>
          )}
          <Link to="/app/imports" className="button">
            {t('actions.backToList')}
          </Link>
        </p>
      </section>
    );
  }

  if (result) {
    return (
      <section className="page imports-review">
        <PageHeading>{t('review.title')}</PageHeading>
        <div ref={doneRef} tabIndex={-1}>
          <Alert tone="success">{t('confirm.success')}</Alert>
          {result.skippedContacts ? <p>{t('confirm.skippedContact')}</p> : null}
        </div>
        <p className="page-actions">
          {result.reminderProposals ? (
            <Link to={`/app/imports/${importId}/reminders`} className="button">
              {t('detail.reminders')}
            </Link>
          ) : null}
          <Link to="/app/imports" className="button button--secondary">
            {t('actions.backToList')}
          </Link>
        </p>
      </section>
    );
  }

  const view = review.import;
  if (!isReviewable(view.status)) {
    return (
      <section className="page imports-review">
        <PageHeading>{t('review.title')}</PageHeading>
        <Alert tone={view.status === 'confirmed' ? 'success' : 'info'}>
          {view.status === 'confirmed' ? t('detail.confirmedNote') : t('review.notReviewable')}
        </Alert>
        <p className="page-actions">
          <Link to={`/app/imports/${importId}`} className="button">
            {t('reviewScreen.statusLink')}
          </Link>
          <Link to="/app/imports" className="button button--secondary">
            {t('actions.backToList')}
          </Link>
        </p>
      </section>
    );
  }

  // R-15: every page was read but nothing usable was found: an empty state, no confirm button.
  if (review.proposals.length === 0) return <EmptyReview view={view} />;

  // ---- derived data ------------------------------------------------------------------------------------------
  const { summary } = review;
  const groups = view.groups ?? [];
  const groupIds = groupIdsOf(review);
  const firstRowKey = (() => {
    for (const id of groupIds)
      for (const p of proposalsOfGroup(review, id)) {
        const name = Object.keys(p.fields)[0];
        if (name) return `${p.proposalId}:${name}`;
      }
    return null;
  })();
  const activeRowKey = activeRow ?? firstRowKey;
  const fileNo = (fileId: string): number => fileNumberOf(view, fileId);
  const groupsBlocked = groups.some((g) => g.assignment === undefined && g.proposalCount > 0);
  const mismatchBlocked = groups.some(
    (g) => g.mismatch !== undefined && g.mismatch.resolution === undefined,
  );
  const target = view.target;
  const targetName =
    target.kind === 'pet'
      ? petNames.get(target.petId)
      : (() => {
          const assigned = groups.find((g) => g.assignment?.kind === 'pet')?.assignment;
          return assigned?.kind === 'pet' ? petNames.get(assigned.petId) : undefined;
        })();
  const saveLabel =
    target.kind === 'new_pet' && !targetName
      ? t('confirm.saveNewPet')
      : targetName
        ? t('confirm.save', { name: targetName })
        : t('confirm.saveGeneric');

  const autosaveReason = autosave.error ? readOnlyReasonOf(autosave.error.error) : undefined;
  const autosaveStatus: 'idle' | 'saving' | 'saved' =
    autosave.saving || patchImport.isPending ? 'saving' : savedVisible ? 'saved' : 'idle';

  const selectedOnPage =
    selection && current && samePage(selection.source, current) ? selection.source : undefined;
  const selectedBox = selectedOnPage?.box;

  // ---- actions -----------------------------------------------------------------------------------------------
  function onPatch(proposal: ProposalView, patch: ProposalPatch, immediate: boolean): void {
    autosave.clearError();
    autosave.save(proposal.proposalId, proposal.version, patch);
    if (immediate) void autosave.flush(proposal.proposalId);
    if (patch.decision && patch.decision !== 'undecided') {
      const left =
        proposal.decision === 'undecided' ? Math.max(summary.undecided - 1, 0) : summary.undecided;
      setAnnounce(
        tt('review.announceDecided', {
          decision: tt(`decision.${patch.decision}`),
          count: left,
        }),
      );
    } else {
      setAnnounce('');
    }
  }

  function showSource(key: string, source: SourceRef): void {
    const index = pages.findIndex((p) => samePage(p, source));
    if (index >= 0) setPageIndex(index);
    setSelection({ key, source });
    backToField.current = key;
    setPane('document');
  }

  function goBackToField(): void {
    setPane('proposals');
    const key = backToField.current;
    if (!key) return;
    window.setTimeout(() => {
      const row = [
        ...(proposalsRef.current?.querySelectorAll<HTMLElement>('[data-roving-row]') ?? []),
      ].find(
        (el) =>
          `${el.closest<HTMLElement>('[data-proposal-id]')?.dataset.proposalId ?? ''}:${el.dataset.field ?? ''}` ===
          key,
      );
      row?.focus();
    }, 0);
  }

  function goToPage(index: number): void {
    if (pages.length === 0) return;
    setPageIndex(Math.min(Math.max(index, 0), pages.length - 1));
  }

  function stepZoom(direction: 1 | -1): void {
    const index = ZOOM_STEPS.indexOf(zoom) + direction;
    const next = ZOOM_STEPS[Math.min(Math.max(index, 0), ZOOM_STEPS.length - 1)];
    if (next !== undefined) setZoom(next);
  }

  function onDocumentKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    switch (event.key) {
      case '+':
      case '=':
        event.preventDefault();
        stepZoom(1);
        break;
      case '-':
      case '_':
        event.preventDefault();
        stepZoom(-1);
        break;
      case '0':
        event.preventDefault();
        setZoom(100);
        break;
      case 'PageDown':
        event.preventDefault();
        goToPage(pageIndex + 1);
        break;
      case 'PageUp':
        event.preventDefault();
        goToPage(pageIndex - 1);
        break;
      default:
        break;
    }
  }

  function onRowsKeyDown(event: KeyboardEvent<HTMLElement>): void {
    const target = event.target as HTMLElement;
    if (!target.matches('[data-roving-row]')) return;
    const rows = [
      ...(proposalsRef.current?.querySelectorAll<HTMLElement>('[data-roving-row]') ?? []),
    ];
    const index = rows.indexOf(target);
    let next: HTMLElement | undefined;
    if (event.key === 'ArrowDown') next = rows[Math.min(index + 1, rows.length - 1)];
    else if (event.key === 'ArrowUp') next = rows[Math.max(index - 1, 0)];
    else if (event.key === 'Home') next = rows[0];
    else if (event.key === 'End') next = rows[rows.length - 1];
    if (next) {
      event.preventDefault();
      next.focus();
    }
  }

  function assign(
    groupId: string,
    assignment: { kind: 'pet'; petId: string } | { kind: 'new_pet' },
  ): void {
    if (!importId) return;
    patchImport.mutate({
      importId,
      version: view.version,
      patch: { groups: [{ groupId, assignment }] },
    });
  }

  function resolveMismatch(resolution: MismatchResolution): void {
    if (!importId || mismatchGroup === null) return;
    patchImport.mutate(
      {
        importId,
        version: view.version,
        patch: { groups: [{ groupId: mismatchGroup, resolution }] },
      },
      {
        onSuccess: () => {
          setMismatchGroup(null);
        },
      },
    );
  }

  function setKeepOriginals(keep: boolean): void {
    if (!importId) return;
    patchImport.mutate({ importId, version: view.version, patch: { keepOriginals: keep } });
  }

  async function doConfirm(keepOriginals: boolean): Promise<void> {
    if (!importId) return;
    setConfirmError(undefined);
    setAffectedGroup(null);
    setProgress(undefined);
    await autosave.flush();
    try {
      const done = await confirm.mutateAsync({
        importId,
        body: { disc3: true, keepOriginals },
        onProgress: (r) => {
          setProgress(r.progress);
        },
      });
      setResult(done);
    } catch (error) {
      if (error instanceof ConfirmStillRunningError) {
        void navigate(`/app/imports/${importId}`);
        return;
      }
      const kind = confirmErrorOf(error);
      setConfirmError(kind);
      if (kind === 'petMissing') {
        // The server may have aborted back to ready_for_review: reload so editing is possible again.
        void reviewQuery.refetch();
        setAffectedGroup(affectedGroupOf(error) ?? null);
      }
    }
  }

  const mismatch = groups.find((g) => g.groupId === mismatchGroup);
  const conflict = autosave.conflict;
  const flat = conflict ? conflictFields(conflict.mine, conflict.current) : undefined;
  const mismatchTarget =
    mismatch?.assignment?.kind === 'pet'
      ? (petNames.get(mismatch.assignment.petId) ?? '')
      : mismatch
        ? groupTitle(mismatch)
        : '';

  const documentPane = (
    // The keys are scoped to the document pane (WCAG 2.1.4): they work while the focus is inside it.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      className="imports-doc"
      role="group"
      aria-label={t('review.tabDocument')}
      onKeyDown={onDocumentKeyDown}
    >
      <Button variant="ghost" className="imports-doc__back" onClick={goBackToField}>
        {t('review.backToField')}
      </Button>
      <ZoomControls
        zoom={zoom}
        onZoomChange={setZoom}
        groupLabel={t('documents:zoom.label')}
        zoomInLabel={t('documents:zoom.in')}
        zoomOutLabel={t('documents:zoom.out')}
        resetLabel={t('documents:zoom.reset')}
        levelText={format.formatNumber(zoom / 100, { style: 'percent' })}
        keyHint={t('documents:zoom.shortcutHint')}
      />
      {pages.length === 0 || !current ? (
        <Alert tone="info">{t('reviewScreen.noPages')}</Alert>
      ) : (
        <>
          <div className="imports-doc__pages">
            <Button
              variant="secondary"
              disabled={pageIndex <= 0}
              onClick={() => {
                goToPage(pageIndex - 1);
              }}
            >
              {t('review.previousPage')}
            </Button>
            <span role="status" aria-live="polite" className="imports-doc__page-text">
              {t('review.page', {
                file: current.fileNumber,
                page: current.page,
                total: filePages,
              })}
            </span>
            <Button
              variant="secondary"
              disabled={pageIndex >= pages.length - 1}
              onClick={() => {
                goToPage(pageIndex + 1);
              }}
            >
              {t('review.nextPage')}
            </Button>
          </div>
          {/* A scrollable region must be focusable (WCAG 2.1.1) so the keys and the arrows reach it. */}
          <div
            className="imports-doc__frame"
            role="region"
            aria-label={t('review.document')}
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
          >
            {urls.isPending ? (
              <Skeleton size="card" label={t('loading')} />
            ) : urls.isError || !urlPage ? (
              <div className="imports-doc__error">
                <Alert tone="danger">{t('review.pageLoadFailed')}</Alert>
                <Button
                  variant="secondary"
                  onClick={() => {
                    void urls.refetch();
                  }}
                >
                  {t('retryLoad')}
                </Button>
              </div>
            ) : (
              <div className={zoomClass(zoom)}>
                <div className="imports-doc__page">
                  <PageImage
                    key={`${current.fileId}-${String(current.page)}`}
                    url={urlPage.url}
                    width={urlPage.width ?? current.width ?? 600}
                    height={urlPage.height ?? current.height ?? 800}
                    alt={t('review.page', {
                      file: current.fileNumber,
                      page: current.page,
                      total: filePages,
                    })}
                    onExpired={() => {
                      void refreshImportPageUrls(queryClient, importId, current.fileId);
                    }}
                  />
                  {selectedOnPage ? <PageHighlight box={selectedBox} /> : null}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );

  const proposalsPane = (
    <div className="imports-proposals">
      <p className="imports-proposals__hint">{t('reviewScreen.keyHint')}</p>
      {/* Arrow keys move between the fields (roving focus); the handler only reacts to the rows themselves. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        ref={proposalsRef}
        role="group"
        aria-label={t('reviewScreen.proposalList')}
        onKeyDown={onRowsKeyDown}
      >
        {groupIds.map((groupId) => {
          const group = groups.find((g) => g.groupId === groupId);
          const proposals = proposalsOfGroup(review, groupId);
          if (!group && proposals.length === 0) return null;
          const title = group ? groupTitle(group) : groupTitle({ groupId });
          return (
            <section
              key={groupId}
              className="imports-review__group"
              aria-label={title}
              data-group-id={groupId}
              tabIndex={-1}
            >
              <h2 className="imports-review__group-title">{title}</h2>
              {group ? (
                <GroupAssignment
                  group={group}
                  title={title}
                  pets={(pets.data?.items ?? []).map((p) => ({ petId: p.petId, name: p.name }))}
                  disabled={patchImport.isPending}
                  onAssign={assign}
                  onResolve={setMismatchGroup}
                />
              ) : null}
              {proposals.map((proposal) => (
                <div key={proposal.proposalId} data-proposal-id={proposal.proposalId}>
                  <ProposalCard
                    proposal={proposal}
                    fileNumberOf={fileNo}
                    contactName={(id) => contactNames.get(id)}
                    activeRowKey={activeRowKey}
                    onRowFocus={setActiveRow}
                    selectedKey={selection?.key ?? null}
                    onShowSource={showSource}
                    onPatch={onPatch}
                    disabled={acceptRemaining.isPending}
                    importId={importId}
                  />
                </div>
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );

  return (
    <section className="page imports-review">
      <PageHeading>{t('review.title')}</PageHeading>
      <p className="imports-review__intro">{t('review.intro')}</p>
      <p className="visually-hidden" role="status" aria-live="polite">
        {announce}
      </p>
      {autosaveReason ? <Alert tone="danger">{t(`readOnly.${autosaveReason}`)}</Alert> : null}
      {patchImport.isError ? <Alert tone="danger">{t('saveFailed')}</Alert> : null}
      {acceptRemaining.isError ? <Alert tone="danger">{t('saveFailed')}</Alert> : null}

      <SplitView
        document={documentPane}
        proposals={proposalsPane}
        documentLabel={t('review.tabDocument')}
        proposalsLabel={t('review.tabProposals')}
        tabListLabel={t('review.tabs')}
        pane={pane}
        onPaneChange={setPane}
      />

      <ConfirmFooter
        saveLabel={saveLabel}
        undecided={summary.undecided}
        canConfirm={summary.canConfirm}
        groupsBlocked={groupsBlocked}
        mismatchBlocked={mismatchBlocked}
        canAcceptAll={summary.canAcceptAllRemaining}
        acceptingAll={acceptRemaining.isPending}
        onAcceptAll={() => {
          acceptRemaining.mutate({ importId, version: view.version });
        }}
        keepOriginals={view.keepOriginals}
        onKeepOriginalsChange={setKeepOriginals}
        confirming={confirm.isPending}
        progress={progress}
        error={confirmError}
        onSaveWithoutOriginals={() => {
          setKeepOriginals(false);
          void doConfirm(false);
        }}
        onConfirm={() => {
          void doConfirm(view.keepOriginals);
        }}
        autosave={autosaveStatus}
        autosaveFailed={autosave.error !== null && autosaveReason === undefined}
      />

      <MismatchDialog
        open={mismatch?.mismatch !== undefined && mismatchGroup !== null}
        targetName={mismatchTarget}
        otherName={
          mismatch?.mismatch?.otherPetId ? petNames.get(mismatch.mismatch.otherPetId) : undefined
        }
        targetSuffix={mismatch?.mismatch?.targetNumberSuffix ?? ''}
        documentSuffix={mismatch?.mismatch?.documentNumberSuffix ?? ''}
        busy={patchImport.isPending}
        onResolve={resolveMismatch}
        onClose={() => {
          setMismatchGroup(null);
        }}
      />

      {conflict && flat ? (
        <ConflictDialog
          open
          mine={flat.mine}
          current={flat.current}
          onReload={autosave.reloadConflict}
          onOverwrite={() => {
            void autosave.overwriteConflict();
          }}
          fieldLabel={(key) => (i18n.exists(`imports:field.${key}`) ? tt(`field.${key}`) : key)}
        />
      ) : null}
    </section>
  );
}

function ReviewMessage({ tone, text }: { tone: 'danger' | 'info'; text: string }): ReactElement {
  return (
    <section className="page imports-review">
      <Alert tone={tone}>{text}</Alert>
    </section>
  );
}

/** Empty review (R-15): nothing usable was read. "Enter manually" and "Discard" (same dialog as the status page). */
function EmptyReview({ view }: { view: ImportReview['import'] }): ReactElement {
  const { t } = useTranslation('imports');
  const navigate = useNavigate();
  const discard = useDiscardImport();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const manual =
    view.target.kind === 'pet' ? `/app/pets/${view.target.petId}/records/new` : '/app/pets/new';
  return (
    <section className="page imports-review">
      <PageHeading>{t('review.title')}</PageHeading>
      <div className="imports-review__empty">
        <h2>{t('review.empty.title')}</h2>
        <p>{t('review.empty.body')}</p>
        <div className="imports-proposal__actions">
          <Link className="ui-button ui-button--primary" to={manual}>
            {t('actions.enterManually')}
          </Link>
          <Button
            variant="danger"
            onClick={() => {
              discard.reset();
              setConfirmOpen(true);
            }}
          >
            {t('discard.button')}
          </Button>
          <Link className="ui-button ui-button--ghost" to="/app/imports">
            {t('actions.backToList')}
          </Link>
        </div>
      </div>
      <Dialog
        open={confirmOpen}
        onClose={() => {
          setConfirmOpen(false);
        }}
        busy={discard.isPending}
        title={t('discard.title')}
        description={t('discard.body')}
        actions={
          <>
            <Button
              variant="secondary"
              disabled={discard.isPending}
              onClick={() => {
                setConfirmOpen(false);
              }}
            >
              {t('discard.cancel')}
            </Button>
            <Button
              variant="danger"
              loading={discard.isPending}
              loadingLabel={t('saving')}
              onClick={() => {
                discard.mutate(
                  { importId: view.importId, version: view.version },
                  {
                    onSuccess: () => {
                      setConfirmOpen(false);
                      void navigate('/app/imports', { state: { discarded: true } });
                    },
                  },
                );
              }}
            >
              {t('discard.confirm')}
            </Button>
          </>
        }
      >
        <div role="status" aria-live="polite">
          {discard.isError ? (
            <Alert tone="danger">
              {(() => {
                const reason = readOnlyReasonOf(discard.error);
                return reason ? t(`readOnly.${reason}`) : t('discard.failed');
              })()}
            </Alert>
          ) : null}
        </div>
      </Dialog>
    </section>
  );
}
