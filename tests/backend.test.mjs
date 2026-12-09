import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  DEFAULT_BANNER_POSITION,
  DEFAULT_SETTINGS,
  PLUGIN_ROOT,
  buildDshOverlayYaml,
  buildQuotaPayload,
  detectAgentAvailability,
  findMacAppCli,
  getChineseHolidaySchedule,
  getDashboardState,
  getDeepSeekPricingTier,
  pickCliCandidate,
  readBannerDataUrl,
  readBannerPosition,
  readCodexQuota,
  readDshCatalog,
  readDshUsage,
  readGlobalConfig,
  readModelsCatalog,
  readSettings,
  refreshDshUsage,
  resolveCliCandidate,
  resolveCodexAppServerSpawn,
  resolveCodexHome,
  saveBannerDataUrl,
  saveBannerPosition,
  syncGlobalConfig,
  updateSettings,
} from '../src/backend.mjs';

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-codex-dsh-desk-test-'));
const TEST_HOMES = Object.freeze({
  CODEX_HOME: path.join(TEST_ROOT, 'codex'),
  DSH_HOME: path.join(TEST_ROOT, 'dsh'),
});
const PREVIOUS_HOMES = Object.fromEntries(Object.keys(TEST_HOMES).map((key) => [key, process.env[key]]));
const PNG_BANNER_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function freshDir(name) {
  return fs.mkdtempSync(path.join(TEST_ROOT, `${name}-`));
}

test.before(() => {
  const codexHome = TEST_HOMES.CODEX_HOME;
  const sessions = path.join(codexHome, 'sessions', '2026', '10', '08');
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(codexHome, 'models_cache.json'), JSON.stringify({ models: [
    {
      slug: 'gpt-6.2-sol',
      display_name: 'GPT-6.2 Sol Fixture',
      default_reasoning_level: 'high',
      supported_reasoning_levels: [
        { effort: 'high', description: 'Detailed reasoning' },
        { effort: 'ultra', description: 'Maximum reasoning' },
      ],
    },
    { slug: 'hidden-model', visibility: 'hide' },
  ] }));
  fs.writeFileSync(path.join(sessions, 'rollout-fixture.jsonl'), JSON.stringify({
    timestamp: '2026-10-08T02:00:00.000Z',
    type: 'event_msg',
    payload: {
      type: 'token_count',
      rate_limits: {
        plan_type: 'plus',
        primary: { used_percent: 25, window_minutes: 300 },
        secondary: { used_percent: 40, window_minutes: 10080 },
      },
    },
  }) + '\n');

  const dshHome = TEST_HOMES.DSH_HOME;
  const desktop = path.join(dshHome, 'profiles', 'desktop');
  fs.mkdirSync(desktop, { recursive: true });
  fs.writeFileSync(path.join(desktop, 'cordis.patch.yml'), [
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      qwen:',
    '        displayName: "Qwen Fixture"',
    '        models:',
    '          - id: qwen3.8-flash',
    '            name: "Qwen Flash Fixture"',
    '          - id: qwen-reasoning',
    '            reasoningEfforts:',
    '              max: maximum',
    '              "high": extended',
    '              custom: ignored',
    '              minimal: light',
    '              off: disabled',
    '          - id: qwen-flow',
    '            reasoningEfforts: { xhigh: { low: nested }, "medium": balanced } # inline map',
    '          - id: qwen-false',
    '            reasoningEfforts: false',
    '          - id: qwen-empty',
    '            reasoningEfforts: {}',
    '          - id: qwen-sequence',
    '            reasoningEfforts:',
    '              - high: extended',
    '          - id: qwen-scalar',
    '            reasoningEfforts: "{ high: extended }"',
    '      deepseek-account:',
    '        models:',
    '          - id: deepseek-account-flash',
    '            reasoningEfforts: false',
    '- id: agent-default-model',
    '  config:',
    '    provider: qwen',
    '    model: qwen-reasoning',
    '    reasoningEffort: "max"',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dshHome, '.dshw-usage.json'), JSON.stringify({
    lastBalance: 8.25,
    todayUsage: 0.125,
    date: '2026-10-08',
    accounting: { active: 'fixture', books: { fixture: { currency: 'CNY' } } },
    events: [{ model: 'deepseek-flash' }, { model: 'qwen3.8-flash' }],
  }));
  Object.assign(process.env, TEST_HOMES);
});

