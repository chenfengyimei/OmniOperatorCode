import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync as read, writeFileSync as write } from 'node:fs';
import { compile } from 'json-schema-to-typescript';
import { registerHooks } from 'node:module';

// Generation has to work in a clean checkout without a prior build. Restrict
// Node's source resolution to the local catalogue and remove it before WB.
const providerRoot = new URL('../runtime/providers/src/', import.meta.url).href;
const catalogueLoader = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(providerRoot) && /^\.\/(?:catalogue\/)?[a-z-]+\.js$/.test(specifier))
      return next(specifier.slice(0, -3) + '.ts', context);
    return next(specifier, context);
  },
});
const { providers } = await import('../runtime/providers/src/catalogue.ts').finally(() =>
  catalogueLoader.deregister(),
);

// Derive the public identifiers and allowed origins from the reviewed host
// catalogue. The web schema and UI have no runtime dependency on providers.
const idsFile = 'product/web/src/provider-ids.json';
const origins = Object.fromEntries(providers.map((p) => [p.id, new URL(p.base).origin]));
assert.equal(Object.keys(origins).length, providers.length);
const idsSource = execFileSync(
  process.execPath,
  ['node_modules/@biomejs/biome/bin/biome', 'format', '--stdin-file-path=' + idsFile],
  {
    input: JSON.stringify(origins),
    encoding: 'utf8',
  },
);
if (process.argv.includes('--generate')) write(idsFile, idsSource);
assert.equal(read(idsFile, 'utf8').replaceAll('\r\n', '\n'), idsSource, 'Run pnpm run generate');
const {
  activitySchema,
  branchPageSchema,
  branchPageSchema36,
  buildDefaultsSchema,
  fourteenth,
  fourteenthIPC,
  fourteenthRequest,
  eighteenth,
  twentieth,
  twentyFirst,
  twentyFirstIPC,
  twentyFirstRequest,
  twentySecond,
  twentySecondRequest,
  twentySecondIPC,
  twentyFourth,
  twentyFourthRequest,
  twentyFourthIPC,
  twentySixth,
  twentySixthRequest,
  twentySixthIPC,
  threadPageSchema26,
  threadPageSchema27,
  threadPageSchema28,
  threadPageSchema36,
  threadPageSchema49,
  threadPageSchema53,
  twentyEighth,
  twentyEighthRequest,
  twentyEighthIPC,
  twentyNinth,
  twentyNinthRequest,
  twentyNinthIPC,
  thirtieth,
  thirtiethRequest,
  thirtiethIPC,
  thirtyFirst,
  thirtySecond,
  thirtyThird,
  thirtyThirdRequest,
  thirtyThirdIPC,
  thirtyFourth,
  thirtyFourthRequest,
  thirtyFourthIPC,
  layoutSchema32,
  layoutViewSchema32,
  thirtySecondRequest,
  thirtySecondIPC,
  layoutSchema31,
  layoutViewSchema31,
  thirtyFirstRequest,
  thirtyFirstIPC,
  twentySeventh,
  twentySeventhIPC,
  twentySeventhRequest,
  budgetPolicySchema,
  budgetCenterSchema,
  developmentTeamSchema27,
  developmentTeamSchema38,
  developmentTeamSchema39,
  developmentTeamSchema52,
  developmentTeamSchema54,
  twentyFifth,
  twentyFifthRequest,
  twentyFifthIPC,
  threadPageSchema25,
  preferencesSchema25,
  developmentTeamSchema,
  twentyThird,
  twentyThirdRequest,
  twentyThirdIPC,
  replyFileSchema,
  deliveryThreadPageSchema,
  workerStepSchema,
  workerStepSchema35,
  workerStepSchema37,
  previousThreadPageSchema,
  twentiethIPC,
  twentiethRequest,
  workerSessionSchema,
  nineteenth,
  nineteenthIPC,
  nineteenthRequest,
  turnPreviewSchema,
  turnPreviewSchema38,
  turnPreviewSchema39,
  turnPreviewSchema43,
  turnPreviewSchema54,
  eighteenthIPC,
  eighteenthRequest,
  seventeenth,
  seventeenthIPC,
  seventeenthRequest,
  previousModelConnectionsSchema,
  sixteenth,
  sixteenthIPC,
  sixteenthRequest,
  fifteenth,
  fifteenthIPC,
  fifteenthRequest,
  workerThreadSchema,
  workerThreadSchema35,
  workerThreadSchema36,
  workerThreadSchema37,
  workerThreadSchema38,
  workerThreadSchema39,
  workerThreadSchema46,
  workerThreadSchema54,
  priorProjection,
  thirteenth,
  thirteenthIPC,
  thirteenthRequest,
  personalProfileSchema,
  twelfth,
  twelfthIPC,
  twelfthRequest,
  buildOptionsSchema,
  buildOptionsSchema38,
  buildOptionsSchema39,
  buildOptionsSchema42,
  buildOptionsSchema45,
  buildOptionsSchema54,
  preferencesSchema,
  preferencesSchema18,
  eleventh,
  eleventhIPC,
  eleventhRequest,
  catalogue,
  latestCatalogue,
  catalogue36,
  catalogue37,
  catalogue38,
  catalogue39,
  sessionDirectorySchema,
  sessionDirectorySchema40,
  catalogue40,
  catalogue41,
  catalogue44,
  externalRegistrySchema,
  externalHistorySchema,
  externalReceiptSchema,
  mergedHistorySchema,
  currentCatalogue,
  catalogue47,
  catalogue48,
  catalogue49,
  catalogue50,
  catalogue51,
  catalogue53,
  catalogue54,
  externalRegistrySchema48,
  externalHistorySchema48,
  externalHistorySchema50,
  externalHistorySchema51,
  modelBindingSchema47,
  modelScopeSchema47,
  protocolCatalogues,
  latestWebVersion: latest,
  clearPreviewSchema,
  eighth,
  eighthIPC,
  eighthRequest,
  executionSchema,
  fifth,
  fifthIPC,
  fifthRequest,
  fourth,
  fourthIPC,
  fourthRequest,
  ipcSchema,
  local,
  modelBindingSchema,
  modelConnectionsSchema,
  modelConnectionsSchema28,
  modelConnectionsSchema29,
  modelConnectionsSchema30,
  modelCatalogueSchema,
  modelDiscoverySchema,
  legacyModelScopeSchema,
  modelScopeSchema,
  ninth,
  ninthIPC,
  ninthRequest,
  original,
  originalIPC,
  originalRequest,
  overviewSchema,
  readinessSchema,
  readinessSchema38,
  readinessSchema39,
  readinessSchema54,
  replySchema,
  requestSchema,
  routed,
  second,
  secondIPC,
  secondRequest,
  seventh,
  seventhIPC,
  seventhRequest,
  sixth,
  sixthIPC,
  sixthRequest,
  tasksSchema,
  tenth,
  tenthIPC,
  tenthRequest,
  turnPointSchema,
  third,
  thirdIPC,
  thirdRequest,
  threadPageSchema,
  toolTraceSchema,
  toolTraceSchema37,
  layoutSchema,
  layoutViewSchema,
  wire,
} = await import('../product/web/src/schema.ts');

