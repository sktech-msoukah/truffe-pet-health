// Results history of a trip [US-054] [FR-164] [FR-169] [NFR-022] (CL-12, CL-19): the stored results, newest first,
// with the rules version each one used.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserFormat } from '../account/useUserFormat.ts';
import { Alert, Skeleton } from '../components/ui/index.ts';
import { useTravelResults } from './api.ts';
import type { Translate } from './DeadlineText.tsx';

export function TripHistory({ tripId }: { tripId: string }): ReactElement {
  const { t: typedT } = useTranslation('travel');
  const t = typedT as unknown as Translate;
  const user = useUserFormat();
  const query = useTravelResults(tripId);
  return (
    <section aria-labelledby="trip-history-title" className="trip-history">
      <h2 id="trip-history-title">{t('history.title')}</h2>
      {query.isPending ? <Skeleton size="list" count={2} label={t('loading')} /> : null}
      {query.isError ? (
        <Alert tone="danger" title={t('errors.load')}>
          <button
            type="button"
            onClick={() => {
              void query.refetch();
            }}
          >
            {t('retry')}
          </button>
        </Alert>
      ) : null}
      {query.data?.items.length === 0 ? <p>{t('history.empty')}</p> : null}
      {query.data && query.data.items.length > 0 ? (
        <ol className="trip-history__items">
          {query.data.items.map((item) => (
            <li key={`${item.evaluatedAt}-${item.resultHash}`}>
              {t('history.entry', {
                date: user.formatDateTime(item.evaluatedAt),
                overall: t(`overall.${item.overall}`),
                version: item.rules?.version ?? '-',
              })}
              {' ('}
              {t(`history.trigger.${item.trigger}`)}
              {')'}
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