test.after(() => {
  for (const [key, value] of Object.entries(PREVIOUS_HOMES)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

test('settings CRUD and validation', () => {
  const dir = freshDir('settings');
  assert.equal(DEFAULT_SETTINGS.dsh.reasoningEffort, 'off');
  assert.equal(DEFAULT_SETTINGS.dsh.maxThinkingSec, 60);
  const initial = readSettings(dir);
  assert.equal(initial.enabled, true);
  assert.equal(initial.model, 'gpt-6.2-sol');
  assert.equal(initial.reasoningEffort, 'high');
  assert.equal(initial.fastMode, false);
  assert.equal(initial.timeoutSec, 300);
  assert.equal(initial.maxTotalTimeoutSec, 1800);
  assert.deepEqual(initial.dsh, {
    enabled: true,
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    reasoningEffort: 'off',
    mode: 'workspace-write',
    timeoutSec: 240,
    maxTotalTimeoutSec: 1800,
    maxThinkingSec: 60,
  });

  const legacyDir = freshDir('legacy-settings');
  const settingsPath = path.join(legacyDir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({ timeoutSec: 360, dsh: { timeoutSec: 480 } }));
  assert.deepEqual(readSettings(legacyDir), {
    ...initial,
    timeoutSec: 360,
    dsh: { ...initial.dsh, timeoutSec: 480 },
  });
  fs.writeFileSync(settingsPath, JSON.stringify({
    fastMode: 'true',
    timeoutSec: 600,
    maxTotalTimeoutSec: 120,
    dsh: { timeoutSec: 300, maxTotalTimeoutSec: 60, maxThinkingSec: 14, reasoningEffort: 'unknown' },
  }));
  assert.deepEqual(readSettings(legacyDir), {
    ...initial,
    timeoutSec: 600,
    maxTotalTimeoutSec: 600,
    dsh: { ...initial.dsh, timeoutSec: 300, maxTotalTimeoutSec: 300 },
  });

  const updated = updateSettings(dir, {
    enabled: false,
    model: 'gpt-6.2-astra',
    reasoningEffort: 'xhigh',
    fastMode: true,
    timeoutSec: 180,
    maxTotalTimeoutSec: 900,
    disableNodeRepl: false,
  });
  assert.deepEqual(updated, {
    enabled: false,
    model: 'gpt-6.2-astra',
    reasoningEffort: 'xhigh',
    fastMode: true,
    timeoutSec: 180,
    maxTotalTimeoutSec: 900,
    disableNodeRepl: false,
    dsh: initial.dsh,
  });
  assert.deepEqual(readSettings(dir), updated);

  assert.throws(() => updateSettings(dir, { reasoningEffort: 'super-invalid' }));
  assert.throws(() => updateSettings(dir, { timeoutSec: 5 }));
  assert.throws(() => updateSettings(dir, { enabled: 'yes' }));
  for (const fastMode of ['true', 1, null]) {
    assert.throws(() => updateSettings(dir, { fastMode }), /fastMode 必须为布尔值/);
  }

  const dshPatch = { provider: 'qwen', model: 'qwen3.7-plus', reasoningEffort: ' minimal ', mode: 'read-only', maxTotalTimeoutSec: 1200 };
  const dsh = { ...initial.dsh, ...dshPatch, reasoningEffort: 'minimal' };
  assert.deepEqual(updateSettings(dir, { dsh: dshPatch }), { ...updated, dsh });
  const partial = { ...updated, dsh: { ...dsh, enabled: false, timeoutSec: 600 } };
  assert.deepEqual(updateSettings(dir, { dsh: { enabled: false, timeoutSec: 600 } }), partial);

  assert.throws(() => updateSettings(dir, { dsh: null }), /dsh/);
  for (const [field, value] of Object.entries({
    enabled: 'yes',
    provider: ' ',
    model: '',
    mode: 'danger-full-access',
    timeoutSec: 1801,
  })) {
    assert.throws(() => updateSettings(dir, { dsh: { [field]: value } }), new RegExp(`dsh\\.${field}`));
  }
  for (const value of [59, 7201, 900.5, '900']) {
    assert.throws(() => updateSettings(dir, { maxTotalTimeoutSec: value }), /maxTotalTimeoutSec 必须/);
    assert.throws(() => updateSettings(dir, { dsh: { maxTotalTimeoutSec: value } }), /dsh\.maxTotalTimeoutSec/);
  }
  for (const value of ['none', 'ultra', ' ', 'HIGH', 3, false, null]) {
    assert.throws(() => updateSettings(dir, { dsh: { reasoningEffort: value } }), /dsh\.reasoningEffort/);
  }
  assert.deepEqual(readSettings(dir), partial);

  const raisedIdle = updateSettings(dir, { timeoutSec: 1000, dsh: { timeoutSec: 1300 } });
  assert.equal(raisedIdle.maxTotalTimeoutSec, 1000);
  assert.equal(raisedIdle.dsh.maxTotalTimeoutSec, 1300);
  assert.deepEqual(updateSettings(dir, { maxTotalTimeoutSec: 60, dsh: { maxTotalTimeoutSec: 60 } }), raisedIdle);
  assert.deepEqual(readSettings(dir), raisedIdle);
  assert.equal(updateSettings(dir, { fastMode: false }).fastMode, false);
  for (const maxThinkingSec of [0, 15, 45, 600]) {
    assert.equal(updateSettings(dir, { dsh: { maxThinkingSec } }).dsh.maxThinkingSec, maxThinkingSec);
    assert.equal(readSettings(dir).dsh.maxThinkingSec, maxThinkingSec);
  }
  for (const maxThinkingSec of [-1, 1, 14, 30.5, 601, '60', false, null]) {
    assert.throws(() => updateSettings(dir, { dsh: { maxThinkingSec } }), /dsh\.maxThinkingSec/);
  }
  assert.equal(readSettings(dir).dsh.maxThinkingSec, 600);
});

const DSH_OVERLAY_CHANNELS = [
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      qwen:',
  '        baseURL: https://dashscope.example/v1',
  '        apiKey: ${env.QWEN_API_KEY}',
  '        models:',
  '          - id: qwen3.8-flash',
  '            name: Qwen Flash',
  "          - id: 'deepseek-v4.1-flash-1017' # Keep the original ID and comment",
  '            reasoningEfforts:',
  '              high: high',
  '            compat:',
  '              maxTokensField: max_tokens',
  '      cloudflare-workers-ai:',
  '        models:',
  '          - id: "@cf/zai-org/glm-5.3-flash"',
  '            reasoningEfforts: { high: high } # Preserve inline map',
  '            compat: { supportsDeveloperRole: false, maxTokensField: max_tokens }',
  '          - id: qwen3.8-flash',
  '            reasoningEfforts: false # No thinking support',
  '          - id: deepseek-v4.1-flash-1017',
  '          - id: generic-model',
  '            reasoningEfforts: { off: null, }',
  '      ali-gateway:',
  '        baseURL: https://dashscope.example/v1',
  '        models:',
  '          - id: deepseek-alias',
  '',
].join('\n');

test('Mac bundle fallback skips non-executable entries and handles user Applications', { skip: process.platform === 'win32' }, () => {
  const user = freshDir('user-apps');
  const system = freshDir('system-apps');
  const relative = 'DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh';
  for (const [root, mode] of [[user, 0o644], [system, 0o755]]) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '', { mode });
  }
  assert.equal(findMacAppCli('dsh', [user, system]), path.join(system, relative));
  fs.chmodSync(path.join(user, relative), 0o755);
  assert.equal(findMacAppCli('dsh', [user, system]), path.join(user, relative));
  assert.equal(findMacAppCli('codex', [user, system]), null);
});

test('buildDshOverlayYaml configures both DeepSeek official plugins for the chosen effort', () => {
  for (const [provider, reasoningEffort, effort] of [
    ['deepseek-official', 'off', 'off'],
    ['deepseek-official', 'low', 'low'],
    ['deepseek-official', 'high', 'high'],
    ['deepseek-account', 'max', 'max'],
    ['deepseek-account', 'medium', 'off'],
    ['deepseek-account', '', 'off'],
    ['deepseek-account', 'invalid', 'off'],
  ]) {
    const overlay = buildDshOverlayYaml({ llmYaml: DSH_OVERLAY_CHANNELS, provider, model: 'deepseek-flash', reasoningEffort });
    const thinking = effort === 'off' ? 'disabled' : 'enabled';
    assert.equal(overlay, DSH_OVERLAY_CHANNELS + [
      '- id: llm-deepseek',
      '  name: "@deepseek-ai/dsh-llm-deepseek-api-key"',
      '  config:',
      `    thinking: ${thinking}`,
      `    reasoningEffort: ${effort}`,
      '- id: llm-deepseek-account',
      '  name: "@deepseek-ai/dsh-llm-deepseek-account"',
      '  config:',
      `    thinking: ${thinking}`,
      `    reasoningEffort: ${effort}`,
      '- id: agent-default-model',
      '  name: "@deepseek-ai/dsh-agent-default-model"',
      '  config:',
      `    provider: "${provider}"`,
      '    model: "deepseek-flash"',
      `    reasoningEffort: "${effort}"`,
      '',
    ].join('\n'));
  }
});

test('buildDshOverlayYaml patches only the selected Qwen model and preserves CRLF', () => {
  for (const [model, updatedChannels] of [
    ['qwen3.8-flash', DSH_OVERLAY_CHANNELS.replace('            name: Qwen Flash\n', [
      '            reasoningEfforts:',
      '              off: null',
      '              low: low',
      '            compat:',
      '              supportsDeveloperRole: false',
      '              thinkingFormat: qwen',
      '            name: Qwen Flash',
      '',
    ].join('\n'))],
    ['deepseek-v4.1-flash-1017', DSH_OVERLAY_CHANNELS
      .replace('              high: high\n', '              off: null\n              low: low\n              high: high\n')
      .replace('              maxTokensField: max_tokens\n', [
        '              supportsDeveloperRole: false',
        '              thinkingFormat: qwen',
        '              maxTokensField: max_tokens',
        '',
      ].join('\n'))],
  ]) {
    const llmYaml = DSH_OVERLAY_CHANNELS.replaceAll('\n', '\r\n');
    const overlay = buildDshOverlayYaml({ llmYaml, provider: 'qwen', model, reasoningEffort: 'off' });
    const [channels, agent] = overlay.split('- id: agent-default-model\r\n');
    assert.equal(channels, updatedChannels.replaceAll('\n', '\r\n'), model);
    assert.ok(agent.includes(`    provider: "qwen"\r\n    model: "${model}"\r\n    reasoningEffort: "off"\r\n`));
    assert.doesNotMatch(overlay, /(?<!\r)\n/);
  }
});

test('buildDshOverlayYaml uses gateway and model formats and extends existing inline maps', () => {
  const provider = 'cloudflare-workers-ai';
  const glm = buildDshOverlayYaml({ llmYaml: DSH_OVERLAY_CHANNELS, provider, model: '@cf/zai-org/glm-5.3-flash' });
  assert.ok(glm.startsWith(DSH_OVERLAY_CHANNELS
    .replace('{ high: high } # Preserve inline map', '{ high: high, off: null, low: low } # Preserve inline map')
    .replace('{ supportsDeveloperRole: false, maxTokensField: max_tokens }',
      '{ supportsDeveloperRole: false, maxTokensField: max_tokens, thinkingFormat: zai }')));
  assert.match(glm, /    model: "@cf\/zai-org\/glm-5\.3-flash"\n    reasoningEffort: "off"\n$/);
  for (const [targetProvider, model, format] of [
    [provider, 'deepseek-v4.1-flash-1017', 'deepseek'],
    [provider, 'generic-model', 'qwen-chat-template'],
    ['ali-gateway', 'deepseek-alias', 'qwen'],
  ]) {
    const overlay = buildDshOverlayYaml({ llmYaml: DSH_OVERLAY_CHANNELS, provider: targetProvider, model });
    assert.match(overlay, new RegExp(`supportsDeveloperRole: false\n +thinkingFormat: ${format}\n`));
    assert.match(overlay, /    reasoningEffort: "off"\n$/);
    if (model === 'generic-model') assert.ok(overlay.includes('reasoningEfforts: { off: null, low: low }'));
  }
});

test('buildDshOverlayYaml preserves channels for non-thinking or missing models', () => {
  const provider = 'cloudflare-workers-ai';
  const overlay = buildDshOverlayYaml({ llmYaml: DSH_OVERLAY_CHANNELS, provider, model: 'qwen3.8-flash', reasoningEffort: 'high' });
  const [channels, agent] = overlay.split('- id: agent-default-model\n');
  assert.equal(channels, DSH_OVERLAY_CHANNELS);
  assert.match(agent, /    model: "qwen3\.8-flash"\n$/);
  assert.doesNotMatch(agent, /reasoningEffort/);

  const missing = buildDshOverlayYaml({ llmYaml: DSH_OVERLAY_CHANNELS, provider, model: 'missing' });
  assert.ok(missing.startsWith(DSH_OVERLAY_CHANNELS + '- id: agent-default-model\n'));
});

test('buildDshOverlayYaml applies active Qwen and GLM effort mappings', () => {
  const llmYaml = DSH_OVERLAY_CHANNELS
    .replace('            name: Qwen Flash\n', [
      '            name: Qwen Flash',
      '            reasoningEfforts:',
      '              low: light',
      '              off: disabled',
      '            compat:',
      '              supportsDeveloperRole: true',
      '              thinkingFormat: qwen-chat-template',
      '',
    ].join('\n'))
    .replace('{ high: high } # Preserve inline map', '{ high: extended, off: disabled } # Preserve inline map');
  for (const effort of ['low', 'high', 'max', 'medium']) {
    const qwen = buildDshOverlayYaml({ llmYaml, provider: 'qwen', model: 'qwen3.8-flash', reasoningEffort: effort });
    const [qwenChannels, qwenAgent] = qwen.split('- id: agent-default-model\n');
    assert.equal(qwenChannels, llmYaml.replace('              low: light\n              off: disabled\n',
      (effort === 'low' ? '' : `              ${effort}: ${effort}\n`) + '              low: light\n              off: null\n'));
    assert.ok(qwenAgent.endsWith(`    provider: "qwen"\n    model: "qwen3.8-flash"\n    reasoningEffort: "${effort}"\n`));

    const provider = 'cloudflare-workers-ai';
    const model = '@cf/zai-org/glm-5.3-flash';
    const glm = buildDshOverlayYaml({ llmYaml, provider, model, reasoningEffort: effort });
    const [glmChannels, glmAgent] = glm.split('- id: agent-default-model\n');
    const newMapping = effort === 'high' ? '' : `, ${effort}: ${effort}`;
    assert.equal(glmChannels, llmYaml
      .replace('{ high: extended, off: disabled }', `{ high: extended, off: null${newMapping} }`)
      .replace('maxTokensField: max_tokens }', 'maxTokensField: max_tokens, thinkingFormat: zai }'));
    assert.ok(glmAgent.endsWith(`    provider: "${provider}"\n    model: "${model}"\n    reasoningEffort: "${effort}"\n`));
  }
});

test('readDshCatalog reads local provider reasoning capabilities and the desktop default', () => {
  const catalog = readDshCatalog();
  assert.equal(catalog.installed, true);
  assert.equal(catalog.dshHome, TEST_HOMES.DSH_HOME);
  assert.deepEqual(catalog.desktopDefault, { provider: 'qwen', model: 'qwen-reasoning', reasoningEffort: 'max' });
  const officialEffort = { reasoningSupported: true, efforts: ['off', 'low', 'high', 'max'], defaultEffort: 'high' };
  for (const providerId of ['deepseek-official', 'deepseek-account']) {
    const models = catalog.providers.find(({ id }) => id === providerId)?.models;
    assert.ok(models?.length, providerId);
    for (const { id, name, ...capabilities } of models) {
      assert.ok(id && name);
      assert.deepEqual(capabilities, officialEffort);
    }
  }
  const unsupportedEffort = { reasoningSupported: false, efforts: [], defaultEffort: null };
  const qwen = catalog.providers.find(({ id }) => id === 'qwen');
  assert.equal(qwen?.displayName, 'Qwen Fixture');
  const getModel = (modelId) => qwen.models.find(({ id }) => id === modelId);
  assert.deepEqual(getModel('qwen3.8-flash'), { id: 'qwen3.8-flash', name: 'Qwen Flash Fixture', ...officialEffort });
  assert.deepEqual(getModel('qwen-reasoning'), {
    id: 'qwen-reasoning', name: 'qwen-reasoning',
    reasoningSupported: true, efforts: ['off', 'minimal', 'high', 'max'], defaultEffort: 'high',
  });
  assert.deepEqual(getModel('qwen-flow'), {
    id: 'qwen-flow', name: 'qwen-flow',
    reasoningSupported: true, efforts: ['off', 'medium', 'xhigh'], defaultEffort: 'medium',
  });
  assert.deepEqual(getModel('qwen-false'), { id: 'qwen-false', name: 'qwen-false', ...unsupportedEffort });
  for (const id of ['qwen-empty', 'qwen-sequence', 'qwen-scalar']) {
    assert.deepEqual(getModel(id), { id, name: id, ...officialEffort });
  }

  const ledgerHome = freshDir('dsh-ledger');
  fs.writeFileSync(path.join(ledgerHome, '.dshw-usage.json'), JSON.stringify({ events: [
    { provider: 'deepseek-account', model: 'account-ledger-model' },
    { provider: 'deepseek-official', model: 'official-ledger-model' },
    { provider: 'compatible', model: 'compatible-ledger-model' },
    { model: 'qwen-ledger-model' },
  ] }));
  const ledgerCatalog = readDshCatalog(ledgerHome);
  assert.equal(ledgerCatalog.desktopDefault, null);
  for (const [provider, id, effort] of [
    ['deepseek-account', 'account-ledger-model', officialEffort],
    ['deepseek-official', 'official-ledger-model', officialEffort],
    ['compatible', 'compatible-ledger-model', officialEffort],
    ['qwen', 'qwen-ledger-model', officialEffort],
  ]) {
    const models = ledgerCatalog.providers.find((entry) => entry.id === provider)?.models;
    assert.deepEqual(models?.find((entry) => entry.id === id), { id, name: id, ...effort });
  }
});

test('readDshUsage reads numeric balance and daily usage from the local ledger', () => {
  const usage = readDshUsage();
  assert.equal(usage.available, true);
  assert.equal(usage.balance, 8.25);
  assert.equal(usage.todayUsage, 0.125);
  assert.equal(usage.currency, 'CNY');
  assert.equal(usage.date, '2026-10-08');
  assert.deepEqual(usage.recentModels, ['qwen3.8-flash', 'deepseek-flash']);
  assert.equal(usage.source, 'local-ledger');
  assert.equal(usage.warning, null);
  assert.ok(['peak', 'valley'].includes(usage.pricingTier.tier));
});

test('DeepSeek pricing follows Beijing boundaries, weekends and 2026 public holidays', () => {
  const peak = getDeepSeekPricingTier(Date.parse('2026-09-28T09:00:00+08:00'));
  assert.deepEqual(peak, {
    tier: 'peak',
    isPeak: true,
    label: '峰价',
    multiplier: 2,
    reason: '工作日高峰 (09:00-12:00 / 14:00-18:00)',
    nextChangeAt: '2026-09-28T04:00:00.000Z',
    nextTier: 'valley',
    nextLabel: '谷价',
  });

  for (const [time, reason, next] of [
    ['2026-09-28T08:59:59+08:00', '空闲时段', '2026-09-28T01:00:00.000Z'],
    ['2026-09-28T12:00:00+08:00', '空闲时段', '2026-09-28T06:00:00.000Z'],
    ['2026-10-09T18:00:00+08:00', '空闲时段', '2026-10-12T01:00:00.000Z'],
    ['2026-10-10T10:00:00+08:00', '周末全天谷价', '2026-10-12T01:00:00.000Z'],
    ['2026-10-01T10:00:00+08:00', '法定节假日全天谷价', '2026-10-08T01:00:00.000Z'],
    ['2026-10-07T23:59:59+08:00', '法定节假日全天谷价', '2026-10-08T01:00:00.000Z'],
  ]) {
    assert.deepEqual(getDeepSeekPricingTier(Date.parse(time)), {
      tier: 'valley',
      isPeak: false,
      label: '谷价',
      multiplier: 1,
      reason,
      nextChangeAt: next,
      nextTier: 'peak',
      nextLabel: '峰价',
    }, time);
  }
  const afternoon = getDeepSeekPricingTier(Date.parse('2026-09-28T14:00:00+08:00'));
  assert.equal(afternoon.tier, 'peak');
  assert.equal(afternoon.nextChangeAt, '2026-09-28T10:00:00.000Z');
});

test('DeepSeek pricing uses the 2027 official holidays and treats make-up weekends as weekends', () => {
  const holiday = '法定节假日全天谷价';
  const weekend = '周末全天谷价';
  assert.equal(getChineseHolidaySchedule(2027).source, 'official');
  for (const [day, reason, nextDay] of [
    ['01-01', holiday, '01-04'],
    ['01-31', weekend, '02-01'],
    ['02-05', holiday, '02-15'],
    ['02-13', holiday, '02-15'],
    ['02-14', weekend, '02-15'],
    ['04-05', holiday, '04-06'],
    ['05-05', holiday, '05-06'],
    ['05-08', weekend, '05-10'],
    ['06-09', holiday, '06-10'],
    ['09-15', holiday, '09-16'],
    ['09-26', weekend, '09-27'],
    ['10-01', holiday, '10-08'],
    ['10-07', holiday, '10-08'],
    ['10-09', weekend, '10-11'],
  ]) {
    const pricing = getDeepSeekPricingTier(Date.parse(`2027-${day}T10:00:00+08:00`));
    assert.equal(pricing.tier, 'valley', day);
    assert.equal(pricing.reason, reason, day);
    assert.equal(pricing.nextChangeAt, `2027-${nextDay}T01:00:00.000Z`, day);
    assert.equal(getDeepSeekPricingTier(Date.parse(pricing.nextChangeAt)).tier, 'peak', nextDay);
  }
  const yearEnd = getDeepSeekPricingTier(Date.parse('2026-12-31T18:00:00+08:00'));
  assert.equal(yearEnd.nextChangeAt, '2027-01-04T01:00:00.000Z');
});

test('DeepSeek pricing uses verified lunar festival dates for 2028–2035', () => {
  assert.deepEqual(getChineseHolidaySchedule(2028), {
    source: 'estimated',
    ranges: [
      ['2028-01-01', '2028-01-01'],
      ['2028-01-25', '2028-02-01'],
      ['2028-04-04', '2028-04-04'],
      ['2028-05-01', '2028-05-05'],
      ['2028-05-28', '2028-05-28'],
      ['2028-10-03', '2028-10-03'],
      ['2028-10-01', '2028-10-07'],
    ],
  });
  for (const day of [
    '2028-01-25', '2028-02-01', '2028-04-04', '2028-05-01', '2028-10-01',
    '2029-02-13', '2029-04-04', '2030-02-02', '2030-02-03', '2030-04-05',
    '2031-01-23', '2032-02-11', '2033-01-31', '2034-02-19', '2035-02-08',
  ]) {
    const pricing = getDeepSeekPricingTier(Date.parse(`${day}T10:00:00+08:00`));
    assert.equal(pricing.tier, 'valley', day);
    assert.equal(pricing.reason, '法定节假日全天谷价（历法推算）', day);
  }
  assert.equal(getDeepSeekPricingTier(Date.parse('2028-02-02T09:00:00+08:00')).tier, 'peak');
});

test('DeepSeek pricing estimates holidays with the offline calendar beyond 2035', () => {
  assert.deepEqual(getChineseHolidaySchedule(2038), {
    source: 'estimated',
    ranges: [
      ['2038-01-01', '2038-01-01'],
      ['2038-02-03', '2038-02-10'],
      ['2038-04-05', '2038-04-05'],
      ['2038-05-01', '2038-05-05'],
      ['2038-06-07', '2038-06-07'],
      ['2038-09-13', '2038-09-13'],
      ['2038-10-01', '2038-10-07'],
    ],
  });
  for (const day of ['01-01', '02-04', '04-05', '05-01', '06-07', '09-13', '10-01']) {
    const now = Date.parse(`2038-${day}T10:00:00+08:00`);
    const pricing = getDeepSeekPricingTier(now);
    assert.equal(pricing.tier, 'valley', day);
    assert.equal(pricing.reason, '法定节假日全天谷价（历法推算）', day);
    const nextChange = Date.parse(pricing.nextChangeAt);
    assert.ok(nextChange > now, day);
    assert.equal(getDeepSeekPricingTier(nextChange).tier, 'peak', day);
  }
  assert.ok(getChineseHolidaySchedule(2100).ranges.some(([start]) => start === '2100-04-05'));
});

test('DeepSeek pricing replaces a whole year with valid custom entries and caps searches at 60 days', () => {
  const customHolidays = {
    2027: ['2027-01-04', ['2027-02-02', '2027-02-01'], ['2027-1-05', '2027-01-06'], null],
    2028: [['2028-01-01', '2028-12-31']],
  };
  assert.deepEqual(getChineseHolidaySchedule(2027, customHolidays), {
    source: 'custom', ranges: [['2027-01-04', '2027-01-04']],
  });
  const formerHoliday = getDeepSeekPricingTier(Date.parse('2027-01-01T10:00:00+08:00'), { customHolidays });
  assert.equal(formerHoliday.tier, 'peak');
  const longHoliday = getDeepSeekPricingTier(Date.parse('2028-01-01T10:00:00+08:00'), { customHolidays });
  assert.equal(longHoliday.reason, '法定节假日全天谷价');
  assert.equal(longHoliday.nextChangeAt, null);
});

test('DSH usage and dashboard apply holidays.json and silently fall back if it is damaged', async (t) => {
  const dshHome = freshDir('dsh-custom-holidays');
  const dataDir = freshDir('custom-holidays');
  const file = path.join(dataDir, 'holidays.json');
  const customReason = '法定节假日全天谷价';
  let now = Date.parse('2028-01-02T10:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  fs.writeFileSync(file, JSON.stringify({
    2028: [['2028-01-01', '2028-01-03'], '2028-06-09', ['2028-13-3', '2028-13-4']],
    2029: ['invalid'],
    '02028': [['2028-01-01', '2028-12-31']],
  }));
  fs.writeFileSync(path.join(dshHome, '.credentials.yaml'), 'refs:\n  DEEPSEEK_API_KEY: fixture-api-key\n');
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({ balance_infos: [
    { currency: 'CNY', total_balance: '4', topped_up_balance: '4', granted_balance: '0' },
  ] }));

  assert.equal(readDshUsage(dshHome).pricingTier.reason, '周末全天谷价');
  assert.equal(readDshUsage(dshHome, { dataDir }).pricingTier.reason, customReason);
  now = Date.parse('2028-06-09T10:00:00+08:00');
  assert.equal(readDshUsage(dshHome, { dataDir }).pricingTier.reason, customReason);

  const availability = {
    codex: { installed: false, hasLocalData: false },
    dsh: { installed: true, hasLocalData: true },
  };
  const options = { dshHome, availability };
  const local = await getDashboardState(dataDir, options);
  assert.equal(local.dshUsage.pricingTier.reason, customReason);
  assert.equal(fetchMock.mock.callCount(), 0);
  const live = await getDashboardState(dataDir, { ...options, refreshDshBalance: true });
  assert.equal(live.dshUsage.source, 'live-api');
  assert.equal(live.dshUsage.pricingTier.reason, customReason);
  assert.equal(fetchMock.mock.callCount(), 1);
  const cooled = await refreshDshUsage(dshHome, { dataDir });
  assert.match(cooled.warning, /秒后刷新/);
  assert.equal(cooled.pricingTier.reason, customReason);

  now = Date.parse('2029-01-01T10:00:00+08:00');
  assert.equal(readDshUsage(dshHome, { dataDir }).pricingTier.reason, '法定节假日全天谷价（历法推算）');
  fs.writeFileSync(file, '{"2028": [');
  now = Date.parse('2028-01-25T10:00:00+08:00');
  const fallback = readDshUsage(dshHome, { dataDir });
  assert.equal(fallback.pricingTier.reason, '法定节假日全天谷价（历法推算）');
  assert.equal(fallback.warning, null);
});

