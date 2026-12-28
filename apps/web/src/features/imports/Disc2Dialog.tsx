// DISC-2 notice of the AI import [US-044] [FR-124] [NFR-022] (CL-03): a focus-trapped dialog with the full text and
// "I understand", recorded through `POST /v1/me/acceptances` (`{ docType: 'disc2', seq }`). The wizard opens it when the
// server answers 409 `ACKNOWLEDGEMENT_REQUIRED`, so it is shown on the first import only.
import { getManifest, type LegalManifestEntry } from '@truffe-pet-health/shared/legal/manifest';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useRecordAcceptances } from '../../api/account.ts';
import { Alert, Button, Dialog } from '../../components/ui/index.ts';
import '../../styles/imports.css';

export interface Disc2DialogProps {
  open: boolean;
  /** Called once the acknowledgement is recorded. */
  onAcknowledged: () => void;
  /** Called on "Cancel" and Escape. */
  onCancel: () => void;
  /** `seq` required by the server (`details.seq` of the 409); defaults to the current manifest entry. */
  seq?: number;
}

/** Current `disc2` entry of the legal manifest (highest seq). */
function currentDisc2(): LegalManifestEntry | undefined {
  let best: LegalManifestEntry | undefined;
  for (const entry of getManifest()) {
    if (entry.docType === 'disc2' && (best === undefined || entry.seq > best.seq)) best = entry;
  }
  return best;
}

export function Disc2Dialog({
  open,
  onAcknowledged,
  onCancel,
  seq,
}: Disc2DialogProps): ReactElement {
  const { t } = useTranslation(['legal', 'imports']);
  const record = useRecordAcceptances();
  const [failed, setFailed] = useState(false);
  const entry = currentDisc2();
  const processor = entry?.params?.processor ?? '';
  // CL-16: the region comes from the manifest entry (`'eu'` → "the European Union").
  const regionCode = entry?.params?.region ?? 'eu';
  const region = t(`legal:regions.${regionCode}` as 'legal:regions.eu', {
    defaultValue: regionCode,
  });
  // CL-16: the server asks for a seq above the first one when the processor or region changed: "updated notice".
  const updated = (seq ?? 1) > 1;
  const recordedSeq = seq ?? entry?.seq ?? 1;

  const acknowledge = async (): Promise<void> => {
    setFailed(false);
    try {
      await record.mutateAsync({ items: [{ docType: 'disc2', seq: recordedSeq }] });
      onAcknowledged();
    } catch {
      setFailed(true);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onCancel}
      busy={record.isPending}
      title={updated ? t('legal:disc2Gate.updatedTitle') : t('legal:disc2Gate.title')}
      description={updated ? t('legal:disc2Gate.updatedIntro') : t('legal:disc2Gate.intro')}
      className="imports-disc2"
      actions={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={record.isPending}>
            {t('legal:disc2Gate.cancel')}
          </Button>
          <Button
            onClick={() => void acknowledge()}
            loading={record.isPending}
            loadingLabel={t('imports:wizard.submitting')}
          >
            {t('legal:disc2Gate.acknowledge')}
          </Button>
        </>
      }
    >
      <p className="imports-disc2__text">{t('legal:disc2', { processor, region })}</p>
      <div role="status" aria-live="polite">
        {failed ? <Alert tone="danger">{t('legal:disc2Gate.failed')}</Alert> : null}
      </div>
    </Dialog>
  );
}
