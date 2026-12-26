// One page of the viewer [US-043] [FR-116] [FR-121] [NFR-022] (CL-07, CL-09): the page image in a reserved `AspectBox`
// (width and height of the page, no layout shift), with its alternative text. A page address that S3 refuses (expired,
// `403`) reports through `onExpired` so the parent fetches fresh addresses (at most twice per page, then an error text
// with "Try again"). The address stays in memory (props), never in storage or the page URL.
import { useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { AspectBox, Button } from '../../components/ui/index.ts';
import '../../styles/documents.css';

export interface PageImageProps {
  url: string;
  width: number;
  height: number;
  alt: string;
  /** The image could not be loaded (expired address): fetch new addresses. */
  onExpired: () => void;
}

const MAX_AUTO_REFRESH = 2;

export function PageImage({ url, width, height, alt, onExpired }: PageImageProps): ReactElement {
  const { t } = useTranslation('documents');
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const refreshes = useRef(0);
  const failed = failedUrl === url;
  return (
    <div className="documents-page-image">
      <AspectBox width={width} height={height}>
        {failed ? (
          <div className="documents-page-image__failed" role="alert">
            <p>{t('viewer.pageFailed')}</p>
            <Button
              variant="secondary"
              onClick={() => {
                refreshes.current = 0;
                setFailedUrl(null);
                onExpired();
              }}
            >
              {t('retry')}
            </Button>
          </div>
        ) : (
          <img
            src={url}
            alt={alt}
            width={width}
            height={height}
            decoding="async"
            referrerPolicy="no-referrer"
            onLoad={() => {
              refreshes.current = 0;
            }}
            onError={() => {
              if (refreshes.current < MAX_AUTO_REFRESH) {
                refreshes.current += 1;
                onExpired();
              } else {
                setFailedUrl(url);
              }
            }}
          />
        )}
      </AspectBox>
    </div>
  );
}
