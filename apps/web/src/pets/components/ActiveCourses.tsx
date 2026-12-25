// "Treatments in progress" section of the pet profile [US-027] [FR-071] [FR-073] (CL-19): active courses with the
// medication, the dosage verbatim and DISC-5, the next dose and "Open course". Reserved height while loading.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { useHealthStatus } from '../../api/records.ts';
import { Alert, Button, Disc5Notice, Skeleton, UserText } from '../../components/ui/index.ts';
import '../../styles/pets.css';

export function ActiveCourses({ petId }: { petId: string }): ReactElement {
  const { t } = useTranslation('records');
  const format = useUserFormat();
  const health = useHealthStatus(petId);

  let body: ReactElement;
  if (health.isPending) {
    body = <Skeleton size="list" label={t('course.loading')} />;
  } else if (health.isError) {
    body = (
      <>
        <Alert tone="danger">{t('course.error')}</Alert>
        <Button
          variant="secondary"
          onClick={() => {
            void health.refetch();
          }}
        >
          {t('timeline.retry')}
        </Button>
      </>
    );
  } else if (health.data.courses.length === 0) {
    body = <p>{t('course.empty')}</p>;
  } else {
    body = (
      <ul className="pets-health__list">
        {health.data.courses.map((item) => {
          const next = item.course.nextDose;
          return (
            <li key={item.recordId} className="pets-health__item">
              <p className="pets-health__line">
                <strong>
                  <UserText>{item.medication}</UserText>
                </strong>
              </p>
              <p className="pets-health__line">
                {t('detail.field.dosageText')}:{' '}
                <UserText className="records-dosage">{item.dosageText}</UserText>
              </p>
              <Disc5Notice label={`${t('dosage.label')}: ${item.medication}`}>
                {t('disc5')}
              </Disc5Notice>
              <p className="pets-health__line">
                {next
                  ? t('course.nextDose', {
                      date: format.formatDate(next.dueDate),
                      time: next.dueTime,
                    })
                  : t('course.noNextDose')}
              </p>
              <Link
                to={`/app/pets/${encodeURIComponent(petId)}/records/${encodeURIComponent(item.recordId)}`}
                aria-label={`${t('course.openCourse')}: ${item.medication}`}
              >
                {t('course.openCourse')}
              </Link>
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <section aria-labelledby="pet-courses" className="pets-section">
      <h2 id="pet-courses">{t('course.title')}</h2>
      {body}
    </section>
  );
}
