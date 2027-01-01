// 011 health summary PDF infrastructure (T030, CD-2): `api-reports`, its route and its exact role statements
// (iam-precheck section 1), the fonts copy hook, the 011 grant changes of api-admin, api-identity, api-travel and
// account-jobs. [FR-177] [FR-180] [NFR-013] [NFR-029] [NFR-031]
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ADMIN_LEADING_KEYS,
  ADMIN_READ_ONLY_LEADING_KEYS,
  ADMIN_READ_ONLY_SID,
} from '../lib/stacks/api-stack.ts';
import { devConfig, prodConfig } from '../config/index.ts';
import { assetCopyCommands, REPO_ROOT } from '../lib/constructs/app-function.ts';
import {
  REPORTS_FONTS,
  REPORTS_LIBRARY_DATA,
  REPORTS_MEMORY_MB,
  REPORTS_RATE_LEADING_KEYS,
  REPORTS_READ_ACTIONS,
  REPORTS_READ_LEADING_KEYS,
  REPORTS_ROUTE_KEY,
  REPORTS_SIDS,
  REPORTS_TIMEOUT_SECONDS,
} from '../lib/constructs/reports.ts';
import { TRAVEL_METRICS_LEADING_KEYS, TRAVEL_API_SIDS } from '../lib/constructs/travel.ts';
import { synth } from './helpers/synth.ts';
import {
  actionsOf,
  bySid,
  entries,
  env,
  functionNamed,
  leadingCondition,
  props,
  resourcesOf,
  statementsOf,
} from './helpers/template-json.ts';