const checked = [];
await check('1.0.0', original, originalRequest, originalIPC);
await check('1.1.0', second, secondRequest, secondIPC);
await check('1.2.0', third, thirdRequest, thirdIPC);
await check('1.3.0', fourth, fourthRequest, fourthIPC);
await check('1.4.0', fifth, fifthRequest, fifthIPC);
await check('1.5.0', sixth, sixthRequest, sixthIPC);
await check('1.6.0', seventh, seventhRequest, seventhIPC);
await check('1.7.0', eighth, eighthRequest, eighthIPC);
await check('1.8.0', ninth, ninthRequest, ninthIPC);
await check('1.9.0', tenth, tenthRequest, tenthIPC);
await check('1.10.0', eleventh, eleventhRequest, eleventhIPC);
await check('1.11.0', twelfth, twelfthRequest, twelfthIPC);
await check('1.12.0', thirteenth, thirteenthRequest, thirteenthIPC);
await check('1.13.0', fourteenth, fourteenthRequest, fourteenthIPC);
await check('1.14.0', fifteenth, fifteenthRequest, fifteenthIPC);
await check('1.15.0', sixteenth, sixteenthRequest, sixteenthIPC);
await check('1.16.0', seventeenth, seventeenthRequest, seventeenthIPC);
await check('1.17.0', eighteenth, eighteenthRequest, eighteenthIPC);
await check('1.18.0', nineteenth, nineteenthRequest, nineteenthIPC);
await check('1.19.0', twentieth, twentiethRequest, twentiethIPC);
await check('1.20.0', twentyFirst, twentyFirstRequest, twentyFirstIPC);
await check('1.21.0', twentySecond, twentySecondRequest, twentySecondIPC);
await check('1.22.0', twentyThird, twentyThirdRequest, twentyThirdIPC);
await check('1.23.0', twentyFourth, twentyFourthRequest, twentyFourthIPC);
await check('1.24.0', twentyFifth, twentyFifthRequest, twentyFifthIPC);
await check('1.25.0', twentySixth, twentySixthRequest, twentySixthIPC);
await check('1.26.0', twentySeventh, twentySeventhRequest, twentySeventhIPC);
await check('1.27.0', twentyEighth, twentyEighthRequest, twentyEighthIPC);
await check('1.28.0', twentyNinth, twentyNinthRequest, twentyNinthIPC);
await check('1.29.0', thirtieth, thirtiethRequest, thirtiethIPC);
await check('1.30.0', thirtyFirst, thirtyFirstRequest, thirtyFirstIPC);
await check('1.31.0', thirtySecond, thirtySecondRequest, thirtySecondIPC);
await check('1.32.0', thirtyThird, thirtyThirdRequest, thirtyThirdIPC);
await check('1.33.0', thirtyFourth, thirtyFourthRequest, thirtyFourthIPC);
await check('1.34.0', catalogue, wire('1.34.0', catalogue), local(catalogue));
await check('1.35.0', latestCatalogue, wire('1.35.0', latestCatalogue), local(latestCatalogue));
await check('1.36.0', catalogue36, wire('1.36.0', catalogue36), local(catalogue36));
await check('1.37.0', catalogue37, wire('1.37.0', catalogue37), local(catalogue37));
await check('1.38.0', catalogue38, wire('1.38.0', catalogue38), local(catalogue38));
await check('1.39.0', catalogue39, wire('1.39.0', catalogue39), local(catalogue39));
await check('1.40.0', catalogue40, wire('1.40.0', catalogue40), local(catalogue40));
await check('1.41.0', catalogue41, wire('1.41.0', catalogue41), local(catalogue41));
await check('1.42.0', catalogue41, wire('1.42.0', catalogue41), local(catalogue41));
await check('1.43.0', catalogue41, wire('1.43.0', catalogue41), local(catalogue41));
await check('1.44.0', catalogue44, wire('1.44.0', catalogue44), local(catalogue44));
await check('1.45.0', currentCatalogue, wire('1.45.0', currentCatalogue), local(currentCatalogue));
await check('1.46.0', currentCatalogue, wire('1.46.0', currentCatalogue), local(currentCatalogue));
await check('1.47.0', catalogue47, wire('1.47.0', catalogue47), local(catalogue47));
await check('1.48.0', catalogue48, wire('1.48.0', catalogue48), local(catalogue48));
await check('1.49.0', catalogue49, wire('1.49.0', catalogue49), local(catalogue49));
await check('1.50.0', catalogue50, wire('1.50.0', catalogue50), local(catalogue50));
await check('1.51.0', catalogue51, wire('1.51.0', catalogue51), local(catalogue51));
await check('1.52.0', catalogue51, wire('1.52.0', catalogue51), local(catalogue51));
await check('1.53.0', catalogue53, wire('1.53.0', catalogue53), local(catalogue53));
await check(latest, catalogue54, requestSchema, ipcSchema);
assert.deepEqual(checked, Object.keys(protocolCatalogues));
async function check(version, catalogue, requestSchema, ipcSchema) {
  assert.equal(version, '1.' + checked.length + '.0');
  assert.equal(protocolCatalogues[version], catalogue);
  checked.push(version);
  assert.equal(new Set(catalogue.map((c) => c.protocol)).size, 20);
  assert.equal(new Set(catalogue.map((c) => c.action)).size, catalogue.length);
  // Every compiled path must be identical to a restriction of the pinned
  // schema. In particular no request metadata or IPC fields may disappear.
  for (const command of catalogue) {
    const { action, schema: arm } = command;
    assert.deepEqual(arm.properties.action, { const: action });
    assert(arm.required.includes('action'));
    const request = structuredClone(requestSchema);
    request.properties.body.oneOf = [arm];
    assert.deepEqual(wire(version, [command]), request);
    const ipc = structuredClone(ipcSchema);
    const body = ipc.properties.params.properties.body;
    const match = body.oneOf.filter((s) => s.properties.action.const === action);
    assert.equal(match.length, Number(routed(command)));
    body.oneOf = match;
    assert.deepEqual(local([command]), ipc);
  }
  const schema = { title: 'WebCommand', oneOf: catalogue.map((c) => c.schema) };
  const generated = await compile(JSON.parse(JSON.stringify(schema)), 'WebCommand', {
    bannerComment: '// Generated by scripts/web-contracts.mjs',
    unreachableDefinitions: false,
    format: false,
    ignoreMinAndMaxItems: true,
  });
  // Keep projection order stable for each pinned WB 1.x contract.
  assert.match(version, /^1\.\d+\.0$/);
  const minor = Number(version.split('.')[1]);
  const expandedModels = minor >= 9;
  const projection = (schema) => (minor >= 14 ? schema : priorProjection(schema));
  const scope = expandedModels
    ? projection(minor >= 47 ? modelScopeSchema47 : modelScopeSchema)
    : legacyModelScopeSchema;
  const extra =
    version !== '1.0.0' && version !== '1.1.0'
      ? await compile(structuredClone(scope), 'ModelScope', {
          bannerComment: '',
          unreachableDefinitions: false,
          format: false,
        })
      : '';
  const projections = projection({
    ...(minor >= 44 && {
      ExternalRegistry: minor >= 48 ? externalRegistrySchema48 : externalRegistrySchema,
      ExternalHistory:
        minor >= 51
          ? externalHistorySchema51
          : minor >= 50
            ? externalHistorySchema50
            : minor >= 48
              ? externalHistorySchema48
              : externalHistorySchema,
      ExternalReceipt: externalReceiptSchema,
    }),
    ...(minor >= 40 && {
      SessionDirectory: minor >= 41 ? sessionDirectorySchema : sessionDirectorySchema40,
      MergedHistory: mergedHistorySchema,
    }),
    ...(minor >= 27 && { BudgetCenter: budgetCenterSchema, BudgetPolicy: budgetPolicySchema }),
    ...(minor >= 31 && {
      Layout: minor >= 34 ? layoutSchema : minor >= 32 ? layoutSchema32 : layoutSchema31,
      LayoutView: minor >= 34 ? layoutViewSchema : minor >= 32 ? layoutViewSchema32 : layoutViewSchema31,
    }),
    ...(minor >= 24 && {
      DevelopmentTeam:
        minor >= 54
          ? developmentTeamSchema54
          : minor >= 52
            ? developmentTeamSchema52
            : minor >= 39
              ? developmentTeamSchema39
              : minor >= 38
                ? developmentTeamSchema38
                : minor >= 27
                  ? developmentTeamSchema27
                  : developmentTeamSchema,
    }),
    ...(minor >= 23 && { ReplyFile: replyFileSchema }),
    ...(minor >= 22 && {
      WorkerStep: minor >= 37 ? workerStepSchema37 : minor >= 35 ? workerStepSchema35 : workerStepSchema,
    }),
    ...(minor >= 20 && { WorkerSession: workerSessionSchema }),
    ...(minor >= 19 && {
      TurnPreview:
        minor >= 54
          ? turnPreviewSchema54
          : minor >= 43
            ? turnPreviewSchema43
            : minor >= 39
              ? turnPreviewSchema39
              : minor >= 38
                ? turnPreviewSchema38
                : turnPreviewSchema,
    }),
    ...(minor >= 15 && {
      WorkerThread:
        minor >= 54
          ? workerThreadSchema54
          : minor >= 46
            ? workerThreadSchema46
            : minor >= 39
              ? workerThreadSchema39
              : minor >= 38
                ? workerThreadSchema38
                : minor >= 37
                  ? workerThreadSchema37
                  : minor >= 36
                    ? workerThreadSchema36
                    : minor >= 35
                      ? workerThreadSchema35
                      : workerThreadSchema,
    }),
    ...(expandedModels && {
      ModelBinding: minor >= 47 ? modelBindingSchema47 : modelBindingSchema,
      ModelConnections:
        minor >= 30
          ? modelConnectionsSchema30
          : minor >= 29
            ? modelConnectionsSchema29
            : minor >= 28
              ? modelConnectionsSchema28
              : minor >= 17
                ? modelConnectionsSchema
                : previousModelConnectionsSchema,
      ModelCatalogue: modelCatalogueSchema,
      ModelDiscovery: modelDiscoverySchema,
    }),
    ...(minor >= 8 && {
      OverviewPage: overviewSchema,
      ActivityPage: activitySchema,
      ExecutionPage: executionSchema,
      TasksPage: tasksSchema,
    }),
    ...(minor >= 4 && {
      ThreadPage:
        minor >= 53
          ? threadPageSchema53
          : minor >= 49
            ? threadPageSchema49
            : minor >= 36
              ? threadPageSchema36
              : minor >= 28
                ? threadPageSchema28
                : minor >= 27
                  ? threadPageSchema27
                  : minor >= 26
                    ? threadPageSchema26
                    : minor >= 25
                      ? threadPageSchema25
                      : minor >= 23
                        ? threadPageSchema
                        : minor >= 21
                          ? deliveryThreadPageSchema
                          : previousThreadPageSchema,
      BranchPage: minor >= 36 ? branchPageSchema36 : branchPageSchema,
    }),
    ...(minor >= 5 && {
      Readiness:
        minor >= 54
          ? readinessSchema54
          : minor >= 39
            ? readinessSchema39
            : minor >= 38
              ? readinessSchema38
              : readinessSchema,
      ToolTrace: minor >= 37 ? toolTraceSchema37 : toolTraceSchema,
    }),
    ...(minor >= 6 && { ClearPreview: clearPreviewSchema }),
    ...(minor >= 10 && { TurnPoint: turnPointSchema }),
    ...(minor >= 13 && { PersonalProfile: personalProfileSchema }),
    ...(minor >= 12 && { BuildDefaults: buildDefaultsSchema }),
    ...(minor >= 11 && {
      BuildOptions:
        minor >= 54
          ? buildOptionsSchema54
          : minor >= 45
            ? buildOptionsSchema45
            : minor >= 42
              ? buildOptionsSchema42
              : minor >= 39
                ? buildOptionsSchema39
                : minor >= 38
                  ? buildOptionsSchema38
                  : buildOptionsSchema,
      Preferences: minor >= 25 ? preferencesSchema25 : minor >= 18 ? preferencesSchema18 : preferencesSchema,
    }),
  });
  const outputs = [generated, ...(extra ? [extra] : [])];
  for (const [name, def] of Object.entries(projections)) {
    outputs.push(
      await compile(structuredClone(def), name, {
        bannerComment: '',
        unreachableDefinitions: false,
        format: false,
        ignoreMinAndMaxItems: true,
      }),
    );
  }
  const file = 'product/web/src/generated.ts';
  const source = execFileSync(
    process.execPath,
    ['node_modules/@biomejs/biome/bin/biome', 'format', '--stdin-file-path=' + file],
    { input: outputs.join('\n'), encoding: 'utf8' },
  );
  if (version === latest) {
    if (process.argv.includes('--generate')) write(file, source);
    assert.equal(
      read(file, 'utf8').replaceAll('\r\n', '\n'),
      source,
      'WB types differ. Run pnpm run generate',
    );
  }
  const hash = (data) => createHash('sha256').update(data).digest('hex');
  const lock = {
    version,
    actions: catalogue.length,
    schema: hash(
      JSON.stringify([
        catalogue,
        requestSchema,
        replySchema,
        ipcSchema,
        ...(extra ? [scope] : []),
        ...Object.values(projections),
      ]),
    ),
    generated: hash(source),
  };
  const path = 'product/web/' + version + '.lock.json';
  if (version === latest && process.argv.includes('--initialize'))
    write(path, JSON.stringify(lock, null, 2) + '\n', { flag: 'wx' });
  assert.deepEqual(JSON.parse(read(path)), lock, 'WB lock mismatch');
  console.log('WB01–20', version, catalogue.length, 'commands', lock.schema);
}
