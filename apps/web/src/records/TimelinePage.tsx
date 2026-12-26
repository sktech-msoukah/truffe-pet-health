// Health timeline [US-030] [FR-080] [FR-081] [FR-082] [NFR-022]: category chips, date range and search box (all in the
// URL), pages of 50 through the signed cursor, "No record matches these filters" and "No health record yet". Titles are
// plain strings composed by the server (R-4); user texts render through `UserText`. Search terms are never stored.
import {
  HEALTH_RECORD_CATEGORIES,
  type HealthRecordCategory,
} from '@truffe-pet-health/shared/model/keys';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { usePet } from '../api/pets.ts';
import { useTimeline, type TimelineFilters } from '../api/records.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import { Alert, Button, FilterChips, Skeleton, TextField } from '../components/ui/index.ts';
import '../styles/records.css';
import { TimelineRow } from './components/TimelineRow.tsx';
import { RECORD_PATHS } from './routes.ts';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function categoriesOf(raw: string | null): HealthRecordCategory[] {
  if (!raw) return [];
  const wanted = new Set(raw.split(','));
  return HEALTH_RECORD_CATEGORIES.filter((c) => wanted.has(c));
}

export function TimelinePage(): ReactElement {
  const { t } = useTranslation(['records', 'errors', 'pets']);
  const petId = useParams().petId ?? '';
  const pet = usePet(petId);
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

  const categoriesRaw = params.get('categories');
  const categories = useMemo(() => categoriesOf(categoriesRaw), [categoriesRaw]);
  const from = DATE.test(params.get('from') ?? '') ? (params.get('from') ?? '') : '';
  const to = DATE.test(params.get('to') ?? '') ? (params.get('to') ?? '') : '';
  const q = (params.get('q') ?? '').slice(0, 100);
  const inverted = from !== '' && to !== '' && to < from;
  const filtered = categories.length > 0 || from !== '' || to !== '' || q !== '';

  const filters = useMemo<TimelineFilters>(
    () => ({
      ...(categories.length > 0 ? { categories } : {}),
      ...(from ? { from } : {}),
      ...(to && !inverted ? { to } : {}),
      ...(q ? { q } : {}),
    }),
    [categories, from, to, inverted, q],
  );
  const timeline = useTimeline(petId, filters);

  // Draft of the form fields; applied to the URL on submit.
  const [draft, setDraft] = useState({ from, to, q });
  const urlKey = `${from}|${to}|${q}`;
  const [seenKey, setSeenKey] = useState(urlKey);
  if (seenKey !== urlKey) {
    // The URL changed (clear, back button): the form follows it.
    setSeenKey(urlKey);
    setDraft({ from, to, q });
  }

  // One-shot "Record deleted" message (state of the navigation after DeleteRecordDialog).
  const [deleted] = useState(
    () => (location.state as { recordDeleted?: unknown } | null)?.recordDeleted === true,
  );
  useEffect(() => {
    if (deleted) void navigate(location.pathname + location.search, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival
  }, []);

  function update(next: {
    categories?: readonly string[];
    from?: string;
    to?: string;
    q?: string;
  }): void {
    const merged = {
      categories: next.categories ?? categories,
      from: next.from ?? from,
      to: next.to ?? to,
      q: next.q ?? q,
    };
    const out = new URLSearchParams();
    if (merged.categories.length > 0) out.set('categories', merged.categories.join(','));
    if (merged.from) out.set('from', merged.from);
    if (merged.to) out.set('to', merged.to);
    if (merged.q) out.set('q', merged.q);
    setParams(out, { replace: true });
  }

  function toggle(value: HealthRecordCategory): void {
    update({
      categories: categories.includes(value)
        ? categories.filter((c) => c !== value)
        : HEALTH_RECORD_CATEGORIES.filter((c) => c === value || categories.includes(c)),
    });
  }

  function apply(event: FormEvent): void {
    event.preventDefault();
    update({ from: draft.from, to: draft.to, q: draft.q.trim().slice(0, 100) });
  }

  function clear(): void {
    setDraft({ from: '', to: '', q: '' });
    setParams(new URLSearchParams(), { replace: true });
  }

  const items = timeline.data?.pages.flatMap((p) => p.items) ?? [];
  const name = pet.data?.pet.name ?? '';
  const readOnly = pet.data?.derived.readOnly ?? false;
  const draftInverted = draft.from !== '' && draft.to !== '' && draft.to < draft.from;
  const addHref = `/app/pets/${encodeURIComponent(petId)}/${RECORD_PATHS.create.replace('pets/:petId/', '')}`;
  const options = HEALTH_RECORD_CATEGORIES.map((c) => ({ value: c, label: t(`category.${c}`) }));

  // Announce the number of results once per load (not while paging).
  const announced = useRef('');
  const [announce, setAnnounce] = useState('');
  useEffect(() => {
    if (!timeline.isSuccess || timeline.isFetchingNextPage) return;
    const text = t('timeline.announce.loaded', { count: items.length });
    if (announced.current !== text) {
      announced.current = text;
      setAnnounce(text);
    }
  }, [timeline.isSuccess, timeline.isFetchingNextPage, items.length, t]);

  const addLink = readOnly ? null : (
    <Link to={addHref} className="ui-button ui-button--primary">
      {t('timeline.empty.action')}
    </Link>
  );

  let content: ReactElement;
  if (timeline.isPending) {
    content = <Skeleton size="list" count={4} label={t('timeline.loading')} />;
  } else if (timeline.isError) {
    content = (
      <Alert tone="danger" title={t('timeline.error')}>
        <Button
          variant="secondary"
          onClick={() => {
            void timeline.refetch();
          }}
        >
          {t('timeline.retry')}
        </Button>
      </Alert>
    );
  } else if (items.length === 0) {
    content = filtered ? (
      <section className="records-empty" aria-labelledby="records-empty-title">
        <h2 id="records-empty-title">{t('timeline.noMatch.title')}</h2>
        <p>{t('timeline.noMatch.body')}</p>
        <Button onClick={clear}>{t('timeline.noMatch.action')}</Button>
      </section>
    ) : (
      <section className="records-empty" aria-labelledby="records-empty-title">
        <h2 id="records-empty-title">{t('timeline.empty.title')}</h2>
        <p>{t('timeline.empty.body', { petName: name })}</p>
        {addLink}
      </section>
    );
  } else {
    content = (
      <>
        <ul className="records-list" aria-label={t('timeline.title')}>
          {items.map((item) => (
            <TimelineRow key={item.recordId} item={item} petId={petId} />
          ))}
        </ul>
        {timeline.hasNextPage ? (
          <Button
            variant="secondary"
            loading={timeline.isFetchingNextPage}
            loadingLabel={t('timeline.loading')}
            onClick={() => {
              void timeline.fetchNextPage();
            }}
          >
            {t('timeline.loadMore')}
          </Button>
        ) : null}
      </>
    );
  }

  return (
    <section className="page records-page" aria-busy={timeline.isPending || undefined}>
      <PageHeading>{t('timeline.title')}</PageHeading>
      <p>
        <Link to={`/app/pets/${encodeURIComponent(petId)}`}>{t('pets:weight.backToProfile')}</Link>
      </p>
      <p className="records-page__intro">{name ? t('timeline.intro', { petName: name }) : null}</p>
      {deleted ? <Alert tone="success">{t('delete.success')}</Alert> : null}
      {readOnly ? <Alert tone="info">{t('detail.readOnlyPet')}</Alert> : null}
      {addLink ? <p className="records-page__add">{items.length > 0 ? addLink : null}</p> : null}

      <form className="records-filters" onSubmit={apply} aria-label={t('timeline.filters.title')}>
        <FilterChips
          label={t('timeline.filters.categories')}
          options={options}
          selected={categories}
          onToggle={toggle}
        />
        <div className="records-filters__grid">
          <TextField
            type="date"
            label={t('timeline.filters.from')}
            value={draft.from}
            onChange={(e) => {
              setDraft({ ...draft, from: e.target.value });
            }}
          />
          <TextField
            type="date"
            label={t('timeline.filters.to')}
            value={draft.to}
            error={draftInverted ? t('errors:issue.range_inverted') : undefined}
            onChange={(e) => {
              setDraft({ ...draft, to: e.target.value });
            }}
          />
          <TextField
            type="search"
            label={t('timeline.filters.search')}
            hint={t('timeline.filters.searchHint')}
            maxLength={100}
            value={draft.q}
            autoComplete="off"
            onChange={(e) => {
              setDraft({ ...draft, q: e.target.value });
            }}
          />
        </div>
        <div className="page-actions">
          <Button type="submit" disabled={draftInverted}>
            {t('timeline.filters.apply')}
          </Button>
          {filtered ? (
            <Button variant="ghost" onClick={clear}>
              {t('timeline.filters.clear')}
            </Button>
          ) : null}
        </div>
      </form>

      <div role="status" className="visually-hidden">
        {announce}
      </div>
      {content}
    </section>
  );
}