for (const mode of ['dev', 'prod'] as const) {
  const prefix = `truffe-pet-health-${mode}`;

  describe(`011 reports infrastructure, ${mode}`, () => {
    const result = synth({ env: mode, allowNoDomain: mode === 'prod' });
    const api = result.template('Api');
    const workflows = result.template('Workflows');
    const reports = functionNamed(api, `${prefix}-api-reports`);
    const reportsSt = statementsOf(api, reports);

    it('[NFR-029] api-reports: 1,024 MB, 15 s (API limit 29 s), arm64, Node 22, active tracing, no concurrency', () => {
      expect(reports).toMatchObject({
        MemorySize: 1024,
        Timeout: 15,
        Architectures: ['arm64'],
        Runtime: 'nodejs22.x',
        TracingConfig: { Mode: 'Active' },
      });
      expect([REPORTS_MEMORY_MB, REPORTS_TIMEOUT_SECONDS]).toEqual([1024, 15]);
      expect(reports.ReservedConcurrentExecutions).toBeUndefined();
      expect(JSON.stringify(reports)).not.toContain('ProvisionedConcurrency');
      expect(env(reports).POWERTOOLS_SERVICE_NAME).toBe('api-reports');
      expect(Object.keys(env(reports))).toContain('MAIN_TABLE_NAME');
      // [CL-26] the handler reads the configured hourly limit (config.reports.rateLimitPerHour, 1-100).
      expect(env(reports).SUMMARY_RATE_LIMIT_PER_HOUR).toBe(
        String((mode === 'dev' ? devConfig : prodConfig).reports.rateLimitPerHour),
      );
      const group = entries(api, 'AWS::Logs::LogGroup').filter(
        ([, g]) => props(g).LogGroupName === `/aws/lambda/${prefix}-api-reports`,
      );
      expect(group).toHaveLength(1);
      expect(props(group[0]![1]).RetentionInDays).toBe(30);
    });

    it('[S-1] the stage carries a route throttle for POST /v1/pets/{petId}/summary (rate 0.25 / burst 2)', () => {
      const stages = entries(api, 'AWS::ApiGatewayV2::Stage').map(([, r]) => props(r));
      const settings = stages[0]!.RouteSettings as Record<string, Record<string, unknown>>;
      expect(settings[REPORTS_ROUTE_KEY]).toEqual({
        ThrottlingRateLimit: 0.25,
        ThrottlingBurstLimit: 2,
      });
    });

    it('[FR-177] POST /v1/pets/{petId}/summary is a JWT route (not public) on api-reports', () => {
      const routes = entries(api, 'AWS::ApiGatewayV2::Route')
        .map(([, r]) => props(r))
        .filter((r) => r.RouteKey === REPORTS_ROUTE_KEY);
      expect(routes).toHaveLength(1);
      expect(routes[0]!.AuthorizationType).toBe('JWT');
    });

    it('[NFR-013] role read statement: exact actions, table + LSI1 + LSI2 literal ARNs, USER#/PET# leading keys, no IMPORT#', () => {
      const st = bySid(reportsSt, REPORTS_SIDS.read);
      expect(actionsOf(st).sort()).toEqual([...REPORTS_READ_ACTIONS].sort());
      expect(st.Condition).toEqual(leadingCondition(REPORTS_READ_LEADING_KEYS));
      const res = resourcesOf(st);
      expect(res).toHaveLength(3);
      expect(res.filter((r) => r.endsWith('/index/LSI1'))).toHaveLength(1);
      expect(res.filter((r) => r.endsWith('/index/LSI2'))).toHaveLength(1);
    });

    it('[NFR-013] role write is UpdateItem on RATE#* of the table only', () => {
      const st = bySid(reportsSt, REPORTS_SIDS.rate);
      expect(actionsOf(st)).toEqual(['dynamodb:UpdateItem']);
      expect(st.Condition).toEqual(leadingCondition(REPORTS_RATE_LEADING_KEYS));
      expect(resourcesOf(st)).toHaveLength(1);
      expect(resourcesOf(st)[0]).not.toContain('/index/');
      const ssm = bySid(reportsSt, REPORTS_SIDS.ssm);
      expect(actionsOf(ssm)).toEqual(['ssm:GetParameter']);
      expect(resourcesOf(ssm)).toEqual([
        `arn:aws:ssm:eu-west-1:000000000000:parameter/truffe-pet-health/${mode}/api/email-hmac-key`,
      ]);
    });

    it('[NFR-013] F-1 / CL-05: no IMPORT#, no GSI, no index wildcard, no other service on api-reports', () => {
      const json = JSON.stringify(reportsSt);
      expect(json).not.toContain('IMPORT#');
      expect(json).not.toContain('GSI');
      expect(json).not.toContain('index/*');
      const all = reportsSt.flatMap(actionsOf);
      expect(all.filter((a) => /^(s3|kms|cognito|bedrock|ses|sqs|states|lambda)/.test(a))).toEqual(
        [],
      );
      for (const a of ['dynamodb:Scan', 'dynamodb:PutItem', 'dynamodb:DeleteItem'])
        expect(all).not.toContain(a);
    });

    it('[NFR-031] fonts and library data files are copied into the asset by afterBundling node calls', () => {
      const commands = assetCopyCommands('/out', [REPORTS_FONTS, ...REPORTS_LIBRARY_DATA]);
      expect(commands).toHaveLength(4);
      for (const c of commands) expect(c).toMatch(/^node ".*copy-assets\.mjs" ".+" "\/out\/.+"$/);
      expect(commands[0]).toMatch(/assets[\\/]fonts" "\/out\/fonts"$/);
      expect(REPORTS_LIBRARY_DATA.map((c) => c.to)).toEqual([
        'data.trie',
        'data',
        'standard-fonts',
      ]);
      for (const c of [REPORTS_FONTS, ...REPORTS_LIBRARY_DATA])
        expect(existsSync(resolve(REPO_ROOT, c.from)), c.from).toBe(true);
      expect(existsSync(resolve(REPO_ROOT, REPORTS_FONTS.from, 'OFL.txt'))).toBe(true);
    });

    it('[FR-206] api-admin: AISPEND# and METRICS# are read-only partitions; env flag from config', () => {
      const admin = functionNamed(api, `${prefix}-api-admin`);
      const st = statementsOf(api, admin);
      expect(ADMIN_LEADING_KEYS).not.toContain('AISPEND#*');
      expect(ADMIN_LEADING_KEYS).not.toContain('METRICS#*');
      const ro = bySid(st, ADMIN_READ_ONLY_SID);
      expect(actionsOf(ro).sort()).toEqual(['dynamodb:GetItem', 'dynamodb:Query']);
      expect(ro.Condition).toEqual(leadingCondition(ADMIN_READ_ONLY_LEADING_KEYS));
      expect(resourcesOf(ro)).toHaveLength(1);
      const writes = st.filter((s) => actionsOf(s).includes('dynamodb:UpdateItem'));
      for (const w of writes) expect(JSON.stringify(w.Condition)).not.toMatch(/AISPEND#|METRICS#/);
      expect(env(admin).METRICS_AGGREGATOR_ENABLED).toBe(
        String(result.config.metrics.aggregator.enabled),
      );
      expect(env(admin).MESSAGING_FROM_EMAIL_PARAM).toBeDefined();
      const routes = entries(api, 'AWS::ApiGatewayV2::Route').map(([, r]) => props(r));
      const metricsRoute = routes.filter((r) => r.RouteKey === 'GET /v1/admin/metrics');
      expect(metricsRoute).toHaveLength(1);
      expect(metricsRoute[0]!.AuthorizationType).toBe('JWT');
    });

    it('[FR-206] api-travel: a dedicated UpdateItem-only statement on METRICS#*', () => {
      const travel = functionNamed(api, `${prefix}-api-travel`);
      const st = bySid(statementsOf(api, travel), TRAVEL_API_SIDS.metrics);
      expect(actionsOf(st)).toEqual(['dynamodb:UpdateItem']);
      expect(st.Condition).toEqual(leadingCondition(TRAVEL_METRICS_LEADING_KEYS));
      expect(resourcesOf(st)).toHaveLength(1);
    });

    it('[FR-206] api-identity: the table grant has no leading-key limit, so UpdateItem on METRICS#* is covered', () => {
      const identity = functionNamed(api, `${prefix}-api-identity`);
      const update = statementsOf(api, identity).filter(
        (s) => actionsOf(s).includes('dynamodb:UpdateItem') && s.Condition === undefined,
      );
      expect(update.length).toBeGreaterThan(0);
    });

    it('[CL-29] account-jobs: DeleteObject on vault/* and uploads/*/docs/* only, DOCUMENTS_BUCKET set, GSI2 reachable', () => {
      const jobs = functionNamed(workflows, `${prefix}-account-jobs`);
      const st = statementsOf(workflows, jobs);
      const del = st.filter((s) => actionsOf(s).includes('s3:DeleteObject'));
      expect(del).toHaveLength(1);
      expect(actionsOf(del[0]!)).toEqual(['s3:DeleteObject']);
      const res = resourcesOf(del[0]!);
      expect(res).toHaveLength(2);
      expect(res.some((r) => r.endsWith('/vault/*'))).toBe(true);
      expect(res.some((r) => r.endsWith('/uploads/*/docs/*'))).toBe(true);
      expect(
        st.flatMap(actionsOf).filter((a) => /s3:(Get|Put|List|DeleteObjectVersion)/.test(a)),
      ).toEqual([]);
      expect(env(jobs).DOCUMENTS_BUCKET).toBeDefined();
      const table = st.filter((s) => actionsOf(s).includes('dynamodb:Query'));
      expect(JSON.stringify(table)).toContain('index/*');
    });
  });
}
