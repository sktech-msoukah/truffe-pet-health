// Result of a generation [US-059] [FR-177] [FR-180] [NFR-024]: success card, download (CL-09 file name), share through
// the Web Share API with files (only when supported, in the button's own click), blob URL lifecycle.
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button } from '../components/ui/index.ts';
import { canShareFile, shareFile, summaryFile } from './share.ts';

export interface SummaryResultProps {
  blob: Blob;
  fileName: string;
  onChangeOptions: () => void;
}

type Note = 'none' | 'downloaded' | 'shared' | 'shareFailed';

export function SummaryResult({
  blob,
  fileName,
  onChangeOptions,
}: SummaryResultProps): ReactElement {
  const { t } = useTranslation('reports');
  const heading = useRef<HTMLHeadingElement>(null);
  const url = useMemo(() => URL.createObjectURL(blob), [blob]);
  const file = useMemo(() => summaryFile(blob, fileName), [blob, fileName]);
  const shareable = useMemo(() => canShareFile(file), [file]);
  const [note, setNote] = useState<Note>('none');
  const [sharing, setSharing] = useState(false);
  const sizeKb = Math.max(1, Math.round(blob.size / 1024));
  useEffect(() => {
    heading.current?.focus();
  }, []);
  useEffect(
    () => () => {
      URL.revokeObjectURL(url);
    },
    [url],
  );

  function onShare(): void {
    if (sharing) return;
    setSharing(true);
    setNote('none');
    // navigator.share is invoked synchronously here: the click is the user activation.
    void shareFile(file, fileName).then((outcome) => {
      setSharing(false);
      if (outcome === 'shared') setNote('shared');
      else if (outcome === 'failed') setNote('shareFailed');
    });
  }

  return (
    <section className="reports-result" aria-labelledby="reports-result-title">
      <Alert tone="success">
        <h2 id="reports-result-title" ref={heading} tabIndex={-1} className="reports-result__title">
          {t('result.title')}
        </h2>
        <p>{t('result.ready', { fileName })}</p>
        <p>{t('result.size', { size: sizeKb })}</p>
      </Alert>
      <div className="reports-result__actions">
        <a
          className="button"
          href={url}
          download={fileName}
          onClick={() => {
            setNote('downloaded');
          }}
        >
          {t('result.download')}
        </a>
        {shareable ? (
          <Button variant="secondary" onClick={onShare} disabled={sharing}>
            {sharing ? t('result.sharing') : t('result.share')}
          </Button>
        ) : null}
        <Button variant="secondary" onClick={onChangeOptions}>
          {t('result.another')}
        </Button>
      </div>
      <p role="status" className="reports-result__note">
        {note === 'none' ? '' : t(`result.${note}`)}
      </p>
    </section>
  );
}
