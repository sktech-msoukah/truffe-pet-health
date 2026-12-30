// Back office draft editor of the rules catalogue [US-068] [FR-200] [FR-202] [NFR-022] (CL-18, CL-29): coverage and
// zones, parameters with their bounds, legal basis, official links, FR and EN texts side by side, last verification
// per rule, national notes and the effective date. The content is validated with the shared `DraftUpdateSchema`
// (identical to the server), server issues are mapped to the same fields, the save carries `If-Match` and a 409 opens
// the conflict dialog. The run and publish panel (T031) sits under the form. A published version is never editable.
import { DraftUpdateSchema } from '@truffe-pet-health/shared/api/rules';
import { RULES_LIMITS } from '@truffe-pet-health/shared/rules/limits';
import { RULE_CODES, type RuleCode } from '@truffe-pet-health/shared/rules/version';
import {
  createContext,
  useContext,
  useMemo,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { ApiClientError } from '../api/client.ts';
import { NotFound } from '../app/NotFound.tsx';
import { PageHeading } from '../app/PageHeading.tsx';
import {
  Alert,
  Button,
  Dialog,
  Skeleton,
  TextAreaWithCounter,
  TextField,
} from '../components/ui/index.ts';
import '../styles/admin-governance.css';
import '../styles/rules.css';
import {
  rulesDraftConflict,
  useDiscardRulesDraft,
  useRulesVersion,
  useSaveRulesDraft,
  type RulesVersionView,
} from './api-rules.ts';
import {
  PARAM_FIELDS,
  blankLocalised,
  cleanContent,
  getIn,
  issuesFromApi,
  issuesFromZod,
  messagesByKey,
  removeAt,
  setIn,
  type Path,
} from './rules-editor-model.ts';
import { RULES_BASE, rulesVersionPath } from './rules-paths.ts';
import { RulesRunPanel } from './RulesRunResults.tsx';

type Content = RulesVersionView['content'];

interface EditorContext {
  content: Content;
  errors: Record<string, string>;
  set: (path: Path, value: unknown) => void;
}
const Ctx = createContext<EditorContext | null>(null);
function useEditor(): EditorContext {
  const value = useContext(Ctx);
  if (!value) throw new Error('RulesDraftEditor field outside the editor');
  return value;
}

/** Error of a field: the exact key, or (for list fields) the first issue below it. */
function errorOf(errors: Record<string, string>, path: Path, nested = false): string | undefined {
  const key = path.join('.');
  if (errors[key]) return errors[key];
  if (!nested) return undefined;
  const found = Object.keys(errors).find((k) => k.startsWith(`${key}.`));
  return found ? errors[found] : undefined;
}

function Txt({
  path,
  label,
  type = 'text',
  hint,
}: {
  path: Path;
  label: string;
  type?: 'text' | 'date' | 'url';
  hint?: string;
}): ReactElement {
  const { content, errors, set } = useEditor();
  const value = getIn(content, path);
  const error = errorOf(errors, path);
  return (
    <TextField
      label={label}
      type={type}
      value={typeof value === 'string' ? value : ''}
      {...(hint ? { hint } : {})}
      {...(error ? { error } : {})}
      onChange={(event) => set(path, event.target.value)}
    />
  );
}

function Num({ path, label }: { path: Path; label: string }): ReactElement {
  const { content, errors, set } = useEditor();
  const value = getIn(content, path);
  const error = errorOf(errors, path);
  return (
    <TextField
      label={label}
      type="number"
      value={typeof value === 'number' && !Number.isNaN(value) ? value : ''}
      {...(error ? { error } : {})}
      onChange={(event) =>
        set(path, event.target.value === '' ? Number.NaN : Number(event.target.value))
      }
    />
  );
}

/** Comma separated list; the raw text is kept locally so a trailing comma can be typed. */
function Csv({ path, label }: { path: Path; label: string }): ReactElement {
  const { t } = useTranslation('rules');
  const { content, errors, set } = useEditor();
  const current = getIn(content, path);
  const [text, setText] = useState(Array.isArray(current) ? current.join(', ') : '');
  const error = errorOf(errors, path, true);
  return (
    <TextField
      label={label}
      hint={t('admin.editor.csvHint')}
      value={text}
      {...(error ? { error } : {})}
      onChange={(event) => {
        setText(event.target.value);
        set(
          path,
          event.target.value
            .split(',')
            .map((part) => part.trim())
            .filter((part) => part !== ''),
        );
      }}
    />
  );
}

function Localised({
  path,
  fr,
  en,
  long = false,
}: {
  path: Path;
  fr: string;
  en: string;
  long?: boolean;
}): ReactElement {
  const { t } = useTranslation('feedback');
  const { content, errors, set } = useEditor();
  if (!long) {
    return (
      <div className="admin-rules__pair">
        <Txt path={[...path, 'fr']} label={fr} />
        <Txt path={[...path, 'en']} label={en} />
      </div>
    );
  }
  const area = (lang: 'fr' | 'en', label: string): ReactElement => {
    const value = getIn(content, [...path, lang]);
    const error = errorOf(errors, [...path, lang]);
    return (
      <TextAreaWithCounter
        label={label}
        value={typeof value === 'string' ? value : ''}
        onChange={(next) => set([...path, lang], next)}
        limit={RULES_LIMITS.textMax}
        rows={4}
        formatCounter={(count, limit) => t('dialog.counter', { count, max: limit })}
        overLimitMessage={t('dialog.limit', { max: RULES_LIMITS.textMax })}
        {...(error ? { error } : {})}
      />
    );
  };
  return (
    <div className="admin-rules__pair">
      {area('fr', fr)}
      {area('en', en)}
    </div>
  );
}

function RuleSection({ code }: { code: RuleCode }): ReactElement {
  const { t } = useTranslation('rules');
  const { content, set } = useEditor();
  const base: Path = ['rules', code];
  const rule = content.rules[code];
  const id = `edit-${code}`;
  const legalBasis = rule.legalBasis;
  const links = rule.links;
  return (
    <section aria-labelledby={id} className="admin-ai__section admin-rules__rule">
      <h3 id={id}>
        {code} · {t(`ruleLabel.${code}`)}
      </h3>
      {(PARAM_FIELDS[code] ?? []).map(([key, kind]) => {
        // eslint-disable-next-line i18next/no-literal-string -- content path, not user text
        const path: Path = [...base, 'params', key];
        const label = t(`param.${key}`, { defaultValue: key });
        return kind === 'number' ? (
          <Num key={key} path={path} label={label} />
        ) : kind === 'date' ? (
          <Txt key={key} path={path} label={label} type="date" />
        ) : (
          <Csv key={key} path={path} label={label} />
        );
      })}
      <Localised
        path={[...base, 'title']}
        fr={t('admin.editor.field.titleFr')}
        en={t('admin.editor.field.titleEn')}
      />
      <Localised
        path={[...base, 'text']}
        fr={t('admin.editor.field.textFr')}
        en={t('admin.editor.field.textEn')}
        long
      />

      <fieldset className="admin-ai__fieldset">
        <legend>{t('admin.editor.section.legalBasis')}</legend>
        {legalBasis.map((_entry, i) => (
          <div key={i} className="admin-rules__item">
            <Localised
              path={[...base, 'legalBasis', i, 'citation']}
              fr={t('admin.editor.field.citationFr')}
              en={t('admin.editor.field.citationEn')}
            />
            <Txt path={[...base, 'legalBasis', i, 'celex']} label={t('admin.editor.field.celex')} />
            <Button
              variant="secondary"
              onClick={() => set([...base, 'legalBasis'], removeAt(legalBasis, i))}
            >
              {t('admin.editor.removeLegalBasis', { index: i + 1 })}
            </Button>
          </div>
        ))}
        <p>
          <Button
            variant="secondary"
            onClick={() =>
              set(
                [...base, 'legalBasis'],
                [...legalBasis, { citation: blankLocalised(), celex: '' }],
              )
            }
          >
            {t('admin.editor.addLegalBasis')}
          </Button>
        </p>
      </fieldset>

      <fieldset className="admin-ai__fieldset">
        <legend>{t('admin.editor.section.links')}</legend>
        {links.map((_link, i) => (
          <div key={i} className="admin-rules__item">
            <Localised
              path={[...base, 'links', i, 'label']}
              fr={t('admin.editor.field.linkLabelFr')}
              en={t('admin.editor.field.linkLabelEn')}
            />
            <Txt
              path={[...base, 'links', i, 'url']}
              label={t('admin.editor.field.linkUrl')}
              type="url"
            />
            <Button variant="secondary" onClick={() => set([...base, 'links'], removeAt(links, i))}>
              {t('admin.editor.removeLink', { index: i + 1 })}
            </Button>
          </div>
        ))}
        <p>
          <Button
            variant="secondary"
            onClick={() =>
              set([...base, 'links'], [...links, { label: blankLocalised(), url: '' }])
            }
          >
            {t('admin.editor.addLink')}
          </Button>
        </p>
      </fieldset>

      <fieldset className="admin-ai__fieldset">
        <legend>{t('admin.editor.section.lastVerified')}</legend>
        <Txt
          path={[...base, 'lastVerified', 'date']}
          label={t('admin.editor.field.verifiedDate')}
          type="date"
        />
        <Txt
          path={[...base, 'lastVerified', 'source']}
          label={t('admin.editor.field.verifiedSource')}
        />
      </fieldset>
    </section>
  );
}

function NationalNotes(): ReactElement {
  const { t } = useTranslation('rules');
  const { content, set } = useEditor();
  const notes = content.nationalNotes;
  return (
    <section aria-labelledby="edit-notes" className="admin-ai__section">
      <h2 id="edit-notes">{t('admin.editor.section.nationalNotes')}</h2>
      {notes.map((_note, i) => {
        // eslint-disable-next-line i18next/no-literal-string -- content path, not user text
        const base: Path = ['nationalNotes', i];
        return (
          <fieldset key={i} className="admin-ai__fieldset">
            <legend>
              {t('admin.editor.section.nationalNotes')} {i + 1}
            </legend>
            <Txt path={[...base, 'noteId']} label={t('admin.editor.field.noteId')} />
            <Txt path={[...base, 'destination']} label={t('admin.editor.field.noteDestination')} />
            <Localised
              path={[...base, 'text']}
              fr={`${t('admin.editor.field.noteText')} (FR)`}
              en={`${t('admin.editor.field.noteText')} (EN)`}
              long
            />
            <Localised
              path={[...base, 'legalBasis']}
              fr={`${t('admin.editor.field.noteLegalBasis')} (FR)`}
              en={`${t('admin.editor.field.noteLegalBasis')} (EN)`}
            />
            <Localised
              path={[...base, 'link', 'label']}
              fr={t('admin.editor.field.noteLinkLabelFr')}
              en={t('admin.editor.field.noteLinkLabelEn')}
            />
            <Txt
              path={[...base, 'link', 'url']}
              label={t('admin.editor.field.noteLinkUrl')}
              type="url"
            />
            <Button variant="secondary" onClick={() => set(['nationalNotes'], removeAt(notes, i))}>
              {t('admin.editor.removeNote', { index: i + 1 })}
            </Button>
          </fieldset>
        );
      })}
      <p>
        <Button
          variant="secondary"
          onClick={() =>
            set(
              ['nationalNotes'],
              [
                ...notes,
                {
                  noteId: '',
                  destination: '',
                  text: blankLocalised(),
                  legalBasis: blankLocalised(),
                  link: { label: blankLocalised(), url: '' },
                },
              ],
            )
          }
        >
          {t('admin.editor.addNote')}
        </Button>
      </p>
    </section>
  );
}

function CoverageSection(): ReactElement {
  const { t } = useTranslation('rules');
  const { content } = useEditor();
  return (
    <>
      <section aria-labelledby="edit-effective" className="admin-ai__section">
        <h2 id="edit-effective">{t('admin.editor.section.effective')}</h2>
        <Txt path={['effectiveFrom']} label={t('admin.editor.field.effectiveFrom')} type="date" />
      </section>
      <section aria-labelledby="edit-coverage" className="admin-ai__section">
        <h2 id="edit-coverage">{t('admin.editor.section.coverage')}</h2>
        <Csv path={['coverage', 'origins']} label={t('admin.editor.field.origins')} />
        <Csv path={['coverage', 'destinations']} label={t('admin.editor.field.destinations')} />
        <fieldset className="admin-ai__fieldset">
          <legend>{t('admin.editor.field.notCoveredLink')}</legend>
          <Localised
            path={['coverage', 'notCoveredLink', 'label']}
            fr={t('admin.editor.field.linkLabelFr')}
            en={t('admin.editor.field.linkLabelEn')}
          />
          <Txt
            path={['coverage', 'notCoveredLink', 'url']}
            label={t('admin.editor.field.linkUrl')}
            type="url"
          />
        </fieldset>
      </section>
      <section aria-labelledby="edit-zones" className="admin-ai__section">
        <h2 id="edit-zones">{t('admin.editor.section.zones')}</h2>
        {content.coverage.destinations.map((country) => (
          <Txt
            key={country}
            path={['countryZones', country]}
            label={t('admin.editor.field.zone', { country })}
          />
        ))}
      </section>
    </>
  );
}

function ConflictDialog({ open, onReload }: { open: boolean; onReload: () => void }): ReactElement {
  const { t } = useTranslation('rules');
  return (
    <Dialog
      open={open}
      onClose={onReload}
      title={t('admin.editor.conflictTitle')}
      description={t('admin.editor.error.conflict')}
      actions={<Button onClick={onReload}>{t('admin.editor.conflictReload')}</Button>}
    />
  );
}

function DiscardDialog({
  open,
  busy,
  onClose,
  onConfirm,
}: {
  open: boolean;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}): ReactElement {
  const { t } = useTranslation('rules');
  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={busy}
      title={t('admin.editor.discardTitle')}
      description={t('admin.editor.discardBody')}
      actions={
        <>
          <Button
            onClick={onConfirm}
            loading={busy}
            loadingLabel={t('admin.editor.discardConfirm')}
          >
            {t('admin.editor.discardConfirm')}
          </Button>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t('admin.editor.discardCancel')}
          </Button>
        </>
      }
    />
  );
}