test('DSH refresh prefers account wallets and falls back to the API or local ledger', async (t) => {
  const dshHome = freshDir('dsh-live');
  const ledgerPath = path.join(dshHome, '.dshw-usage.json');
  const ledger = JSON.stringify({ lastBalance: 3, todayUsage: 0.125, date: '2026-10-08', events: [{ model: 'deepseek-flash' }] });
  fs.writeFileSync(ledgerPath, ledger);
  fs.writeFileSync(path.join(dshHome, '.credentials.yaml'), [
    'records:',
    '  "deepseek-account-platform/default":',
    '    payload:',
    '      token: "fixture-account-token"',
    '      issuer: https://platform.deepseek.com',
    'refs:',
    '  DEEPSEEK_API_KEY: fixture-api-key',
  ].join('\n'));

  let now = Date.parse('2026-10-08T10:00:00+08:00');
  t.mock.method(Date, 'now', () => now);
  let accountWorks = true;
  let apiWorks = true;
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === 'https://platform.deepseek.com/api/v0/users/get_user_summary' && accountWorks) {
      return Response.json({ code: 0, data: { biz_code: 0, biz_data: {
        normal_wallets: [{ currency: 'USD', balance: '100' }, { currency: 'CNY', balance: '1.2345678' }],
        bonus_wallets: [{ currency: 'CNY', balance: '0.25' }, { currency: 'CNY', balance: '0.5' }],
      } } });
    }
    if (url === 'https://api.deepseek.com/user/balance' && apiWorks) {
      return Response.json({ balance_infos: [
        { currency: 'USD', total_balance: '9.25', topped_up_balance: '8', granted_balance: '1.25' },
      ] });
    }
    throw new Error('simulated request failure');
  });

  const pending = refreshDshUsage(dshHome);
  const concurrent = await refreshDshUsage(dshHome);
  assert.equal(concurrent.source, 'local-ledger');
  assert.match(concurrent.warning, /正在刷新/);
  const account = await pending;
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.equal(account.source, 'live-account');
  assert.equal(account.currency, 'CNY');
  assert.equal(account.balance, 1.984568);
  assert.equal(account.rechargeBalance, 1.2345678);
  assert.equal(account.bonusBalance, 0.75);
  assert.equal(account.todayUsage, 0.125);
  assert.equal(account.date, '2026-10-08');
  assert.deepEqual(account.recentModels, ['deepseek-flash']);
  assert.equal(account.warning, null);

  now += 14_999;
  const cooled = await refreshDshUsage(dshHome);
  assert.equal(cooled.source, 'local-ledger');
  assert.equal(cooled.balance, 3);
  assert.match(cooled.warning, /1 秒后/);
  assert.equal(fetchMock.mock.callCount(), 1);

  now += 1;
  accountWorks = false;
  const api = await refreshDshUsage(dshHome);
  assert.equal(api.source, 'live-api');
  assert.equal(api.currency, 'USD');
  assert.equal(api.ledgerCurrency, 'CNY');
  assert.equal(api.balance, 9.25);
  assert.equal(api.rechargeBalance, 8);
  assert.equal(api.bonusBalance, 1.25);
  assert.equal(fetchMock.mock.callCount(), 3);

  now += 15_000;
  apiWorks = false;
  const failed = await refreshDshUsage(dshHome);
  assert.equal(failed.source, 'local-ledger');
  assert.match(failed.warning, /实时余额刷新失败/);
  assert.doesNotMatch(JSON.stringify(failed), /simulated request failure|fixture-account-token|fixture-api-key/);
  now += 2_999;
  assert.match((await refreshDshUsage(dshHome)).warning, /1 秒后/);
  assert.equal(fetchMock.mock.callCount(), 5);
  now += 1;
  await refreshDshUsage(dshHome);
  assert.equal(fetchMock.mock.callCount(), 7);
  assert.equal(fs.readFileSync(ledgerPath, 'utf8'), ledger);
});

