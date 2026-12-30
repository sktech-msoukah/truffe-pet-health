// Back office rules version view [US-068] [US-069] [FR-202] [FR-203] [NFR-022] (CL-16, CL-29): read-only content, the
// verification of each rule (date, name, source) and "Mark verified" for the version in force only (VerifyDialog).
// A draft shows a link to the editor (T030, `rulesDraftPath`); published versions are never editable.
import { RULE_CODES, type RuleCode } from '@truffe-pet-health/shared/rules/version';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { useUserFormat } from '../account/useUserFormat.ts';
import { NotFound } from '../app/NotFound.tsx';
import { PageHeading } from '../app/PageHeading.tsx';
import {
  Alert,
  Button,
  CheckList,
  Skeleton,
  UserText,
  type CheckListItem,
} from '../components/ui/index.ts';
import { ApiClientError } from '../api/client.ts';
import '../styles/admin-governance.css';
import '../styles/rules.css';
import { useRulesVersion, type RulesVersionView as View } from './api-rules.ts';
import { RULES_BASE, rulesDraftPath } from './rules-paths.ts';
import { VerifyDialog } from './VerifyDialog.tsx';

function paramText(value: unknown): string {
  return Array.isArray(value) ? value.join(', ') : String(value);
}

function RuleContent({ code, view }: { code: RuleCode; view: View }): ReactElement | null {
  const { t } = useTranslation('rules');
  const rule = view.content.rules[code];
  const id = `rule-${code}`;
  return (
    <section aria-labelledby={id} className="admin-ai__section">
      <h3 id={id}>
        {code} · {t(`ruleLabel.${code}`)}
      </h3>
      <dl>
        {Object.entries(rule.params).map(([key, value]) => (
          <div key={key}>
            <dt>{t(`param.${key}`, { defaultValue: key })}</dt>
            <dd>{paramText(value)}</dd>
          </div>
        ))}
        <div>
          <dt>FR</dt>
          <dd>
            <UserText>{rule.title.fr}</UserText>: <UserText>{rule.text.fr}</UserText>
          </dd>
        </div>
        <div>
          <dt>EN</dt>
          <dd>
            <UserText>{rule.title.en}</UserText>: <UserText>{rule.text.en}</UserText>
          </dd>
        </div>
        <div>
          <dt>{t('admin.editor.section.legalBasis')}</dt>
          <dd>
            <ul>
              {rule.legalBasis.map((entry, i) => (
                <li key={i}>
                  <UserText>{entry.citation.en}</UserText>
                  {entry.celex ? ` (${entry.celex})` : ''}
                </li>
              ))}
            </ul>
          </dd>
        </div>
        {rule.links.length > 0 ? (
          <div>
            <dt>{t('admin.editor.section.links')}</dt>
            <dd>
              <ul>
                {rule.links.map((link) => (
                  <li key={link.url}>
                    <a className="rules-target" href={link.url} rel="noopener noreferrer">
                      {link.label.en}
                    </a>
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

function VersionBody({ view }: { view: View }): ReactElement {
  const { t } = useTranslation('rules');
  const format = useUserFormat();
  const [verifying, setVerifying] = useState(false);
  const [done, setDone] = useState(false);
  const isDraft = view.status === 'draft';
  const canVerify = view.status === 'published' && view.state === 'in_force';

  const items: CheckListItem[] = RULE_CODES.map((code) => {
    const v = view.verification[code];
    const verifiedDate = v?.date ?? null;
    const verified = verifiedDate !== null;
    return {
      id: code,
      status: verified ? 'pass' : 'verify',
      statusLabel: verified ? t('admin.version.verified') : t('admin.version.notVerified'),
      text: `${code} · ${t(`ruleLabel.${code}`)}`,
      details: verified ? (
        <span>
          {t('admin.version.verifiedBy', {
            date: format.formatDate(verifiedDate),
            name: v?.byName ?? '–',
            source: v?.source ?? '–',
          })}
        </span>
      ) : undefined,
    };
  });

  return (
    <section className="page admin-ai__section">
      <p>
        <Link to={RULES_BASE} className="admin-fb__back">
          {t('admin.version.back')}
        </Link>
      </p>
      <PageHeading>{t('admin.version.title', { version: view.version })}</PageHeading>
      <p>
        {view.state === undefined
          ? null
          : view.state === 'draft'
            ? t('admin.overview.draft.title')
            : t(`admin.overview.state.${view.state}`)}
        {' · '}
        {t('admin.overview.effectiveFrom', { date: format.formatDate(view.content.effectiveFrom) })}
        {view.withFailures ? (
          <>
            {' · '}
            <strong>{t('admin.overview.withFailures')}</strong>
          </>
        ) : null}
      </p>
      {isDraft ? (
        <p>
          <Link className="rules-target" to={rulesDraftPath(view.version)}>
            {t('admin.overview.draft.open')}
          </Link>
        </p>
      ) : (
        <Alert tone="info">{t('admin.version.readOnly')}</Alert>
      )}

      <section aria-labelledby="rules-verification" className="admin-ai__section">
        <h2 id="rules-verification">{t('admin.version.verification')}</h2>
        <CheckList label={t('admin.version.verification')} items={items} />
        {canVerify ? (
          <p>
            <Button onClick={() => setVerifying(true)}>{t('admin.version.markVerified')}</Button>
          </p>
        ) : isDraft ? null : (
          <p className="admin-ai__note">{t('admin.version.notInForce')}</p>
        )}
        <p role="status">{done ? t('admin.verify.success') : null}</p>
      </section>

      <section aria-labelledby="rules-content" className="admin-ai__section">
        <h2 id="rules-content">{t('admin.version.content')}</h2>
        {RULE_CODES.filter((code) => view.content.rules[code] !== undefined).map((code) => (
          <RuleContent key={code} code={code} view={view} />
        ))}
      </section>

      {canVerify ? (
        <VerifyDialog
          open={verifying}
          onClose={() => setVerifying(false)}
          view={view}
          onVerified={() => {
            setVerifying(false);
            setDone(true);
          }}
        />
      ) : null}
    </section>
  );
}

export function RulesVersionView(): ReactElement {
  const { t } = useTranslation('rules');
  const { version } = useParams();
  const query = useRulesVersion(version);

  if (query.isPending) {
    return (
      <section className="page">
        <Skeleton size="list" label={t('admin.overview.loading')} />
      </section>
    );
  }
  if (query.isError) {
    if (query.error instanceof ApiClientError && query.error.status === 404) return <NotFound />;
    return (
      <section className="page">
        <Alert tone="danger">{t('admin.overview.error')}</Alert>
        <p>
          <Button variant="secondary" onClick={() => void query.refetch()}>
            {t('admin.overview.retry')}
          </Button>
        </p>
      </section>
    );
  }
  return <VersionBody view={query.data} />;
}