interface DraftFormProps {
  /** The view the form was loaded from (its `rowVersion` is the `If-Match`). */
  base: RulesVersionView;
  /** Latest cached view (run summary, checksum), refreshed after runs. */
  latest: RulesVersionView;
  onSaved: (view: RulesVersionView) => void;
  onConflict: () => void;
  onDiscarded: () => void;
  onPublished: (view: RulesVersionView) => void;
}

function DraftForm({
  base,
  latest,
  onSaved,
  onConflict,
  onDiscarded,
  onPublished,
}: DraftFormProps): ReactElement {
  const { t } = useTranslation(['rules', 'errors', 'feedback']);
  const translate = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  const [content, setContent] = useState<Content>(() => structuredClone(base.content));
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState(false);
  const [saved, setSaved] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const save = useSaveRulesDraft();
  const discard = useDiscardRulesDraft();

  const dirty = useMemo(
    () => JSON.stringify(content) !== JSON.stringify(base.content),
    [content, base.content],
  );
  const ctx = useMemo<EditorContext>(
    () => ({
      content,
      errors,
      set: (path, value) => {
        setSaved(false);
        setContent((current) => setIn(current, path, value));
      },
    }),
    [content, errors],
  );

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    save.reset();
    setSaved(false);
    const parsed = DraftUpdateSchema.safeParse({
      content: cleanContent(content),
      ...(reason.trim() === '' ? {} : { reason }),
    });
    if (!parsed.success) {
      setErrors(messagesByKey(translate, issuesFromZod(parsed.error)));
      setFailed(true);
      return;
    }
    setErrors({});
    setFailed(false);
    save.mutate(
      { version: base.version, rowVersion: base.rowVersion, body: parsed.data },
      {
        onSuccess: (view) => {
          setContent(structuredClone(view.content));
          setReason('');
          setSaved(true);
          onSaved(view);
        },
        onError: (error) => {
          if (rulesDraftConflict(error)) {
            onConflict();
            return;
          }
          if (error instanceof ApiClientError && error.status === 400) {
            setErrors(messagesByKey(translate, issuesFromApi(error.details)));
          }
          setFailed(true);
        },
      },
    );
  }

  function onDiscardConfirm(): void {
    discard.mutate(
      { version: base.version, rowVersion: base.rowVersion },
      {
        onSuccess: onDiscarded,
        onError: (error) => {
          setDiscarding(false);
          if (rulesDraftConflict(error)) onConflict();
        },
      },
    );
  }

  const unsaved = dirty || latest.rowVersion !== base.rowVersion;
  return (
    <Ctx.Provider value={ctx}>
      <form className="admin-ai__form" onSubmit={onSubmit} noValidate>
        <CoverageSection />
        <section aria-labelledby="edit-rules" className="admin-ai__section">
          <h2 id="edit-rules">{t('rules:admin.editor.section.params')}</h2>
          {RULE_CODES.map((code) => (
            <RuleSection key={code} code={code} />
          ))}
        </section>
        <NationalNotes />
        <TextAreaWithCounter
          label={t('rules:admin.editor.field.reason')}
          value={reason}
          onChange={setReason}
          limit={RULES_LIMITS.reasonMax}
          rows={2}
          formatCounter={(count, limit) => t('feedback:dialog.counter', { count, max: limit })}
          overLimitMessage={t('feedback:dialog.limit', { max: RULES_LIMITS.reasonMax })}
        />
        <div aria-live="polite">
          {saved ? <Alert tone="success">{t('rules:admin.editor.saved')}</Alert> : null}
          {failed ? <Alert tone="danger">{t('rules:admin.editor.error.save')}</Alert> : null}
          {dirty && !saved ? (
            <p className="admin-ai__note">{t('rules:admin.editor.unsaved')}</p>
          ) : null}
        </div>
        <div className="admin-ai__actions">
          <Button
            type="submit"
            loading={save.isPending}
            loadingLabel={t('rules:admin.editor.saving')}
          >
            {t('rules:admin.editor.save')}
          </Button>
          <Button variant="secondary" onClick={() => setDiscarding(true)}>
            {t('rules:admin.editor.discard')}
          </Button>
        </div>
      </form>
      <RulesRunPanel view={latest} unsaved={unsaved} onPublished={onPublished} />
      <DiscardDialog
        open={discarding}
        busy={discard.isPending}
        onClose={() => setDiscarding(false)}
        onConfirm={onDiscardConfirm}
      />
    </Ctx.Provider>
  );
}