test('model catalog detects priority and legacy fast tiers', () => {
  const codexHome = freshDir('models-fast');
  fs.writeFileSync(path.join(codexHome, 'models_cache.json'), JSON.stringify({ models: [
    { slug: 'priority-model', service_tiers: [{ id: 'priority', description: '1.5x speed' }] },
    { slug: 'legacy-model', additional_speed_tiers: ['fast'] },
    { slug: 'standard-model', service_tiers: [{ id: 'default' }] },
  ] }));
  const models = readModelsCatalog(codexHome);
  const tiers = Object.fromEntries(models.map(({ slug, supportsFast, fastTierDescription }) =>
    [slug, [supportsFast, fastTierDescription]]));
  assert.deepEqual(tiers, {
    'priority-model': [true, '1.5x speed'],
    'legacy-model': [true, null],
    'standard-model': [false, null],
  });
});

test('readModelsCatalog reads the cache under CODEX_HOME', () => {
  const models = readModelsCatalog();
  assert.deepEqual(models.map(({ slug }) => slug), ['gpt-6.2-sol']);
  const [sol] = models;
  assert.equal(sol.displayName, 'GPT-6.2 Sol Fixture');
  assert.equal(sol.defaultEffort, 'high');
  assert.deepEqual(sol.efforts.map(({ effort }) => effort), ['high', 'ultra']);
});

test('resolveCodexHome honors explicit paths, environment overrides and the home default', () => {
  const explicitHome = path.join(TEST_ROOT, 'explicit');
  assert.equal(resolveCodexHome(explicitHome), explicitHome);
  assert.equal(resolveCodexHome(), TEST_HOMES.CODEX_HOME);
  delete process.env.CODEX_HOME;
  try {
    assert.equal(resolveCodexHome(), path.join(os.homedir(), '.codex'));
  } finally {
    process.env.CODEX_HOME = TEST_HOMES.CODEX_HOME;
  }
});

test('readCodexQuota reads local session 5h & weekly rate limits passively', async () => {
  const quota = await readCodexQuota(undefined, { refreshLive: false });
  assert.equal(quota.source, 'local-session');
  assert.equal(quota.available, true);
  assert.equal(quota.planType, 'plus');
  assert.equal(quota.updatedAt, '2026-10-08T02:00:00.000Z');
  assert.equal(quota.fiveHour.remainingPercent, 75);
  assert.equal(quota.weekly.remainingPercent, 60);
  assert.equal(quota.fiveHour.windowMinutes, 300);
  assert.equal(quota.weekly.windowMinutes, 10080);
});

test('buildQuotaPayload puts a lone weekly primary window under weekly', () => {
  const quota = buildQuotaPayload(
    { primary: { usedPercent: 90, windowDurationMins: 10080, resetsAt: 1791511200 }, secondary: null },
    { source: 'live-rpc', updatedAt: '2026-10-08T02:00:00.000Z' },
  );
  assert.equal(quota.fiveHour, null);
  assert.equal(quota.weekly.remainingPercent, 10);
  assert.equal(quota.weekly.windowMinutes, 10080);
});

test('buildQuotaPayload infers a weekly window from a far-future resetsAt', () => {
  const updatedAt = '2026-10-08T02:00:00.000Z';
  const refSeconds = Math.floor(Date.parse(updatedAt) / 1000);
  const quota = buildQuotaPayload(
    { primary: { usedPercent: 20, resetsAt: refSeconds + 22 * 60 * 60 }, secondary: null },
    { source: 'local-session', updatedAt },
  );
  assert.equal(quota.fiveHour, null);
  assert.equal(quota.weekly.windowMinutes, null);
  assert.equal(quota.weekly.remainingPercent, 80);

  const near = buildQuotaPayload(
    { primary: { usedPercent: 20, resetsAt: refSeconds + 2 * 60 * 60 }, secondary: null },
    { source: 'local-session', updatedAt },
  );
  assert.equal(near.weekly, null);
  assert.equal(near.fiveHour.remainingPercent, 80);
});

test('buildQuotaPayload maps lone primary/secondary 5h windows to fiveHour', () => {
  const fromPrimary = buildQuotaPayload(
    { primary: { used_percent: 30, window_minutes: 300 } },
    { source: 'local-session', updatedAt: '2026-10-08T02:00:00.000Z' },
  );
  assert.equal(fromPrimary.fiveHour.windowMinutes, 300);
  assert.equal(fromPrimary.weekly, null);

  const fromSecondary = buildQuotaPayload(
    { secondary: { used_percent: 30, window_minutes: 300 } },
    { source: 'local-session', updatedAt: '2026-10-08T02:00:00.000Z' },
  );
  assert.equal(fromSecondary.fiveHour.windowMinutes, 300);
  assert.equal(fromSecondary.weekly, null);
});

test('buildQuotaPayload converts second-based window fields to minutes', () => {
  const quota = buildQuotaPayload(
    { primary: { used_percent: 12, window_seconds: 604800 }, secondary: null },
    { source: 'local-session', updatedAt: '2026-10-08T02:00:00.000Z' },
  );
  assert.equal(quota.fiveHour, null);
  assert.equal(quota.weekly.windowMinutes, 10080);
});

test('buildQuotaPayload swaps reversed windows so weekly lands in weekly', () => {
  const quota = buildQuotaPayload(
    {
      primary: { used_percent: 40, window_minutes: 10080 },
      secondary: { used_percent: 25, window_minutes: 300 },
    },
    { source: 'live-rpc', updatedAt: '2026-10-08T02:00:00.000Z' },
  );
  assert.equal(quota.fiveHour.remainingPercent, 75);
  assert.equal(quota.fiveHour.windowMinutes, 300);
  assert.equal(quota.weekly.remainingPercent, 60);
  assert.equal(quota.weekly.windowMinutes, 10080);
});

test('readCodexQuota maps a weekly-only local session primary to weekly', async () => {
  const codexHome = freshDir('weekly-only-codex-home');
  const sessions = path.join(codexHome, 'sessions', '2026', '10', '08');
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, 'rollout-weekly-only.jsonl'), JSON.stringify({
    timestamp: '2026-10-08T02:00:00.000Z',
    type: 'event_msg',
    payload: {
      type: 'token_count',
      rate_limits: {
        plan_type: 'plus',
        primary: { used_percent: 35, window_minutes: 10080 },
        secondary: null,
      },
    },
  }) + '\n');

  const quota = await readCodexQuota(codexHome, { refreshLive: false });
  assert.equal(quota.source, 'local-session');
  assert.equal(quota.available, true);
  assert.equal(quota.fiveHour, null);
  assert.equal(quota.weekly.windowMinutes, 10080);
  assert.equal(quota.weekly.remainingPercent, 65);
});

test('Windows CLI discovery skips POSIX and PowerShell shims and ranks runnable suffixes', () => {
  const npmDir = freshDir('npm');
  const shim = path.join(npmDir, 'codex');
  const ps1 = shim + '.ps1';
  const cmd = shim + '.cmd';
  const bat = shim + '.bat';
  const com = shim + '.com';
  const exe = shim + '.EXE';
  const earlierCmd = path.join(freshDir('earlier-path'), 'codex.cmd');
  const directory = path.join(npmDir, 'directory.exe');

  fs.writeFileSync(shim, '#!/bin/sh\n');
  for (const file of [ps1, cmd, bat, com, exe, earlierCmd]) fs.writeFileSync(file, '');
  fs.mkdirSync(directory);

  assert.equal(pickCliCandidate(['', shim, ps1, directory], 'win32'), null);
  assert.equal(pickCliCandidate([shim, ps1, bat, cmd], 'win32'), cmd);
  assert.equal(pickCliCandidate([bat, earlierCmd, cmd], 'win32'), earlierCmd);
  assert.equal(pickCliCandidate([cmd, bat, com], 'win32'), com);
  assert.equal(pickCliCandidate([cmd, com, exe], 'win32'), exe);
  assert.equal(pickCliCandidate(['', shim, cmd], 'linux'), shim);
});

test('Windows CLI overrides resolve extensionless and PowerShell paths to runnable siblings', () => {
  const shim = path.join(freshDir('codex-override'), 'codex');
  const ps1 = shim + '.ps1';
  const cmd = shim + '.cmd';
  const exe = shim + '.exe';

  fs.writeFileSync(shim, '#!/bin/sh\n');
  fs.writeFileSync(ps1, '');
  assert.equal(resolveCliCandidate(shim, 'win32'), null);
  assert.equal(resolveCliCandidate(shim, 'linux'), shim);
  fs.writeFileSync(cmd, '');
  assert.equal(resolveCliCandidate(shim, 'win32'), cmd);
  assert.equal(resolveCliCandidate(ps1, 'win32'), cmd);
  assert.equal(resolveCliCandidate(exe, 'win32'), null);
  fs.writeFileSync(exe, '');
  assert.equal(resolveCliCandidate(shim, 'win32'), exe);
  assert.equal(resolveCliCandidate(ps1, 'win32'), exe);
  assert.equal(resolveCliCandidate(cmd, 'win32'), cmd);
});

test('Codex app-server launches native Windows and non-Windows binaries directly', () => {
  const dir = freshDir('codex-direct');
  const env = { CODEX_HOME: dir };
  for (const [platform, exe] of [['win32', 'codex.exe'], ['linux', 'codex.cmd']]) {
    const command = path.join(dir, exe);
    const launch = resolveCodexAppServerSpawn(command, env, { platform });
    assert.deepEqual(launch, {
      command,
      args: ['app-server'],
      env,
      windowsVerbatimArguments: false,
      mode: 'direct',
    });
    assert.notEqual(launch.env, env);
  }
});

test('Codex app-server launches the official npm entry point with Node', () => {
  const dir = freshDir('codex-npm-shim');
  const exe = path.join(dir, 'codex.cmd');
  const codexJs = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  const env = { CODEX_HOME: dir };
  fs.mkdirSync(path.dirname(codexJs), { recursive: true });
  fs.writeFileSync(codexJs, '');

  assert.deepEqual(resolveCodexAppServerSpawn(exe, env, { platform: 'win32' }), {
    command: process.execPath,
    args: [codexJs, 'app-server'],
    env,
    windowsVerbatimArguments: false,
    mode: 'node-script',
  });
});

test('Codex app-server wraps standalone Windows shims with fixed cmd.exe arguments', () => {
  const dir = freshDir('codex shim & (standalone)');
  const exe = path.join(dir, 'codex.cmd');
  const bat = path.join(dir, 'codex.BAT');
  const env = { CODEX_HOME: dir };
  const options = { platform: 'win32' };

  assert.deepEqual(resolveCodexAppServerSpawn(exe, env, options), {
    command: 'cmd.exe',
    args: ['/d', '/v:off', '/s', '/c', '""%AGENT_DESK_CODEX_BIN%" app-server"'],
    env: { ...env, AGENT_DESK_CODEX_BIN: exe },
    windowsVerbatimArguments: true,
    mode: 'cmd-wrapper',
  });
  assert.equal(resolveCodexAppServerSpawn(bat, { COMSPEC: 'custom-cmd.exe' }, options).command, 'custom-cmd.exe');
  assert.equal(
    resolveCodexAppServerSpawn(bat, { ComSpec: 'preferred.exe', COMSPEC: 'other.exe' }, options).command,
    'preferred.exe',
  );
  assert.deepEqual(env, { CODEX_HOME: dir });

  for (const character of ['\r', '\n', '\0', '"']) {
    const invalid = path.join(dir, 'bad' + character + '.cmd');
    assert.throws(() => resolveCodexAppServerSpawn(invalid, env, options), /路径包含无效字符/);
  }
});

const mockCodexAppServer = String.raw`
const assert = require('node:assert/strict');
const { createInterface } = require('node:readline');
assert.deepEqual(process.argv.slice(2), ['app-server']);

let initialized = false;
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'notifications/initialized') {
    initialized = true;
    return;
  }
  let result = {};
  if (method === 'initialize') {
    assert.equal(params.clientInfo.version, '1.4.0');
  } else {
    assert.equal(method, 'account/rateLimits/read');
    assert.ok(initialized);
    result = {
      rateLimits: {
        planType: 'plus',
        primary: { usedPercent: 12, windowDurationMins: 300 },
        secondary: { usedPercent: 36, windowDurationMins: 10080 },
      },
    };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
});
`;