function Shell({ children }: { children: ReactNode }): ReactElement {
  return <section className="page admin-ai__section">{children}</section>;
}

export function RulesDraftEditor(): ReactElement {
  const { t } = useTranslation('rules');
  const { version } = useParams();
  const [discarded, setDiscarded] = useState(false);
  const [published, setPublished] = useState<RulesVersionView | null>(null);
  const [conflict, setConflict] = useState(false);
  const [base, setBase] = useState<RulesVersionView | null>(null);
  const [formKey, setFormKey] = useState(0);
  const query = useRulesVersion(discarded ? undefined : version);
  if (base === null && query.data?.status === 'draft') setBase(query.data);

  function reload(): void {
    setBase(query.data?.status === 'draft' ? query.data : null);
    setFormKey((k) => k + 1);
    setConflict(false);
  }

  const back = (
    <p>
      <Link to={RULES_BASE} className="admin-fb__back">
        {t('admin.editor.back')}
      </Link>
    </p>
  );

  if (discarded) {
    return (
      <Shell>
        {back}
        <div role="status">
          <Alert tone="success">{t('admin.editor.discarded')}</Alert>
        </div>
      </Shell>
    );
  }
  if (published) {
    return (
      <Shell>
        {back}
        <PageHeading>{t('admin.editor.title', { version: published.version })}</PageHeading>
        <div role="status">
          <Alert tone="success">{t('admin.publish.success', { version: published.version })}</Alert>
        </div>
        <p>
          <Link className="rules-target" to={rulesVersionPath(published.version)}>
            {t('admin.version.title', { version: published.version })}
          </Link>
        </p>
      </Shell>
    );
  }
  if (query.isPending) {
    return (
      <Shell>
        <Skeleton size="list" label={t('admin.overview.loading')} />
      </Shell>
    );
  }
  if (query.isError) {
    if (query.error instanceof ApiClientError && query.error.status === 404) return <NotFound />;
    return (
      <Shell>
        <Alert tone="danger">{t('admin.overview.error')}</Alert>
        <p>
          <Button variant="secondary" onClick={() => void query.refetch()}>
            {t('admin.overview.retry')}
          </Button>
        </p>
      </Shell>
    );
  }
  if (query.data.status === 'published') {
    return (
      <Shell>
        {back}
        <PageHeading>{t('admin.editor.title', { version: query.data.version })}</PageHeading>
        <Alert tone="info">{t('admin.editor.published')}</Alert>
        <p>
          <Link className="rules-target" to={rulesVersionPath(query.data.version)}>
            {t('admin.version.title', { version: query.data.version })}
          </Link>
        </p>
      </Shell>
    );
  }
  const shown = base ?? query.data;
  return (
    <Shell>
      {back}
      <PageHeading>{t('admin.editor.title', { version: shown.version })}</PageHeading>
      <DraftForm
        key={`${shown.version}-${formKey}`}
        base={shown}
        latest={query.data}
        onSaved={setBase}
        onConflict={() => setConflict(true)}
        onDiscarded={() => setDiscarded(true)}
        onPublished={setPublished}
      />
      <ConflictDialog open={conflict} onReload={reload} />
    </Shell>
  );
}