for (const mode of ['node-script', 'cmd-wrapper']) {
  test(`Windows live Codex quota works through ${mode}`, { skip: process.platform !== 'win32' }, async (t) => {
    const dir = freshDir(mode === 'node-script' ? 'codex-npm-global' : 'codex shim & (standalone) ! %SystemRoot%');
    const home = freshDir('live-codex-home');
    const shim = path.join(dir, 'codex');
    const cmd = shim + '.cmd';

    if (mode === 'node-script') {
      const codexJs = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      fs.mkdirSync(path.dirname(codexJs), { recursive: true });
      fs.writeFileSync(codexJs, mockCodexAppServer);
      fs.writeFileSync(shim, '#!/bin/sh\nexit 98\n');
      fs.writeFileSync(cmd, '@exit /b 99\r\n');
    } else {
      fs.writeFileSync(path.join(dir, 'mock-app-server.cjs'), mockCodexAppServer);
      fs.writeFileSync(cmd, '@echo off\r\n"%AGENT_DESK_TEST_NODE%" "%~dp0mock-app-server.cjs" %*\r\n');
    }

    const env = {
      CODEX_BIN: mode === 'node-script' ? shim : cmd,
      AGENT_DESK_TEST_NODE: process.execPath,
    };
    const previousEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
    t.after(() => {
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    Object.assign(process.env, env);

    // Isolate the module-level live refresh cooldown for each scenario.
    const backendUrl = new URL('../src/backend.mjs', import.meta.url);
    backendUrl.searchParams.set('fixture', mode);
    const backend = await import(backendUrl);
    const quota = await backend.readCodexQuota(home, { refreshLive: true });
    assert.equal(quota.source, 'live-rpc', quota.warning);
    assert.equal(quota.available, true);
    assert.equal(quota.planType, 'plus');
    assert.equal(quota.fiveHour.remainingPercent, 88);
    assert.equal(quota.weekly.remainingPercent, 64);
  });
}

test('syncGlobalConfig edits top-level keys only and preserves all sections verbatim', () => {
  const fakeCodex = freshDir('codex-toml');
  const projectTable = `[projects.${JSON.stringify(path.join(TEST_ROOT, 'example-project'))}]`;
  const sampleToml = [
    'model = "gpt-6.2-sol"',
    'model_reasoning_effort = "high"',
    'service_tier = "priority"',
    '',
    '[windows]',
    'sandbox = "elevated"',
    'service_tier = "section-value"',
    '',
    '[mcp_servers.node_repl]',
    'startup_timeout_sec = 120',
    '',
    projectTable,
    'trust_level = "trusted"',
    '',
  ].join('\r\n');

  const cfgPath = path.join(fakeCodex, 'config.toml');
  fs.writeFileSync(cfgPath, sampleToml, 'utf8');

  const res = syncGlobalConfig(fakeCodex, { model: 'gpt-6.2-astra', reasoningEffort: 'medium' });
  assert.equal(res.synced, true);
  assert.ok(fs.existsSync(path.join(fakeCodex, 'config.toml.codex-desk.bak')));

  const afterText = fs.readFileSync(cfgPath, 'utf8');
  assert.ok(afterText.includes('model = "gpt-6.2-astra"'));
  assert.ok(afterText.includes('model_reasoning_effort = "medium"'));
  assert.ok(afterText.includes('service_tier = "priority"'));
  assert.ok(afterText.includes('[mcp_servers.node_repl]\r\nstartup_timeout_sec = 120'));
  assert.ok(afterText.includes(projectTable + '\r\ntrust_level = "trusted"'));

  const parsed = readGlobalConfig(fakeCodex);
  assert.equal(parsed.model, 'gpt-6.2-astra');
  assert.equal(parsed.reasoningEffort, 'medium');
  assert.equal(parsed.serviceTier, 'priority');
  assert.equal(parsed.fastMode, true);

  const options = { model: parsed.model, reasoningEffort: parsed.reasoningEffort };
  const sections = sampleToml.slice(sampleToml.indexOf('[windows]'));
  for (const [fastMode, tier] of [[false, 'default'], [true, 'priority']]) {
    const result = syncGlobalConfig(fakeCodex, { ...options, fastMode });
    assert.equal(result.globalConfig.fastMode, fastMode);
    assert.equal(result.globalConfig.serviceTier, tier);
    const content = fs.readFileSync(cfgPath, 'utf8');
    assert.equal(content.slice(content.indexOf('[windows]')), sections);
  }
  assert.throws(() => syncGlobalConfig(fakeCodex, { ...options, fastMode: 'true' }), /fastMode/);
});

test('agent availability reports CLI and local data independently', () => {
  const codexHome = freshDir('detect-codex');
  const dshHome = freshDir('detect-dsh');
  const options = { codexHome, dshHome, codexInstalled: false, dshInstalled: true };
  assert.deepEqual(detectAgentAvailability(options), {
    codex: { installed: false, hasLocalData: false },
    dsh: { installed: true, hasLocalData: false },
  });

  fs.mkdirSync(path.join(codexHome, 'sessions'));
  fs.writeFileSync(path.join(dshHome, '.credentials.yaml'), '');
  assert.deepEqual(detectAgentAvailability(options), {
    codex: { installed: false, hasLocalData: true },
    dsh: { installed: true, hasLocalData: true },
  });
});

for (const [name, codexInstalled, dshInstalled] of [
  ['DSH only', false, true],
  ['Codex only', true, false],
  ['both CLIs', true, true],
  ['neither CLI', false, false],
]) {
  test('dashboard initializes settings with ' + name, async () => {
    const dataDir = freshDir('first-settings');
    const availability = {
      codex: { installed: codexInstalled, hasLocalData: codexInstalled },
      dsh: { installed: dshInstalled, hasLocalData: dshInstalled },
    };
    const state = await getDashboardState(dataDir, { availability });
    const file = path.join(dataDir, 'settings.json');
    assert.deepEqual(state.availability, availability);
    if (codexInstalled !== dshInstalled) {
      assert.equal(state.settings.enabled, codexInstalled);
      assert.equal(state.settings.dsh.enabled, dshInstalled);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), state.settings);
    } else {
      assert.equal(state.settings.enabled, true);
      assert.equal(state.settings.dsh.enabled, true);
      assert.equal(fs.existsSync(file), false);
    }
  });
}

test('dashboard preserves manually saved settings when only one CLI is installed', async () => {
  const dataDir = freshDir('saved-settings');
  const file = path.join(dataDir, 'settings.json');
  const saved = '{ "enabled": true, "theme": "ink", "dsh": { "enabled": false } }\r\n';
  fs.writeFileSync(file, saved);
  const state = await getDashboardState(dataDir, {
    availability: {
      codex: { installed: false, hasLocalData: false },
      dsh: { installed: true, hasLocalData: true },
    },
  });
  assert.equal(state.settings.enabled, true);
  assert.equal(state.settings.dsh.enabled, false);
  assert.equal(fs.readFileSync(file, 'utf8'), saved);
});

test('dashboard compares explicit tiers and sync inserts a missing tier before the tables', async () => {
  const codexHome = freshDir('codex-toml-no-tier');
  const dataDir = freshDir('dashboard-settings');
  const cfgPath = path.join(codexHome, 'config.toml');
  const top = 'model = "gpt-6.2-sol"\nmodel_reasoning_effort = "high"\nnotify = [\n  ["example"],\n]\n';
  const tables = '[profiles.custom]\r\nservice_tier = "default"\n';
  fs.writeFileSync(cfgPath, top + tables);
  const settings = updateSettings(dataDir, { fastMode: true });
  const availability = detectAgentAvailability({ codexHome, dshHome: dataDir, codexInstalled: true, dshInstalled: false });
  const getState = () => getDashboardState(dataDir, { codexHome, dshHome: dataDir, availability });
  const unsynced = await getState();
  assert.equal(unsynced.globalConfig.serviceTier, null);
  assert.equal(unsynced.globalConfig.inSync, true);

  syncGlobalConfig(codexHome, settings);
  assert.equal(fs.readFileSync(cfgPath, 'utf8'), top + 'service_tier = "priority"\r\n' + tables);
  assert.equal((await getState()).globalConfig.inSync, true);
  updateSettings(dataDir, { fastMode: false });
  assert.equal((await getState()).globalConfig.inSync, false);

  fs.writeFileSync(cfgPath, top + "'service_tier' = 'fast' # legacy\n" + tables);
  assert.equal(readGlobalConfig(codexHome).fastMode, true);
  syncGlobalConfig(codexHome, { ...settings, fastMode: false });
  assert.equal(fs.readFileSync(cfgPath, 'utf8'), top + "'service_tier' = \"default\" # legacy\n" + tables);
  assert.equal((await getState()).globalConfig.inSync, true);
});

test('banner position persists rounded coordinates and falls back for invalid metadata', () => {
  const dir = freshDir('banner-position');
  const metaPath = path.join(dir, 'banner-meta.json');
  assert.deepEqual(readBannerPosition(dir), { x: 50, y: 50, scale: 1 });

  const position = { x: 31.23, y: 70.09, scale: 1.55 };
  assert.deepEqual(saveBannerPosition(dir, { x: 31.234, y: 70.088, scale: 1.549 }), position);
  assert.deepEqual(readBannerPosition(dir), position);
  assert.deepEqual(JSON.parse(fs.readFileSync(metaPath, 'utf8')), position);
  assert.throws(() => saveBannerPosition(dir, { x: -1, y: 50 }), /横幅位置/);
  assert.throws(() => saveBannerPosition(dir, { x: 50, y: 101 }), /横幅位置/);
  assert.throws(() => saveBannerPosition(dir, { x: 50, y: 50, scale: 2.51 }), /横幅缩放/);
  assert.deepEqual(readBannerPosition(dir), position);

  for (const invalid of ['{', '{"x":50,"y":24,"scale":0}']) {
    fs.writeFileSync(metaPath, invalid);
    assert.deepEqual(readBannerPosition(dir), DEFAULT_BANNER_POSITION);
  }

  fs.writeFileSync(path.join(dir, 'custom-banner.png'), 'legacy image');
  const centered = { x: 50, y: 50, scale: 1 };
  assert.deepEqual(readBannerPosition(dir), centered);
  fs.unlinkSync(metaPath);
  assert.deepEqual(readBannerPosition(dir), centered);
  assert.deepEqual(saveBannerPosition(dir, { x: 0, y: 100 }), { x: 0, y: 100, scale: 1 });
});

test('banner uploads replace the composition and reset restores the built-in crop', () => {
  const dir = freshDir('banner');
  assert.equal(readBannerDataUrl(dir), null);
  saveBannerPosition(dir, { x: 32, y: 27, scale: 1.25 });
  assert.equal(saveBannerDataUrl(dir, PNG_BANNER_DATA_URL), PNG_BANNER_DATA_URL);
  assert.equal(readBannerDataUrl(dir), PNG_BANNER_DATA_URL);
  assert.deepEqual(readBannerPosition(dir), { x: 50, y: 50, scale: 1 });

  const position = { x: 40, y: 70, scale: 1.75 };
  saveBannerDataUrl(dir, PNG_BANNER_DATA_URL, position);
  assert.deepEqual(readBannerPosition(dir), position);

  const cleared = saveBannerDataUrl(dir, null, position);
  assert.equal(cleared, null);
  assert.equal(readBannerDataUrl(dir), null);
  assert.deepEqual(readBannerPosition(dir), DEFAULT_BANNER_POSITION);
});

test('macOS Codex keeps native argument boundaries and pipes UTF-8 input', {
  skip: process.platform !== 'darwin',
}, () => {
  const fixture = freshDir('codex Mac ');
  const binary = path.join(fixture, 'fake codex');
  fs.writeFileSync(binary, `#!/usr/bin/env node
const fs = require('node:fs');
console.log(JSON.stringify({ args: process.argv.slice(2), input: fs.readFileSync(0, 'utf8') }));
`, { mode: 0o755 });
  const output = path.join(fixture, 'output "quoted".txt');
  const input = '检查路径与参数';
  const run = spawnSync(path.join(PLUGIN_ROOT, 'scripts/run-agent-macos'), ['codex',
    '--cwd', fixture, '--prompt', input, '--mode', 'read-only', '--output-file', output], {
    env: { ...process.env, AGENT_DESK_DATA_DIR: fixture, CODEX_BIN: binary }, encoding: 'utf8', timeout: 15_000,
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.input, input);
  for (const [flag, value] of [['-s', 'read-only'], ['-C', fs.realpathSync(fixture)], ['-o', output]]) {
    assert.equal(result.args[result.args.indexOf(flag) + 1], value);
  }
  assert.ok(result.args.includes('service_tier="default"'));
  assert.ok(!result.args.some(arg => arg.startsWith('windows.sandbox=')));
});

test('macOS stops the entire task process group on silence or total timeout', {
  skip: process.platform !== 'darwin',
}, async (t) => {
  const fixture = freshDir('macos-timeouts');
  const binary = path.join(fixture, 'fake codex');
  fs.writeFileSync(binary, `#!/usr/bin/env node
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const worker = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
fs.writeFileSync('worker.pid', String(worker.pid));
if (process.env.DESK_TEST_PULSE) setInterval(() => process.stdout.write('.'), 100);
`, { mode: 0o755 });

  for (const [pulse, timeout, total, message] of [
    ['', '1', '8', '任务无输出超时'], ['1', '8', '1', '任务总时长超时'],
  ]) {
    await t.test(message, () => {
      const run = spawnSync(path.join(PLUGIN_ROOT, 'scripts/run-agent-macos'), ['codex',
        '--cwd', fixture, '--prompt', 'test', '--timeout', timeout, '--total-timeout', total], {
        env: { ...process.env, CODEX_BIN: binary, AGENT_DESK_DATA_DIR: fixture, DESK_TEST_PULSE: pulse },
        encoding: 'utf8', timeout: 10_000,
      });
      assert.ifError(run.error);
      assert.equal(run.status, 124, run.stderr);
      assert.match(run.stderr, new RegExp(message));
      const pid = Number(fs.readFileSync(path.join(fixture, 'worker.pid'), 'utf8'));
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    });
  }
});

function createDshLauncherFixture(t) {
  const fixture = freshDir('dsh-launcher');
  for (const dir of ['scripts', 'src', 'data']) fs.mkdirSync(path.join(fixture, dir));
  const windows = process.platform === 'win32';
  const launcher = path.join(fixture, 'scripts', 'run-dsh-agent.ps1');
  if (windows) {
    fs.copyFileSync(path.join(PLUGIN_ROOT, 'scripts/run-dsh-agent.ps1'), launcher);
    fs.copyFileSync(path.join(PLUGIN_ROOT, 'src/backend.mjs'), path.join(fixture, 'src/backend.mjs'));
  }
  const fakeDsh = path.join(fixture, windows ? 'fake-dsh.cmd' : 'fake dsh');
  const shim = windows
    ? '@echo off\r\nnode "%~dp0fake-dsh.cjs" "%~4" "%~5"\r\n'
    : '#!/bin/sh\nexec node "$(dirname "$0")/fake-dsh.cjs" "$4" "$5"\n';
  fs.writeFileSync(fakeDsh, shim, { mode: 0o755 });
  fs.writeFileSync(path.join(fixture, 'fake-dsh.cjs'), String.raw`
const fs = require('node:fs');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const scenario = process.env.DESK_TEST_SCENARIO;
const json = process.argv[3] === '--json';
const emit = (type) => process.stdout.write(JSON.stringify({ type }) + '\n');
async function reasoningFor(ms) {
  if (!json) {
    // Split the reasoning header across separate reads, then stream without newlines.
    process.stderr.write('\ndsh: reas');
    await sleep(120);
    process.stderr.write('oning:\r\n');
  }
  const pulse = () => {
    if (json) emit('thinking');
    else process.stderr.write('thinking ');
  };
  const start = Date.now();
  do {
    pulse();
    await sleep(75);
  } while (Date.now() - start < ms);
  pulse();
}

async function main() {
  fs.readFileSync(0);
  if (scenario === 'overlay') {
    process.stdout.write(fs.readFileSync(process.argv[2], 'utf8'));
    return;
  }
  if (scenario === 'tool') {
    await reasoningFor(600);
    if (json) emit('tool_start');
    await sleep(2200);
  } else if (scenario === 'rounds') {
    await reasoningFor(1300);
    if (json) emit('tool_start');
    await sleep(250);
    await reasoningFor(1300);
  } else {
    await reasoningFor(2600);
  }
  if (json) emit('result');
  else process.stdout.write('done\n');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
`);

  if (!windows) {
    const dataDir = path.join(fixture, 'data');
    const flags = { '-ReasoningEffort': '--effort', '-MaxThinkingSec': '--max-thinking-sec', '-Json': '--json' };
    const launch = (dsh, args = [], scenario = 'overlay') => {
      fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ dsh }));
      return spawnSync(path.join(PLUGIN_ROOT, 'scripts/run-agent-macos'), [
        'dsh', '--prompt', 'fixture prompt', '--cwd', fixture, ...args.map(arg => flags[arg] || arg),
      ], {
        env: { ...process.env, DSH_CLI_PATH: fakeDsh, AGENT_DESK_DATA_DIR: dataDir, DESK_TEST_SCENARIO: scenario },
        encoding: 'utf8', timeout: 15_000,
      });
    };
    return { launch, dataDir };
  }
  const run = (scenario, ...args) => spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args,
  ], {
    env: { ...process.env, DESK_TEST_LAUNCHER: launcher, DESK_TEST_SCENARIO: scenario },
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  });
  const parsed = run('overlay', '-Command', [
    '$tokens = $null; $errors = $null;',
    '[void][System.Management.Automation.Language.Parser]::ParseFile($env:DESK_TEST_LAUNCHER, [ref]$tokens, [ref]$errors);',
    'if ($errors.Count) { $errors | Out-String; exit 1 }',
  ].join(' '));
  if (parsed.error?.code === 'ENOENT') {
    t.skip('PowerShell is unavailable');
    return;
  }
  assert.ifError(parsed.error);
  assert.equal(parsed.status, 0, parsed.stderr || parsed.stdout);

  const dataDir = path.join(fixture, 'data');
  const settingsFile = path.join(dataDir, 'settings.json');
  const launch = (dsh, args = [], scenario = 'overlay') => {
    fs.writeFileSync(settingsFile, JSON.stringify({ dsh }));
    return run(scenario, '-File', launcher, '-Prompt', 'fixture prompt', '-WorkDir', fixture, '-DshPath', fakeDsh, ...args);
  };
  return { launch, dataDir };
}

test('DSH launcher applies settings and explicit effort overrides', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, (t) => {
  const fixture = createDshLauncherFixture(t);
  if (!fixture) return;
  const { launch, dataDir } = fixture;
  const qwen = { provider: 'qwen', model: 'qwen-reasoning' };
  const desktopPatch = path.join(TEST_HOMES.DSH_HOME, 'profiles', 'desktop', 'cordis.patch.yml');
  const originalDesktop = fs.readFileSync(desktopPatch, 'utf8');
  for (const [label, dsh, override, expected] of [
    ['official default', {}, undefined, 'off'],
    ['official saved and overridden', { reasoningEffort: 'high' }, 'max', 'max'],
    ['official saved and trimmed', { reasoningEffort: ' low ' }, undefined, 'low'],
    ['official invalid saved value', { reasoningEffort: 'medium' }, undefined, 'off'],
    ['official account override', { provider: 'deepseek-account', reasoningEffort: 'low' }, 'off', 'off'],
    ['third-party default with no declaration', { ...qwen, model: 'qwen3.8-flash' }, undefined, 'off'],
    ['third-party matching declaration', { ...qwen, reasoningEffort: ' max ' }, undefined, 'max'],
    ['third-party flow declaration', { ...qwen, model: 'qwen-flow', reasoningEffort: 'xhigh' }, undefined, 'xhigh'],
    ['third-party undeclared value', { ...qwen, reasoningEffort: 'low' }, undefined, 'low'],
    ['third-party absent declaration', { ...qwen, model: 'qwen3.8-flash', reasoningEffort: 'high' }, undefined, 'high'],
    ['third-party false declaration', { ...qwen, model: 'qwen-false', reasoningEffort: 'high' }, undefined, null],
    ['third-party explicit override', { ...qwen, model: 'qwen3.8-flash', reasoningEffort: 'high' }, 'medium', 'medium'],
  ]) {
    const launched = launch(dsh, override ? ['-ReasoningEffort', override] : []);
    assert.ifError(launched.error);
    if (process.platform === 'darwin' && dsh.provider === 'deepseek-account') {
      assert.equal(launched.status, 77, label);
      assert.match(launched.stderr, /尚未获得桌面账号授权/);
      continue;
    }
    assert.equal(launched.status, 0, label + ' - ' + (launched.stderr || launched.stdout));
    const official = dsh.provider !== 'qwen';
    assert.match(launched.stdout, /^- id: llm-pi-ai\r?$/m, label);
    if (official) {
      const thinking = expected === 'off' ? /^    thinking: disabled\r?$/gm : /^    thinking: enabled\r?$/gm;
      assert.equal(launched.stdout.match(thinking)?.length, 2, label);
    } else if (expected !== null) {
      assert.match(launched.stdout, /supportsDeveloperRole: false\r?\n +thinkingFormat: qwen/, label);
    }
    const overlay = launched.stdout.split('- id: agent-default-model')[1];
    assert.ok(overlay, label);
    const effort = overlay.match(/^    reasoningEffort: "([^"]+)"\r?$/m)?.[1] ?? null;
    assert.equal(effort, expected, label);
  }
  const rejected = launch({}, ['-ReasoningEffort', 'medium']);
  assert.ifError(rejected.error);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /off、low、high、max.*medium/);
  assert.equal(fs.readFileSync(desktopPatch, 'utf8'), originalDesktop);
  assert.deepEqual(fs.readdirSync(dataDir), ['settings.json']);
});

test('DSH launcher trips the fuse only for continuous thinking', {
  skip: !['win32', 'darwin'].includes(process.platform),
}, async (t) => {
  const fixture = createDshLauncherFixture(t);
  if (!fixture) return;
  const { launch, dataDir } = fixture;

  for (const [label, scenario, saved, args, status] of [
    ['continuous stderr reasoning times out', 'continuous', 0, ['-MaxThinkingSec', '2'], 125],
    ['tool work after 0.6 s of thinking completes', 'tool', null, ['-MaxThinkingSec', '2'], 0],
    ['disabled fuse permits prolonged thinking', 'continuous', 60, ['-MaxThinkingSec', '0'], 0],
    ['invalid saved threshold falls back to the default', 'continuous', 2, [], 0],
    ['a new stderr marker restarts the timer', 'rounds', null, ['-MaxThinkingSec', '2'], 0],
    ['continuous JSON thinking times out', 'continuous', null, ['-Json', '-MaxThinkingSec', '2'], 125],
    ['a JSON tool event ends the thinking round', 'rounds', null, ['-Json', '-MaxThinkingSec', '2'], 0],
  ]) {
    await t.test(label, () => {
      const dsh = saved === null ? {} : { maxThinkingSec: saved };
      const launched = launch(dsh, args, scenario);
      assert.ifError(launched.error);
      assert.equal(launched.status, status, launched.stderr || launched.stdout);
      if (status === 125) {
        assert.match(launched.stderr, /思考超时熔断.*阈值 2 秒.*已运行.*请切回 off 或拆小任务后重试/);
        assert.doesNotMatch(launched.stdout, /done|"type":"result"/);
      } else {
        assert.doesNotMatch(launched.stderr, /思考超时熔断/);
        assert.match(launched.stdout, args.includes('-Json') ? /"type":"result"/ : /done/);
      }
      assert.deepEqual(fs.readdirSync(dataDir), ['settings.json']);
    });
  }
});

test('MCP stdio server exposes MCP App metadata, entrypoints, UI resource and tools', async () => {
  const dataDir = freshDir('mcp-data');
  const serverPath = path.join(PLUGIN_ROOT, 'src', 'server.mjs');
  const appHtmlPath = path.join(freshDir('mcp-ui'), 'app.html');
  const builtUi = path.join(PLUGIN_ROOT, 'dist', 'app.html');
  if (!fs.existsSync(builtUi)) {
    const build = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'build-ui.mjs')], { encoding: 'utf8' });
    assert.ifError(build.error);
    assert.equal(build.status, 0, build.stderr);
  }
  fs.copyFileSync(builtUi, appHtmlPath);
  const banner = fs.readFileSync(path.join(PLUGIN_ROOT, 'assets', 'default-banner.svg'));
  const bannerSrc = `data:image/svg+xml;base64,${banner.toString('base64')}`;

  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    env: {
      ...TEST_HOMES,
      AGENT_DESK_DATA_DIR: dataDir,
      AGENT_DESK_APP_HTML: appHtmlPath,
      CODEX_BIN: process.execPath,
      DSH_CLI_PATH: process.execPath,
    },
  });

  try {
    await client.connect(transport, { timeout: 15_000 });
    const expectedVersion = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'package.json'), 'utf8')).version;
    assert.equal(client.getServerVersion().name, 'antigravity-codex-dsh-desk');
    assert.equal(client.getServerVersion().version, expectedVersion);

    const toolsRes = await client.listTools();
    const openTool = toolsRes.tools.find((t) => t.name === 'open_agent_desk');
    assert.ok(openTool, 'open_agent_desk should be registered');
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://antigravity-codex-dsh-desk/app.html');
    const entrypoints = openTool._meta?.['com.google.antigravity/ui']?.entrypoints || [];
    assert.ok(entrypoints.some((e) => e.type === 'aux_pane' && e.title === '子代理控制台'));
    assert.ok(entrypoints.some((e) => e.type === 'global' && e.title === '子代理控制台'));
    assert.equal(openTool.inputSchema.properties.refreshDshBalance.type, 'boolean');
    const stateTool = toolsRes.tools.find((t) => t.name === 'desk_get_state');
    assert.equal(stateTool.inputSchema.properties.refreshDshBalance.type, 'boolean');

    const appOnlyTool = toolsRes.tools.find((t) => t.name === 'desk_update_settings');
    assert.deepEqual(appOnlyTool._meta?.ui?.visibility, ['app']);
    assert.equal(appOnlyTool.inputSchema.properties.fastMode.type, 'boolean');
    assert.deepEqual(appOnlyTool.inputSchema.properties.dsh.properties.reasoningEffort.enum,
      ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    assert.equal(appOnlyTool.inputSchema.properties.dsh.properties.maxThinkingSec.type, 'integer');

    const resourcesRes = await client.listResources();
    const uiRes = resourcesRes.resources.find((r) => r.uri === 'ui://antigravity-codex-dsh-desk/app.html');
    assert.ok(uiRes, 'UI resource must be listed');
    assert.equal(uiRes.name, 'antigravity-codex-dsh-desk-ui');
    assert.equal(uiRes.mimeType, 'text/html;profile=mcp-app');

    const readRes = await client.readResource({ uri: 'ui://antigravity-codex-dsh-desk/app.html' });
    assert.equal(readRes.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(readRes.contents[0].text.includes('子代理控制台'));
    assert.ok(readRes.contents[0].text.includes('Codex (GPT)'));
    assert.match(readRes.contents[0].text, /id="dshTab"[^>]*aria-controls="dshPanel"[^>]*>\s*<span[^>]*id="dshStatusDot"[^>]*><\/span><span>DeepSeek Harness<\/span>/);
    assert.doesNotMatch(readRes.contents[0].text, /DSH \(DeepSeek \/ Qwen\)/);
    assert.match(readRes.contents[0].text, /<html lang="zh-CN" data-theme="fuling">/);
    assert.ok(readRes.contents[0].text.includes('风绫'));
    assert.ok(readRes.contents[0].text.includes(`id="bannerImg" src="${bannerSrc}"`));
    for (const id of [
      'fastSpeedToggle', 'fastSpeedTrack', 'fastSpeedBadge', 'fastSpeedDesc',
      'codexMissingNotice', 'dshMissingNotice',
      'dshUpdatedLabel', 'dshSourceBadge', 'btnRefreshDsh', 'dshRefreshIcon',
      'dshWarningNotice', 'dshPricingBadge', 'dshPricingDetail', 'dshBalanceBreakdown',
      'dshEffortField', 'dshEffortLabel', 'dshEffortHint', 'dshEffortBar', 'dshEffortDesc', 'dshMaxThinkingSelect',
    ]) {
      assert.ok(readRes.contents[0].text.includes(`id="${id}"`), `missing UI marker ${id}`);
    }

    const uploadRes = await client.callTool({
      name: 'desk_set_banner',
      arguments: { dataUrl: PNG_BANNER_DATA_URL, position: { x: 40, y: 33, scale: 1.5 } },
    });
    assert.ok(!uploadRes.isError, JSON.stringify(uploadRes.content));
    assert.deepEqual(uploadRes.structuredContent, {
      bannerDataUrl: PNG_BANNER_DATA_URL,
      bannerPosition: { x: 40, y: 33, scale: 1.5 },
    });

    const moveRes = await client.callTool({
      name: 'desk_set_banner',
      arguments: { position: { x: 30, y: 65 } },
    });
    assert.ok(!moveRes.isError, JSON.stringify(moveRes.content));
    assert.deepEqual(moveRes.structuredContent, {
      bannerDataUrl: PNG_BANNER_DATA_URL,
      bannerPosition: { x: 30, y: 65, scale: 1 },
    });
    const bannerState = await client.callTool({ name: 'desk_get_state', arguments: {} });
    assert.equal(bannerState.structuredContent.bannerDataUrl, PNG_BANNER_DATA_URL);
    assert.deepEqual(bannerState.structuredContent.bannerPosition, moveRes.structuredContent.bannerPosition);

    const resetRes = await client.callTool({ name: 'desk_set_banner', arguments: { dataUrl: null } });
    assert.ok(!resetRes.isError, JSON.stringify(resetRes.content));
    assert.deepEqual(resetRes.structuredContent, { bannerDataUrl: null, bannerPosition: DEFAULT_BANNER_POSITION });

    const dshPatch = { enabled: false, provider: 'qwen', model: 'qwen3.8-flash', reasoningEffort: 'max', maxTotalTimeoutSec: 1200, maxThinkingSec: 45 };
    const updateRes = await client.callTool({
      name: 'desk_update_settings',
      arguments: { maxTotalTimeoutSec: 900, dsh: dshPatch, fastMode: true },
    });
    assert.ok(!updateRes.isError, JSON.stringify(updateRes.content));
    const expectedDsh = { ...dshPatch, mode: 'workspace-write', timeoutSec: 240 };
    assert.equal(updateRes.structuredContent.settings.maxTotalTimeoutSec, 900);
    assert.equal(updateRes.structuredContent.settings.fastMode, true);
    assert.deepEqual(updateRes.structuredContent.settings.dsh, expectedDsh);
    assert.deepEqual(readSettings(dataDir).dsh, expectedDsh);

    const invalidEffort = await client.callTool({
      name: 'desk_update_settings', arguments: { dsh: { reasoningEffort: 'ultra' } },
    });
    assert.equal(invalidEffort.isError, true);
    for (const maxThinkingSec of [14, 601, 30.5, '60']) {
      const invalidLimit = await client.callTool({
        name: 'desk_update_settings', arguments: { dsh: { maxThinkingSec } },
      });
      assert.equal(invalidLimit.isError, true);
    }
    assert.deepEqual(readSettings(dataDir).dsh, expectedDsh);

    const callRes = await client.callTool({ name: 'open_agent_desk', arguments: {} });
    assert.deepEqual(callRes.structuredContent.availability, {
      codex: { installed: true, hasLocalData: true },
      dsh: { installed: true, hasLocalData: true },
    });
    assert.equal(callRes.structuredContent.dataDir, dataDir);
    assert.equal(callRes.structuredContent.settings.model, 'gpt-6.2-sol');
    assert.equal(callRes.structuredContent.settings.maxTotalTimeoutSec, 900);
    assert.equal(callRes.structuredContent.codexHome, TEST_HOMES.CODEX_HOME);
    assert.equal(callRes.structuredContent.quota.source, 'local-session');
    assert.equal(callRes.structuredContent.quota.fiveHour.remainingPercent, 75);
    assert.equal(callRes.structuredContent.bannerDataUrl, null);
    assert.deepEqual(callRes.structuredContent.bannerPosition, DEFAULT_BANNER_POSITION);
    assert.deepEqual(callRes.structuredContent.settings.dsh, expectedDsh);
    assert.match(callRes.content[0].text, /静默 300s \/ 兜底 900s/);
    assert.match(callRes.content[0].text, /⚡极速/);
    assert.match(callRes.content[0].text, /\(qwen\/qwen3\.8-flash · max · 静默 240s \/ 兜底 1200s \/ 思考熔断 45s\)/);
    assert.ok(callRes.structuredContent.dshCatalog.providers.some(({ id }) => id === 'qwen'));
    assert.equal(callRes.structuredContent.dshCatalog.dshHome, TEST_HOMES.DSH_HOME);
    assert.equal(callRes.structuredContent.dshUsage.balance, 8.25);
    assert.equal(callRes.structuredContent.dshUsage.todayUsage, 0.125);

    for (const [dsh, summary] of [
      [{ model: 'qwen-reasoning', maxThinkingSec: 0 }, /\(qwen\/qwen-reasoning · max · .*思考熔断 关闭/],
      [{ provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low' }, /\(deepseek-official\/deepseek-flash · low · 静默 240s/],
    ]) {
      const changed = await client.callTool({ name: 'desk_update_settings', arguments: { dsh } });
      assert.ok(!changed.isError, JSON.stringify(changed.content));
      const next = await client.callTool({ name: 'desk_get_state', arguments: {} });
      assert.equal(next.structuredContent.settings.dsh.maxThinkingSec, 0);
      assert.equal(readSettings(dataDir).dsh.maxThinkingSec, 0);
      assert.match(next.content[0].text, summary);
    }
  } finally {
    await client.close();
  }
});
