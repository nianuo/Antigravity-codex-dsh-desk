import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(__dirname, '..');

export const ALLOWED_EFFORTS = new Set([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
]);

const DSH_MODES = new Set(['read-only', 'workspace-write']);
export const DSH_OFFICIAL_PROVIDERS = new Set(['deepseek-official', 'deepseek-account']);
export const DSH_OFFICIAL_EFFORTS = Object.freeze(['off', 'low', 'high', 'max']);
const DSH_EFFORT_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const DSH_ALLOWED_EFFORTS = new Set(DSH_EFFORT_ORDER);
const DEFAULT_DSH_SETTINGS = Object.freeze({
  enabled: true,
  provider: 'deepseek-official',
  model: 'deepseek-flash',
  reasoningEffort: 'off',
  mode: 'workspace-write',
  timeoutSec: 240,
  maxTotalTimeoutSec: 1800,
  maxThinkingSec: 60,
});

const TIMEOUT_VALIDATORS = {
  timeoutSec: [(value) => Number.isInteger(value) && value >= 30 && value <= 1800, '必须为 30 到 1800 之间的整数'],
  maxTotalTimeoutSec: [(value) => Number.isInteger(value) && value >= 60 && value <= 7200, '必须为 60 到 7200 之间的整数'],
};

const DSH_SETTING_VALIDATORS = {
  enabled: [(value) => typeof value === 'boolean', '必须为布尔值'],
  provider: [(value) => typeof value === 'string' && Boolean(value.trim()), '必须为非空字符串'],
  model: [(value) => typeof value === 'string' && Boolean(value.trim()), '必须为非空字符串'],
  reasoningEffort: [
    (value) => typeof value === 'string' && DSH_ALLOWED_EFFORTS.has(value.trim()),
    `必须为 ${DSH_EFFORT_ORDER.join('、')} 之一`,
  ],
  mode: [(value) => DSH_MODES.has(value), '必须为 read-only 或 workspace-write'],
  ...TIMEOUT_VALIDATORS,
  maxThinkingSec: [
    (value) => Number.isInteger(value) && (value === 0 || (value >= 15 && value <= 600)),
    '必须为 0 或 15 到 600 之间的整数',
  ],
};

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  model: 'gpt-6.2-sol',
  reasoningEffort: 'high',
  fastMode: false,
  timeoutSec: 300,
  maxTotalTimeoutSec: 1800,
  disableNodeRepl: true,
  dsh: DEFAULT_DSH_SETTINGS,
});

const PRIORITY_MODELS = [
  'gpt-6.2-sol',
  'gpt-6.2-astra',
  'gpt-6.1-sol',
  'gpt-6-sol',
  'gpt-5.6-sol',
  'gpt-5.4',
  'gpt-5.3-codex',
];

const FALLBACK_EFFORTS = [
  { effort: 'low', description: 'Fast responses with lighter reasoning' },
  { effort: 'medium', description: 'Balances speed and reasoning depth for everyday tasks' },
  { effort: 'high', description: 'Greater reasoning depth for complex problems' },
  { effort: 'xhigh', description: 'Extra high reasoning depth for complex problems' },
  { effort: 'max', description: 'Maximum reasoning depth for the hardest problems' },
  { effort: 'ultra', description: 'Maximum reasoning with automatic task delegation' },
];

const BANNER_EXTS = ['webp', 'png', 'jpg', 'jpeg', 'gif'];
const MAX_BANNER_BYTES = Math.floor(2.5 * 1024 * 1024);
export const DEFAULT_BANNER_POSITION = Object.freeze({ x: 50, y: 50, scale: 1 });
const CUSTOM_BANNER_POSITION = Object.freeze({ x: 50, y: 50, scale: 1 });
const BANNER_META_FILE = 'banner-meta.json';
const LIVE_REFRESH_COOLDOWN_MS = 20_000;
const LIVE_ERROR_COOLDOWN_MS = 3_000;
const LIVE_RPC_TIMEOUT_MS = 15_000;

let lastLiveRefreshAt = 0;
let lastLiveRefreshFailed = false;

export function resolveCodexHome(explicitHome) {
  return path.resolve(explicitHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex'));
}

export function ensureDataDir(dataDir) {
  const resolved = path.resolve(dataDir || path.join(PLUGIN_ROOT, 'data'));
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

function mergeDshSettings(current, patch, strict = false) {
  const next = { ...current };
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    if (strict) throw new Error('dsh 必须为配置对象');
    return next;
  }
  for (const [key, [isValid, message]] of Object.entries(DSH_SETTING_VALIDATORS)) {
    const value = patch[key];
    if (value === undefined) continue;
    if (isValid(value)) {
      next[key] = typeof value === 'string' ? value.trim() : value;
    } else if (strict) {
      throw new Error(`dsh.${key} ${message}`);
    }
  }
  next.maxTotalTimeoutSec = Math.max(next.maxTotalTimeoutSec, next.timeoutSec);
  return next;
}

function sanitizeSettings(raw = {}) {
  const merged = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) };
  const enabled = typeof merged.enabled === 'boolean' ? merged.enabled : DEFAULT_SETTINGS.enabled;
  const model =
    typeof merged.model === 'string' && merged.model.trim()
      ? merged.model.trim()
      : DEFAULT_SETTINGS.model;
  const reasoningEffort =
    typeof merged.reasoningEffort === 'string' && ALLOWED_EFFORTS.has(merged.reasoningEffort.trim())
      ? merged.reasoningEffort.trim()
      : DEFAULT_SETTINGS.reasoningEffort;
  const timeoutSec = TIMEOUT_VALIDATORS.timeoutSec[0](merged.timeoutSec)
    ? merged.timeoutSec
    : DEFAULT_SETTINGS.timeoutSec;
  const configuredTotalTimeout = TIMEOUT_VALIDATORS.maxTotalTimeoutSec[0](merged.maxTotalTimeoutSec)
    ? merged.maxTotalTimeoutSec
    : DEFAULT_SETTINGS.maxTotalTimeoutSec;
  const maxTotalTimeoutSec = Math.max(timeoutSec, configuredTotalTimeout);
  const fastMode = typeof merged.fastMode === 'boolean' ? merged.fastMode : DEFAULT_SETTINGS.fastMode;
  const disableNodeRepl =
    typeof merged.disableNodeRepl === 'boolean'
      ? merged.disableNodeRepl
      : DEFAULT_SETTINGS.disableNodeRepl;

  const dsh = mergeDshSettings(DEFAULT_DSH_SETTINGS, merged.dsh);
  return { enabled, model, reasoningEffort, fastMode, timeoutSec, maxTotalTimeoutSec, disableNodeRepl, dsh };
}

export function readSettings(dataDir) {
  const dir = ensureDataDir(dataDir);
  const filePath = path.join(dir, 'settings.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return sanitizeSettings(parsed);
  } catch {
    return sanitizeSettings();
  }
}

export function updateSettings(dataDir, patch = {}) {
  if (!patch || typeof patch !== 'object') {
    throw new Error('无效的配置参数');
  }
  const dir = ensureDataDir(dataDir);
  const current = readSettings(dir);
  const next = { ...current };

  if ('enabled' in patch && patch.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') {
      throw new Error('enabled 必须为布尔值');
    }
    next.enabled = patch.enabled;
  }

  if ('model' in patch && patch.model !== undefined) {
    if (typeof patch.model !== 'string' || !patch.model.trim()) {
      throw new Error('model 必须为非空字符串');
    }
    next.model = patch.model.trim();
  }

  if ('reasoningEffort' in patch && patch.reasoningEffort !== undefined) {
    if (typeof patch.reasoningEffort !== 'string' || !ALLOWED_EFFORTS.has(patch.reasoningEffort.trim())) {
      throw new Error(`不支持的推理强度：${patch.reasoningEffort}`);
    }
    next.reasoningEffort = patch.reasoningEffort.trim();
  }

  if (patch.fastMode !== undefined) {
    if (typeof patch.fastMode !== 'boolean') throw new Error('fastMode 必须为布尔值');
    next.fastMode = patch.fastMode;
  }

  for (const [key, [isValid, message]] of Object.entries(TIMEOUT_VALIDATORS)) {
    const value = patch[key];
    if (value === undefined) continue;
    if (!isValid(value)) throw new Error(`${key} ${message}`);
    next[key] = value;
  }
  next.maxTotalTimeoutSec = Math.max(next.maxTotalTimeoutSec, next.timeoutSec);

  if ('disableNodeRepl' in patch && patch.disableNodeRepl !== undefined) {
    if (typeof patch.disableNodeRepl !== 'boolean') {
      throw new Error('disableNodeRepl 必须为布尔值');
    }
    next.disableNodeRepl = patch.disableNodeRepl;
  }

  if (patch.dsh !== undefined) {
    next.dsh = mergeDshSettings(current.dsh, patch.dsh, true);
  }

  const filePath = path.join(dir, 'settings.json');
  fs.writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

function resolveDshHome(dshHome) {
  return path.resolve(dshHome || process.env.DSH_HOME || path.join(os.homedir(), '.dsh'));
}

function readDshLedger(dshHome) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dshHome, '.dshw-usage.json'), 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function dshModelEvents(ledger) {
  const events = Array.isArray(ledger?.events) ? ledger.events : [];
  return events.map((event) => ({
    model: typeof event?.model === 'string' ? event.model.trim() : '',
    provider: typeof event?.provider === 'string' ? event.provider.trim() : '',
  }));
}

function yamlScalar(value = '') {
  if (value.startsWith('"')) {
    const quoted = value.match(/^"(?:\\.|[^"\\])*"/)?.[0];
    if (!quoted) return '';
    try {
      return JSON.parse(quoted);
    } catch {
      return quoted.slice(1, -1);
    }
  }
  if (value.startsWith("'")) {
    return value.match(/^'((?:''|[^'])*)'/)?.[1].replaceAll("''", "'") ?? '';
  }
  return value.replace(/(?:^|\s+)#.*$/, '').trim();
}

// Split block-style YAML into sibling entries at the current indentation.
function yamlBlocks(lines, sequence = false) {
  if (!lines.length) return [];
  const indent = Math.min(...lines.map((line) => line.indent));
  const blocks = [];
  for (const line of lines) {
    if (line.indent === indent && line.sequence === sequence) blocks.push([]);
    blocks.at(-1)?.push(line);
  }
  return blocks;
}

function yamlMap(lines) {
  return new Map(yamlBlocks(lines).map(([line, ...children]) => [line.key, { ...line, children }]));
}

function yamlSequence(lines) {
  return yamlBlocks(lines, true).map(([line, ...children]) => yamlMap(
    line.key ? [{ ...line, indent: line.keyIndent, sequence: false }, ...children] : children,
  ));
}

function readYamlLines(filePath) {
  try {
    return parseYamlLines(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return [];
  }
}

function parseYamlLines(content) {
  const lines = [];
  const sourceLines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const [sourceIndex, sourceLine] of sourceLines.entries()) {
    const match = sourceLine.match(/^( *)(-[ \t]+)?("(?:\\.|[^"])*"|'(?:''|[^'])*'|[^#:\s][^:]*?):(?:[ \t]+(.*)|$)/);
    if (match) {
      const [, padding, dash, rawKey, rawValue] = match;
      lines.push({
        sourceIndex,
        indent: padding.length,
        keyIndent: padding.length + (dash?.length || 0),
        sequence: Boolean(dash),
        key: yamlScalar(rawKey.trim()),
        value: yamlScalar(rawValue),
        rawValue,
      });
    } else {
      const dash = sourceLine.match(/^( *)-(?:[ \t]+#.*)?[ \t]*$/);
      if (dash) lines.push({ sourceIndex, indent: dash[1].length, sequence: true });
    }
  }
  return lines;
}

// Keep the desktop provider block verbatim, including DSH's custom YAML tags.
export function readDshProviderBlock(dshHome) {
  const file = path.join(dshHome, 'profiles/desktop/cordis.patch.yml');
  let text;
  try { text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); }
  catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
  const lines = text.split(/\r?\n/);
  const blocks = yamlBlocks(parseYamlLines(text), true);
  for (const [i, block] of blocks.entries()) {
    const [item] = yamlSequence(block);
    if (item?.get('id')?.value !== 'llm-pi-ai') continue;
    const start = block[0];
    const end = blocks[i + 1]?.[0].sourceIndex ?? lines.length;
    const result = [];
    for (const line of lines.slice(start.sourceIndex, end)) {
      if (/^(?:---|\.\.\.)(?:\s|$)/.test(line)) break;
      result.push(line.slice(start.indent));
    }
    return result.join('\n');
  }
  return '';
}

// Only pass the selected provider's referenced secret to its child process.
export function dshTaskKeyEnv(home, provider, llmYaml) {
  if (provider === 'deepseek-account') return {};
  let key = 'DEEPSEEK_API_KEY';
  if (provider !== 'deepseek-official') {
    const block = dshDesktopProviders(yamlSequence(parseYamlLines(llmYaml))).get(provider);
    const config = yamlMap(block?.children ?? []);
    key = config.get('apiKeyEnv')?.value ?? config.get('apiKey')?.value?.match(/(?:env\.|env\[['"])([A-Z][A-Z0-9_]*)/)?.[1];
  }
  if (!key || !/^(?:[A-Z][A-Z0-9_]*_)?(?:API_KEY|ACCESS_TOKEN)$/.test(key) || process.env[key]) return {};
  const refs = yamlMap(readYamlLines(path.join(home, '.credentials.yaml'))).get('refs');
  const value = yamlMap(refs?.children ?? []).get(key)?.value;
  return value ? { [key]: value } : {};
}

function readDshDesktop(dshHome) {
  return yamlSequence(readYamlLines(path.join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml')));
}

const DEEPSEEK_MODELS = ['deepseek-flash', 'deepseek-chat', 'deepseek-reasoner'];

function dshDesktopProviders(desktop) {
  const config = desktop.find((item) => item.get('id')?.value === 'llm-pi-ai')?.get('config');
  return yamlMap(yamlMap(config?.children ?? []).get('providers')?.children ?? []);
}

function yamlFlowMap(value = '') {
  if (!value.startsWith('{')) return null;
  const entries = new Map();
  let depth = 0;
  let start = 1;
  for (const { 0: token, index } of value.matchAll(/"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[{}\[\],]/g)) {
    if (depth === 1 && (token === ',' || token === '}')) {
      const entry = value.slice(start, index).trimEnd();
      const key = entry.match(/^(\s*)("(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[\w-]+)\s*(?::|$)/);
      if (key) {
        const [, padding, name] = key;
        entries.set(yamlScalar(name), { start: start + padding.length + name.length, end: start + entry.length });
      }
      if (token === '}') return /^\s*(?:#.*)?$/.test(value.slice(index + 1)) ? { entries, end: index } : null;
      start = index + 1;
    }
    if (token === '{' || token === '[') depth += 1;
    if (token === '}' || token === ']') depth -= 1;
  }
  return null;
}

function dshDeclaredEfforts(model) {
  const node = model?.get('reasoningEfforts');
  if (!node) return [];
  const entries = node.value ? (yamlFlowMap(node.rawValue)?.entries ?? new Map()) : yamlMap(node.children);
  return DSH_EFFORT_ORDER.filter((key) => entries.has(key));
}

function dshReasoningDisabled(model) {
  return /^false(?:[ \t]+#.*)?[ \t]*$/i.test(model?.get('reasoningEfforts')?.rawValue ?? '');
}

function findDshOverlayModel(llmYaml, providerId, modelId) {
  const providers = dshDesktopProviders(yamlSequence(parseYamlLines(llmYaml)));
  const provider = yamlMap(providers.get(providerId)?.children ?? []);
  const models = yamlSequence(provider.get('models')?.children ?? []);
  return { provider, model: models.find((model) => model.get('id')?.value === modelId) };
}

export function readDshDeclaredEfforts(llmYaml, providerId, modelId) {
  return dshDeclaredEfforts(findDshOverlayModel(llmYaml, providerId, modelId).model);
}

function dshThinkingFormat(provider, model, baseURL) {
  if (/qwen|dashscope|qianwen/i.test(`${provider} ${baseURL}`)) return 'qwen';
  if (/glm|zai|zhipu/i.test(`${provider} ${model}`)) return 'zai';
  if (/deepseek/i.test(model)) return 'deepseek';
  return 'qwen-chat-template';
}

function fillDshModelMaps(llmYaml, model, effort, thinkingFormat, newline) {
  // Keep the channel text intact outside the target model, including comments and environment references.
  const lines = llmYaml.match(/[^\n]*\n|[^\n]+$/g);
  const id = model.get('id');
  const newBlocks = [];
  const addAfter = (index, indent, fields) => {
    if (!lines[index].endsWith('\n')) lines[index] += newline;
    lines[index] += fields.map((field) => ' '.repeat(indent) + field + newline).join('');
  };

  const setScalar = (node, value) => {
    const rawValue = node.rawValue ?? '';
    const line = lines[node.sourceIndex].replace(/\r?\n$/, '');
    const prefix = line.slice(0, line.length - rawValue.length).trimEnd();
    const suffix = rawValue.replace(/^(?:"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^#].*?(?=[ \t]+#|$))/, '');
    lines[node.sourceIndex] = prefix + (value ? ' ' + value : '') + (suffix.startsWith('#') ? ' ' : '') + suffix + newline;
    lines.fill('', node.sourceIndex + 1, (node.children.at(-1)?.sourceIndex ?? node.sourceIndex) + 1);
  };

  const enabledEffort = effort === 'off' ? 'low' : effort;
  for (const [key, fields] of [
    ['reasoningEfforts', { off: 'null', [enabledEffort]: enabledEffort }],
    ['compat', { supportsDeveloperRole: 'false', thinkingFormat }],
  ]) {
    const node = model.get(key);
    if (!node) {
      newBlocks.push(`${key}:`, ...Object.entries(fields).map(([name, value]) => `  ${name}: ${value}`));
      continue;
    }

    const flow = node.value ? yamlFlowMap(node.rawValue) : null;
    const children = yamlMap(node.children);
    if (node.value ? !flow : node.children.length > 0 && !children.size) {
      setScalar(node, '');
      addAfter(node.sourceIndex, node.indent + 2,
        Object.entries(fields).map(([name, value]) => `${name}: ${value}`));
      continue;
    }
    const missing = Object.entries(fields)
      .filter(([name]) => !(flow?.entries ?? children).has(name))
      .map(([name, value]) => `${name}: ${value}`);
    if (flow) {
      let line = lines[node.sourceIndex];
      const valueOffset = line.replace(/\r?\n$/, '').length - node.rawValue.length;
      if (missing.length) {
        const prefix = node.rawValue.slice(0, flow.end).trimEnd();
        const offset = valueOffset + prefix.length;
        const separator = /[{,]$/.test(prefix) ? '' : ',';
        const spacing = prefix.length === flow.end ? ' ' : '';
        line = line.slice(0, offset) + separator + ' ' + missing.join(', ') + spacing + line.slice(offset);
      }
      const off = key === 'reasoningEfforts' && flow.entries.get('off');
      if (off && !/^:\s*null$/i.test(node.rawValue.slice(off.start, off.end))) {
        line = line.slice(0, valueOffset + off.start) + ': null' + line.slice(valueOffset + off.end);
      }
      lines[node.sourceIndex] = line;
    } else {
      const off = key === 'reasoningEfforts' && children.get('off');
      if (off && !/^null(?:[ \t]+#.*)?[ \t]*$/i.test(off.rawValue ?? '')) setScalar(off, 'null');
      if (missing.length) addAfter(node.sourceIndex, children.values().next().value?.indent ?? node.indent + 2, missing);
    }
  }

  if (newBlocks.length) addAfter(id.sourceIndex, id.keyIndent, newBlocks);
  return lines.join('');
}

export function buildDshOverlayYaml({ llmYaml = '', provider, model, reasoningEffort = 'off', macDesktopAccount = false }) {
  const official = DSH_OFFICIAL_PROVIDERS.has(provider);
  const allowed = official ? DSH_OFFICIAL_EFFORTS : DSH_EFFORT_ORDER;
  const candidate = typeof reasoningEffort === 'string' ? reasoningEffort.trim() : '';
  let effectiveEffort = allowed.includes(candidate) ? candidate : 'off';
  const newline = llmYaml.match(/\r?\n/)?.[0] ?? '\n';
  const patches = [];

  if (llmYaml.trim()) patches.push(llmYaml);
  if (macDesktopAccount && provider === 'deepseek-account') {
    for (const id of ['credentials', 'authorization', 'deepseek-account']) {
      patches.push(`- id: ${id}${newline}  disabled: false`);
    }
  }
  if (official) {
    const thinking = effectiveEffort === 'off' ? 'disabled' : 'enabled';
    for (const [id, plugin] of [
      ['llm-deepseek', 'dsh-llm-deepseek-api-key'],
      ['llm-deepseek-account', 'dsh-llm-deepseek-account'],
    ]) {
      patches.push([
        `- id: ${id}`,
        `  name: "@deepseek-ai/${plugin}"`,
        '  config:',
        `    thinking: ${thinking}`,
        `    reasoningEffort: ${effectiveEffort}`,
      ].join(newline));
    }
  } else {
    const target = findDshOverlayModel(llmYaml, provider, model);
    if (dshReasoningDisabled(target.model)) {
      effectiveEffort = '';
    } else if (target.model) {
      const format = dshThinkingFormat(provider, model, target.provider.get('baseURL')?.value ?? '');
      patches[0] = fillDshModelMaps(llmYaml, target.model, effectiveEffort, format, newline);
    }
  }

  const agent = [
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config:',
    `    provider: ${JSON.stringify(provider)}`,
    `    model: ${JSON.stringify(model)}`,
  ];
  if (effectiveEffort) agent.push(`    reasoningEffort: ${JSON.stringify(effectiveEffort)}`);
  patches.push(agent.join(newline));
  return patches.map((patch) => patch.endsWith('\n') ? patch : patch + newline).join('');
}

function dshCatalogModel(provider, id, name = id, model) {
  const official = DSH_OFFICIAL_PROVIDERS.has(provider);
  if (!official && dshReasoningDisabled(model)) {
    return { id, name, reasoningSupported: false, efforts: [], defaultEffort: null };
  }

  const declared = official ? [] : dshDeclaredEfforts(model);
  const efforts = declared.length ? [...new Set(['off', ...declared])] : [...DSH_OFFICIAL_EFFORTS];
  return {
    id, name, reasoningSupported: true, efforts,
    defaultEffort: efforts.includes('high') ? 'high' : declared[0],
  };
}

export function readDshCatalog(dshHome) {
  const home = resolveDshHome(dshHome);
  const desktop = readDshDesktop(home);
  const byId = new Map();
  function getProvider(id, displayName) {
    if (!byId.has(id)) byId.set(id, { id, displayName, models: new Map() });
    return byId.get(id);
  }

  const deepseek = getProvider('deepseek-official', 'DeepSeek 官方');
  for (const id of DEEPSEEK_MODELS) deepseek.models.set(id, dshCatalogModel(deepseek.id, id));

  for (const [id, entry] of dshDesktopProviders(desktop)) {
    const providerConfig = yamlMap(entry.children);
    const provider = getProvider(id, providerConfig.get('displayName')?.value || id);
    for (const model of yamlSequence(providerConfig.get('models')?.children ?? [])) {
      const modelId = model.get('id')?.value;
      if (modelId) provider.models.set(modelId, dshCatalogModel(id, modelId, model.get('name')?.value || modelId, model));
    }
  }

  const defaultConfig = desktop.find((item) => item.get('id')?.value === 'agent-default-model')?.get('config');
  const desktopConfig = yamlMap(defaultConfig?.children ?? []);
  const provider = desktopConfig.get('provider')?.value;
  const model = desktopConfig.get('model')?.value;
  const reasoningEffort = desktopConfig.get('reasoningEffort')?.value;

  const addDiscoveredModel = (providerId, modelId) => {
    const displayName = providerId === 'qwen' ? 'Qwen（千问 / 兼容渠道）' : providerId;
    const entry = getProvider(providerId, displayName);
    if (!entry.models.has(modelId)) entry.models.set(modelId, dshCatalogModel(providerId, modelId));
  };
  if (model && DSH_OFFICIAL_PROVIDERS.has(provider)) addDiscoveredModel(provider, model);
  for (const event of dshModelEvents(readDshLedger(home))) {
    const providerId = event.provider || (/qwen/i.test(event.model) ? 'qwen' :
      DEEPSEEK_MODELS.includes(event.model) ? deepseek.id : '');
    if (providerId && event.model) addDiscoveredModel(providerId, event.model);
  }

  return {
    dshHome: home,
    installed: fs.statSync(home, { throwIfNoEntry: false })?.isDirectory() ?? false,
    desktopDefault: provider && model ? { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) } : null,
    providers: [...byId.values()].map((entry) => ({ ...entry, models: [...entry.models.values()] })),
  };
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const PEAK_WINDOWS = [[9, 12], [14, 18]];
const OFFICIAL_HOLIDAY_RANGES_BY_YEAR = {
  2026: [
    ['2026-01-01', '2026-01-03'],
    ['2026-02-15', '2026-02-23'],
    ['2026-04-04', '2026-04-06'],
    ['2026-05-01', '2026-05-05'],
    ['2026-06-19', '2026-06-21'],
    ['2026-09-25', '2026-09-27'],
    ['2026-10-01', '2026-10-07'],
  ],
  2027: [
    ['2027-01-01', '2027-01-03'],
    ['2027-02-05', '2027-02-13'],
    ['2027-04-03', '2027-04-05'],
    ['2027-05-01', '2027-05-05'],
    ['2027-06-09', '2027-06-09'],
    ['2027-09-15', '2027-09-15'],
    ['2027-10-01', '2027-10-07'],
  ],
};
const VERIFIED_LUNAR_FESTIVALS = {
  2028: { spring: '2028-01-26', dragonBoat: '2028-05-28', midAutumn: '2028-10-03' },
  2029: { spring: '2029-02-13', dragonBoat: '2029-06-16', midAutumn: '2029-09-22' },
  2030: { spring: '2030-02-03', dragonBoat: '2030-06-05', midAutumn: '2030-09-12' },
  2031: { spring: '2031-01-23', dragonBoat: '2031-06-24', midAutumn: '2031-10-01' },
  2032: { spring: '2032-02-11', dragonBoat: '2032-06-12', midAutumn: '2032-09-19' },
  2033: { spring: '2033-01-31', dragonBoat: '2033-06-01', midAutumn: '2033-09-08' },
  2034: { spring: '2034-02-19', dragonBoat: '2034-06-20', midAutumn: '2034-09-27' },
  2035: { spring: '2035-02-08', dragonBoat: '2035-06-10', midAutumn: '2035-09-16' },
};
const chineseCalendar = new Intl.DateTimeFormat('en-u-ca-chinese', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric',
});
const estimatedLunarFestivalsByYear = new Map();
const ISO_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function normalizeHolidayRanges(entries) {
  if (!Array.isArray(entries)) return [];
  const ranges = [];
  for (const entry of entries) {
    const range = typeof entry === 'string' ? [entry, entry] : entry;
    if (!Array.isArray(range) || range.length !== 2) continue;
    const [start, end] = range;
    if (typeof start !== 'string' || typeof end !== 'string') continue;
    if (ISO_DAY_PATTERN.test(start) && ISO_DAY_PATTERN.test(end) && start <= end) ranges.push([start, end]);
  }
  return ranges;
}

function readCustomHolidayRanges(dataDir) {
  if (!dataDir) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dataDir, 'holidays.json'), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return Object.fromEntries(Object.entries(parsed)
      .filter(([year]) => /^\d{4}$/.test(year))
      .map(([year, entries]) => [year, normalizeHolidayRanges(entries)])
      .filter(([, ranges]) => ranges.length > 0));
  } catch {
    return null;
  }
}

function formatIsoYear(year) {
  if (year >= 0 && year <= 9999) return String(year).padStart(4, '0');
  return `${year < 0 ? '-' : '+'}${String(Math.abs(year)).padStart(6, '0')}`;
}

function shiftIsoDay(day, offset) {
  const millis = Date.parse(`${day}T00:00:00Z`) + offset * DAY_MS;
  return new Date(millis).toISOString().split('T')[0];
}

function getQingmingDate(year) {
  const y = year % 100;
  const day = year >= 2000 && year <= 2099
    ? Math.floor(y * 0.2422 + 4.81) - Math.floor(y / 4)
    : 5;
  return `${formatIsoYear(year)}-04-${String(day).padStart(2, '0')}`;
}

function findLunarFestival(year, start, end, lunarMonth, lunarDay) {
  const startMs = Date.parse(`${year}-${start}T00:00:00Z`);
  const endMs = Date.parse(`${year}-${end}T00:00:00Z`);
  for (let millis = startMs; millis <= endMs; millis += DAY_MS) {
    const date = new Date(millis);
    const parts = chineseCalendar.formatToParts(date);
    const month = parts.find(({ type }) => type === 'month')?.value;
    const day = parts.find(({ type }) => type === 'day')?.value;
    // Leap months have a "bis" suffix and do not match the regular month.
    if (month === lunarMonth && day === lunarDay) return date.toISOString().split('T')[0];
  }
  return null;
}

function estimateLunarFestivals(year) {
  if (!estimatedLunarFestivalsByYear.has(year)) {
    estimatedLunarFestivalsByYear.set(year, {
      spring: findLunarFestival(year, '01-15', '02-25', '1', '1'),
      dragonBoat: findLunarFestival(year, '05-20', '06-30', '5', '5'),
      midAutumn: findLunarFestival(year, '09-01', '10-15', '8', '15'),
    });
  }
  return estimatedLunarFestivalsByYear.get(year);
}

export function getChineseHolidaySchedule(year, customHolidays) {
  const yearNumber = Number(year);
  const isoYear = formatIsoYear(yearNumber);
  const customRanges = normalizeHolidayRanges(customHolidays?.[isoYear]);
  if (customRanges.length > 0) return { ranges: customRanges, source: 'custom' };

  const officialRanges = OFFICIAL_HOLIDAY_RANGES_BY_YEAR[isoYear];
  if (officialRanges) return { ranges: officialRanges.map(([start, end]) => [start, end]), source: 'official' };

  const { spring, dragonBoat, midAutumn } = VERIFIED_LUNAR_FESTIVALS[isoYear] ?? estimateLunarFestivals(isoYear);
  const qingming = getQingmingDate(yearNumber);
  const ranges = [[`${isoYear}-01-01`, `${isoYear}-01-01`]];
  if (spring) ranges.push([shiftIsoDay(spring, -1), shiftIsoDay(spring, 6)]);
  ranges.push([qingming, qingming], [`${isoYear}-05-01`, `${isoYear}-05-05`]);
  if (dragonBoat) ranges.push([dragonBoat, dragonBoat]);
  if (midAutumn) ranges.push([midAutumn, midAutumn]);
  ranges.push([`${isoYear}-10-01`, `${isoYear}-10-07`]);
  return { ranges, source: 'estimated' };
}

function valleyDayReason(date, customHolidays) {
  const day = date.toISOString().split('T')[0];
  const { ranges, source } = getChineseHolidaySchedule(date.getUTCFullYear(), customHolidays);
  if (ranges.some(([start, end]) => day >= start && day <= end)) {
    return source === 'estimated' ? '法定节假日全天谷价（历法推算）' : '法定节假日全天谷价';
  }
  return [0, 6].includes(date.getUTCDay()) ? '周末全天谷价' : null;
}

export function getDeepSeekPricingTier(nowMs = Date.now(), { customHolidays } = {}) {
  // Shift to Beijing wall-clock time, then use UTC getters to avoid the host time zone.
  const beijingTime = new Date(nowMs + BEIJING_OFFSET_MS);
  const hour = beijingTime.getUTCHours();
  let dayStart = Math.floor(beijingTime.getTime() / DAY_MS) * DAY_MS;
  const dayReason = Number.isFinite(dayStart) ? valleyDayReason(beijingTime, customHolidays) : null;
  const window = dayReason ? undefined : PEAK_WINDOWS.find(([start, end]) => hour >= start && hour < end);
  const isPeak = Boolean(window);
  let nextHour = window?.[1] ?? (dayReason ? undefined : PEAK_WINDOWS.find(([start]) => start > hour)?.[0]);
  let daysAhead = 0;
  while (nextHour === undefined && Number.isFinite(dayStart) && daysAhead < 60) {
    dayStart += DAY_MS;
    daysAhead += 1;
    const nextDay = new Date(dayStart);
    if (!Number.isFinite(nextDay.getTime())) break;
    if (!valleyDayReason(nextDay, customHolidays)) nextHour = PEAK_WINDOWS[0][0];
  }
  const nextChange = new Date(dayStart + nextHour * 60 * 60 * 1000 - BEIJING_OFFSET_MS);
  return {
    tier: isPeak ? 'peak' : 'valley',
    isPeak,
    label: isPeak ? '峰价' : '谷价',
    multiplier: isPeak ? 2 : 1,
    reason: isPeak ? '工作日高峰 (09:00-12:00 / 14:00-18:00)' : dayReason ?? '空闲时段',
    nextChangeAt: Number.isFinite(nextChange.getTime()) ? nextChange.toISOString() : null,
    nextTier: isPeak ? 'valley' : 'peak',
    nextLabel: isPeak ? '谷价' : '峰价',
  };
}

export function readDshUsage(dshHome, { dataDir } = {}) {
  const ledger = readDshLedger(resolveDshHome(dshHome));
  const accounting = ledger?.accounting;
  const currency = accounting?.books?.[accounting.active]?.currency;
  const balance = Number.isFinite(ledger?.lastBalance) ? ledger.lastBalance : null;
  const todayUsage = Number.isFinite(ledger?.todayUsage) ? ledger.todayUsage : null;
  return {
    available: balance !== null || todayUsage !== null,
    currency: typeof currency === 'string' && currency.trim() ? currency.trim() : 'CNY',
    balance,
    todayUsage,
    date: typeof ledger?.date === 'string' && ledger.date.trim() ? ledger.date.trim() : null,
    recentModels: [...new Set(dshModelEvents(ledger).slice(-10).reverse().map(({ model }) => model).filter(Boolean))],
    pricingTier: getDeepSeekPricingTier(Date.now(), { customHolidays: readCustomHolidayRanges(dataDir) }),
    source: 'local-ledger',
    warning: null,
  };
}

const dshRefreshByHome = new Map();
const DSH_REFRESH_COOLDOWN_MS = 15_000;
const DSH_ERROR_COOLDOWN_MS = 3_000;

function readDshCredentials(home) {
  const root = yamlMap(readYamlLines(path.join(home, '.credentials.yaml')));
  const records = yamlMap(root.get('records')?.children ?? []);
  const account = yamlMap(records.get('deepseek-account-platform/default')?.children ?? []);
  const payload = yamlMap(account.get('payload')?.children ?? []);
  const refs = yamlMap(root.get('refs')?.children ?? []);
  return {
    token: payload.get('token')?.value,
    issuer: payload.get('issuer')?.value || 'https://platform.deepseek.com',
    apiKey: refs.get('DEEPSEEK_API_KEY')?.value || process.env.DEEPSEEK_API_KEY,
  };
}

async function fetchDshBalanceJson(url, headers) {
  const response = await fetch(url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(10_000),
    redirect: 'error',
  });
  return response.ok ? response.json() : null;
}

function walletAmount(value) {
  if (typeof value === 'string' && /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) {
    value = Number(value);
  }
  return Number.isFinite(value) ? value : null;
}

function preferredCurrency(rows) {
  const currencies = rows.map((row) => row?.currency).filter((currency) => currency === 'CNY' || currency === 'USD');
  return currencies.includes('CNY') ? 'CNY' : currencies[0];
}

async function readDshAccountBalance({ token, issuer }) {
  const base = new URL(issuer);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) return null;
  const url = `${base.href.replace(/\/+$/, '')}/api/v0/users/get_user_summary`;
  const result = await fetchDshBalanceJson(url, { 'x-dsh-auth-token': token });
  const data = result?.code === 0 && result.data?.biz_code === 0 ? result.data.biz_data : null;
  const normal = data?.normal_wallets;
  const bonus = data?.bonus_wallets;
  if (!Array.isArray(normal) || !Array.isArray(bonus)) return null;
  const currency = preferredCurrency([...normal, ...bonus]);
  if (!currency && (normal.length || bonus.length)) return null;

  const sumWallets = (wallets) => wallets
    .filter((wallet) => wallet?.currency === currency)
    .reduce((sum, wallet) => sum + (walletAmount(wallet.balance) ?? NaN), 0);
  const rechargeBalance = sumWallets(normal);
  const bonusBalance = sumWallets(bonus);
  const balance = Number((rechargeBalance + bonusBalance).toFixed(6));
  if (!Number.isFinite(balance)) return null;
  return { balance, rechargeBalance, bonusBalance, currency: currency ?? 'CNY', source: 'live-account' };
}

async function readDshApiBalance(apiKey) {
  const result = await fetchDshBalanceJson('https://api.deepseek.com/user/balance', { Authorization: `Bearer ${apiKey}` });
  if (!Array.isArray(result?.balance_infos)) return null;
  const currency = preferredCurrency(result.balance_infos);
  const entry = result.balance_infos.find((row) => row?.currency === currency);
  const balance = walletAmount(entry?.total_balance);
  const rechargeBalance = walletAmount(entry?.topped_up_balance);
  const bonusBalance = walletAmount(entry?.granted_balance);
  if (balance === null || rechargeBalance === null || bonusBalance === null) return null;
  return { balance, rechargeBalance, bonusBalance, currency, source: 'live-api' };
}

export async function refreshDshUsage(dshHome, { dataDir } = {}) {
  const home = resolveDshHome(dshHome);
  const previous = dshRefreshByHome.get(home);
  if (previous?.inFlight) {
    return { ...readDshUsage(home, { dataDir }), warning: '余额正在刷新，暂显示本地账本。' };
  }
  const now = Date.now();
  if (previous?.retryAt > now) {
    const seconds = Math.ceil((previous.retryAt - now) / 1000);
    return { ...readDshUsage(home, { dataDir }), warning: `请在 ${seconds} 秒后刷新，暂显示本地账本。` };
  }

  dshRefreshByHome.set(home, { inFlight: true });
  let live = null;
  try {
    const credentials = readDshCredentials(home);
    if (credentials.token) live = await readDshAccountBalance(credentials).catch(() => null);
    if (!live && credentials.apiKey) live = await readDshApiBalance(credentials.apiKey).catch(() => null);

    const local = readDshUsage(home, { dataDir });
    if (live) {
      return { ...local, ...live, ledgerCurrency: local.currency, available: true, updatedAt: new Date().toISOString() };
    }
    const warning = credentials.token || credentials.apiKey
      ? '实时余额刷新失败，登录态可能已过期或网络不可用。已显示本地账本。'
      : '未配置 DeepSeek 登录态或 API Key，已显示本地账本。';
    return { ...local, warning };
  } finally {
    const cooldown = live ? DSH_REFRESH_COOLDOWN_MS : DSH_ERROR_COOLDOWN_MS;
    dshRefreshByHome.set(home, { retryAt: Date.now() + cooldown });
  }
}

function formatSlug(slug) {
  return String(slug)
    .split('-')
    .map((part) => (part.toLowerCase() === 'gpt' ? 'GPT' : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(' ');
}

export function readModelsCatalog(codexHome) {
  const home = resolveCodexHome(codexHome);
  const cachePath = path.join(home, 'models_cache.json');
  let rawModels = [];

  try {
    if (fs.existsSync(cachePath)) {
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      rawModels = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.models) ? parsed.models : [];
    }
  } catch {
    rawModels = [];
  }

  const normalized = [];
  const seen = new Set();

  for (const item of rawModels) {
    if (!item || typeof item !== 'object' || !item.slug) continue;
    const slug = String(item.slug).trim();
    if (!slug || seen.has(slug)) continue;
    if (item.visibility === 'hide' || item.hidden === true) continue;
    seen.add(slug);

    const rawEfforts = Array.isArray(item.supported_reasoning_levels)
      ? item.supported_reasoning_levels
      : [];
    const efforts = rawEfforts
      .map((entry) => {
        if (typeof entry === 'string') return { effort: entry, description: '' };
        if (entry && typeof entry === 'object' && entry.effort) {
          return { effort: String(entry.effort), description: String(entry.description || '') };
        }
        return null;
      })
      .filter((x) => x && ALLOWED_EFFORTS.has(x.effort));

    const priorityTier = Array.isArray(item.service_tiers)
      ? item.service_tiers.find((tier) => tier?.id === 'priority')
      : null;
    normalized.push({
      slug,
      displayName: item.display_name ? String(item.display_name) : formatSlug(slug),
      description: item.description ? String(item.description) : '',
      supportsFast: Boolean(priorityTier) || (Array.isArray(item.additional_speed_tiers) && item.additional_speed_tiers.includes('fast')),
      fastTierDescription: typeof priorityTier?.description === 'string' ? priorityTier.description : null,
      defaultEffort:
        typeof item.default_reasoning_level === 'string' && ALLOWED_EFFORTS.has(item.default_reasoning_level)
          ? item.default_reasoning_level
          : efforts[0]?.effort || 'medium',
      efforts: efforts.length ? efforts : [...FALLBACK_EFFORTS],
    });
  }

  if (!normalized.length) {
    return [
      {
        slug: 'gpt-6.2-sol',
        displayName: 'GPT-6.2 Sol',
        description: 'Default Codex reasoning model',
        supportsFast: false,
        fastTierDescription: null,
        defaultEffort: 'low',
        efforts: [...FALLBACK_EFFORTS],
      },
      {
        slug: 'gpt-6.2-astra',
        displayName: 'GPT-6.2 Astra',
        description: 'High-capacity Codex model',
        supportsFast: false,
        fastTierDescription: null,
        defaultEffort: 'medium',
        efforts: [...FALLBACK_EFFORTS],
      },
    ];
  }

  normalized.sort((a, b) => {
    const ia = PRIORITY_MODELS.indexOf(a.slug);
    const ib = PRIORITY_MODELS.indexOf(b.slug);
    if (ia !== -1 || ib !== -1) {
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    }
    return a.slug.localeCompare(b.slug);
  });

  return normalized;
}

function splitTopLevelToml(content) {
  const topLines = [];
  let start = 0;
  let depth = 0;
  // Consume quoted strings and comments as single tokens. Newlines inside
  // a multiline string or array cannot start a top-level key or table.
  const tokens = /"""(?:\\[\s\S]|"(?!"")|[^"\\])*"{3,5}|'''(?:'(?!'')|[^'])*'{3,5}|"(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'|#[^\r\n]*|[\[\]{}]|\r?\n/g;
  for (const { 0: token, index } of content.matchAll(tokens)) {
    if (token === '[' && depth === 0 && /^[ \t\uFEFF]*$/.test(content.slice(start, index))) {
      return { topLines, rest: content.slice(start) };
    }
    if (token === '[' || token === '{') depth++;
    if (token === ']' || token === '}') depth--;
    if (token.endsWith('\n') && depth === 0) {
      const end = index + token.length;
      topLines.push(content.slice(start, end));
      start = end;
    }
  }
  if (start < content.length) topLines.push(content.slice(start));
  return { topLines, rest: '' };
}

function matchGlobalConfigEntry(line) {
  // Capture indentation, key spelling, inline comment, and line ending for edits.
  return line.match(/^([ \t\uFEFF]*(["']?)(model|model_reasoning_effort|service_tier)\2[ \t]*=[ \t]*)("(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'|[^#\s]+)([ \t]*(?:#[^\r\n]*)?(?:\r?\n)?)$/);
}

export function readGlobalConfig(codexHome) {
  const home = resolveCodexHome(codexHome);
  const configPath = path.join(home, 'config.toml');
  if (!fs.existsSync(configPath)) {
    return { path: configPath, exists: false, model: null, reasoningEffort: null, serviceTier: null, fastMode: false };
  }
  const content = fs.readFileSync(configPath, 'utf8');
  const { topLines } = splitTopLevelToml(content);
  const values = new Map();

  for (const line of topLines) {
    const entry = matchGlobalConfigEntry(line);
    if (!entry) continue;
    const [, , , key, value] = entry;
    values.set(key, value.replace(/^(['"])(.*)\1$/, '$2'));
  }

  const serviceTier = values.get('service_tier') ?? null;
  return {
    path: configPath,
    exists: true,
    model: values.get('model') ?? null,
    reasoningEffort: values.get('model_reasoning_effort') ?? null,
    serviceTier,
    fastMode: serviceTier === 'priority' || serviceTier === 'fast',
  };
}

export function syncGlobalConfig(codexHome, { model, reasoningEffort, fastMode }) {
  if (!model || typeof model !== 'string' || !model.trim()) {
    throw new Error('同步失败：model 不能为空');
  }
  if (!reasoningEffort || !ALLOWED_EFFORTS.has(reasoningEffort)) {
    throw new Error(`同步失败：不支持的推理强度 ${reasoningEffort}`);
  }
  if (fastMode !== undefined && typeof fastMode !== 'boolean') {
    throw new Error('同步失败：fastMode 必须为布尔值');
  }

  const home = resolveCodexHome(codexHome);
  fs.mkdirSync(home, { recursive: true });
  const configPath = path.join(home, 'config.toml');
  const backupPath = path.join(home, 'config.toml.codex-desk.bak');

  let content = '';
  if (fs.existsSync(configPath)) {
    content = fs.readFileSync(configPath, 'utf8');
    fs.writeFileSync(backupPath, content, 'utf8');
  }

  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
  const { topLines, rest } = splitTopLevelToml(content.slice(bom.length));
  const updates = new Map([
    ['model', JSON.stringify(model.trim())],
    ['model_reasoning_effort', JSON.stringify(reasoningEffort)],
  ]);
  if (fastMode !== undefined) updates.set('service_tier', fastMode ? '"priority"' : '"default"');
  const replaced = new Set();
  const updatedTop = topLines.map((line) => {
    const entry = matchGlobalConfigEntry(line);
    if (!entry) return line;
    const [, prefix, , key, , suffix] = entry;
    if (!updates.has(key)) return line;
    replaced.add(key);
    return prefix + updates.get(key) + suffix;
  });

  // Insert missing keys right after existing non-empty top-level lines
  let insertAt = updatedTop.length;
  while (insertAt > 0 && updatedTop[insertAt - 1].trim() === '') {
    insertAt -= 1;
  }
  const toInsert = [...updates]
    .filter(([key]) => !replaced.has(key))
    .map(([key, value]) => key + ' = ' + value + eol);
  if (toInsert.length) {
    if (insertAt > 0 && !updatedTop[insertAt - 1].endsWith('\n')) updatedTop[insertAt - 1] += eol;
    updatedTop.splice(insertAt, 0, ...toInsert);
  }

  const nextContent = bom + updatedTop.join('') + rest;
  fs.writeFileSync(configPath, nextContent, 'utf8');

  return {
    synced: true,
    backupPath: fs.existsSync(backupPath) ? backupPath : null,
    globalConfig: readGlobalConfig(home),
  };
}

function collectJsonlFiles(rootDir, out = []) {
  if (!fs.existsSync(rootDir)) return out;
  let entries;
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      collectJsonlFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      try {
        const stat = fs.statSync(full);
        out.push({ path: full, mtimeMs: stat.mtimeMs });
      } catch {
        // ignore unreadable file
      }
    }
  }
  return out;
}

function extractRateLimitsFromObject(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj.rate_limits && typeof obj.rate_limits === 'object') return obj.rate_limits;
  if (obj.rateLimits && typeof obj.rateLimits === 'object') return obj.rateLimits;
  if (obj.payload && typeof obj.payload === 'object') {
    const nested = extractRateLimitsFromObject(obj.payload);
    if (nested) return nested;
  }
  if (obj.info && typeof obj.info === 'object') {
    const nested = extractRateLimitsFromObject(obj.info);
    if (nested) return nested;
  }
  return null;
}

function normalizeWindow(win) {
  if (!win || typeof win !== 'object') return null;
  const rawUsed =
    win.used_percent ?? win.usedPercent ?? (win.remaining_percent != null ? 100 - Number(win.remaining_percent) : null);
  if (rawUsed == null || !Number.isFinite(Number(rawUsed))) return null;
  const usedPercent = Math.max(0, Math.min(100, Number(Number(rawUsed).toFixed(1))));
  const remainingPercent = Math.max(0, Math.min(100, Number((100 - usedPercent).toFixed(1))));
  const rawMinutes = win.window_minutes ?? win.windowDurationMins ?? win.windowMinutes;
  const rawSeconds = win.window_seconds ?? win.limit_window_seconds ?? win.windowDurationSeconds;
  const windowMinutes =
    rawMinutes != null && Number.isFinite(Number(rawMinutes)) && Number(rawMinutes) > 0
      ? Number(rawMinutes)
      : rawSeconds != null && Number.isFinite(Number(rawSeconds)) && Number(rawSeconds) > 0
        ? Math.round(Number(rawSeconds) / 60)
        : null;
  const rawResets = win.resets_at ?? win.resetsAt ?? null;
  let resetsAt = null;
  if (rawResets != null) {
    const num = Number(rawResets);
    if (Number.isFinite(num) && num > 0) {
      resetsAt = num > 1e12 ? Math.floor(num / 1000) : Math.floor(num);
    }
  }
  const expired = Boolean(resetsAt && resetsAt * 1000 <= Date.now());
  return { usedPercent, remainingPercent, windowMinutes, resetsAt, expired };
}

function isWeeklyWindow(win, refNowMs) {
  if (!win) return false;
  if (win.windowMinutes != null) return win.windowMinutes >= 1440;
  if (win.resetsAt != null && Number.isFinite(refNowMs)) {
    return win.resetsAt * 1000 - refNowMs > 6 * 60 * 60 * 1000;
  }
  return false;
}

export function buildQuotaPayload(rateLimits, { source, updatedAt, warning = null }) {
  if (!rateLimits || typeof rateLimits !== 'object') {
    return {
      available: false,
      source,
      updatedAt: updatedAt || null,
      planType: null,
      fiveHour: null,
      weekly: null,
      warning,
    };
  }
  const parsedUpdatedAt = updatedAt ? Date.parse(updatedAt) : NaN;
  const refNowMs = Number.isFinite(parsedUpdatedAt) ? parsedUpdatedAt : Date.now();
  const primary = normalizeWindow(rateLimits.primary);
  const secondary = normalizeWindow(rateLimits.secondary);

  let fiveHour = null;
  let weekly = null;
  if (primary && secondary) {
    const shouldSwap = primary.windowMinutes && secondary.windowMinutes
      ? primary.windowMinutes > secondary.windowMinutes
      : isWeeklyWindow(primary, refNowMs) && !isWeeklyWindow(secondary, refNowMs);
    fiveHour = shouldSwap ? secondary : primary;
    weekly = shouldSwap ? primary : secondary;
  } else if (primary) {
    if (isWeeklyWindow(primary, refNowMs)) {
      weekly = primary;
    } else {
      fiveHour = primary;
    }
  } else if (secondary) {
    if (secondary.windowMinutes != null && secondary.windowMinutes < 1440) {
      fiveHour = secondary;
    } else {
      weekly = secondary;
    }
  }

  return {
    available: Boolean(fiveHour || weekly),
    source,
    updatedAt: updatedAt || new Date().toISOString(),
    planType: rateLimits.plan_type || rateLimits.planType || null,
    fiveHour,
    weekly,
    warning,
  };
}

export function readLocalSessionQuota(codexHome) {
  const home = resolveCodexHome(codexHome);
  const files = [
    ...collectJsonlFiles(path.join(home, 'sessions')),
    ...collectJsonlFiles(path.join(home, 'archived_sessions')),
  ].sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const file of files.slice(0, 15)) {
    let text;
    try {
      text = fs.readFileSync(file.path, 'utf8');
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i];
      if (!line || !line.includes('rate_limits')) continue;
      try {
        const obj = JSON.parse(line);
        const rl = extractRateLimitsFromObject(obj);
        if (rl && (rl.primary || rl.secondary)) {
          return buildQuotaPayload(rl, {
            source: 'local-session',
            updatedAt: obj.timestamp || new Date(file.mtimeMs).toISOString(),
            warning: null,
          });
        }
      } catch {
        // skip malformed jsonl line
      }
    }
  }

  return buildQuotaPayload(null, {
    source: 'local-session',
    updatedAt: null,
    warning: '尚未在本地 Codex 会话中找到额度快照，运行一次 Codex 后会自动出现。',
  });
}

const CLI_PROBE_TIMEOUT_MS = 5000;
const CLI_MISS_CACHE_MS = 30_000;
const CLI_PROBE_OPTIONS = { encoding: 'utf8', windowsHide: true, timeout: CLI_PROBE_TIMEOUT_MS };
const WIN_CLI_EXTS = ['.exe', '.com', '.cmd', '.bat'];

let cachedCodexBinary = null;
let cachedDshBinary = null;
let lastCodexBinOverride;
let codexLastMissingAt = -Infinity;
let dshLastMissingAt = -Infinity;

function isRegularFile(file) {
  try {
    return Boolean(file && fs.statSync(file, { throwIfNoEntry: false })?.isFile());
  } catch {
    return false;
  }
}

function isCliFile(file, platform = process.platform) {
  if (typeof file !== 'string' || !isRegularFile(file)) return false;
  if (platform === 'darwin') {
    try { fs.accessSync(file, fs.constants.X_OK); }
    catch { return false; }
  }
  return platform !== 'win32' || WIN_CLI_EXTS.includes(path.extname(file).toLowerCase());
}

export function resolveCliCandidate(file, platform = process.platform) {
  if (isCliFile(file, platform)) return file;
  if (platform !== 'win32' || typeof file !== 'string' || !file) return null;

  const ext = path.extname(file);
  if (WIN_CLI_EXTS.includes(ext.toLowerCase())) return null;
  const stem = file.slice(0, file.length - ext.length);
  return WIN_CLI_EXTS.map((suffix) => stem + suffix)
    .find((candidate) => isCliFile(candidate, platform)) ?? null;
}

export function pickCliCandidate(candidates, platform = process.platform) {
  const matches = candidates.filter((file) => isCliFile(file, platform));
  if (platform !== 'win32') return matches[0] ?? null;

  const priority = (file) => WIN_CLI_EXTS.indexOf(path.extname(file).toLowerCase());
  return matches.sort((a, b) => priority(a) - priority(b))[0] ?? null;
}

function findCliOnPath(name) {
  const command = process.platform === 'win32' ? 'where.exe' : 'which';
  const result = spawnSync(command, [name], CLI_PROBE_OPTIONS);
  if (result.status !== 0) return null;
  return pickCliCandidate(result.stdout.split(/\r?\n/).map((line) => line.trim()));
}

export function findMacAppCli(agent, roots = [path.join(os.homedir(), 'Applications'), '/Applications']) {
  const bundled = agent === 'codex'
    ? ['ChatGPT.app/Contents/Resources/codex-cli/bin/codex', 'Codex.app/Contents/Resources/codex']
    : ['DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'];
  for (const root of roots) {
    for (const relative of bundled) {
      const file = path.join(root, relative);
      if (isCliFile(file, 'darwin')) return file;
    }
  }
  return null;
}

export function findCodexBinary() {
  const override = process.env.CODEX_BIN;
  if (override !== lastCodexBinOverride) {
    lastCodexBinOverride = override;
    cachedCodexBinary = null;
    codexLastMissingAt = -Infinity;
  }
  const overrideBinary = resolveCliCandidate(override);
  if (overrideBinary) {
    codexLastMissingAt = -Infinity;
    return overrideBinary;
  }
  if (isCliFile(cachedCodexBinary)) return cachedCodexBinary;
  if (Date.now() - codexLastMissingAt < CLI_MISS_CACHE_MS) return null;

  cachedCodexBinary = (process.platform === 'darwin' ? findMacAppCli('codex') : null) ?? findCliOnPath('codex');
  if (cachedCodexBinary) return cachedCodexBinary;

  // Query MSIX / Store package dynamically because WindowsApps rejects readdirSync for standard users
  // and auto-updates change the versioned folder name.
  if (process.platform === 'win32') {
    const psRes = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation",
      ],
      CLI_PROBE_OPTIONS,
    );
    if (psRes.status === 0 && psRes.stdout) {
      const installDir = psRes.stdout.trim();
      if (installDir) {
        const exe = path.join(installDir, 'app', 'resources', 'codex.exe');
        if (isCliFile(exe)) {
          cachedCodexBinary = exe;
          return exe;
        }
      }
    }
  }

  const programFiles = process.env.ProgramW6432 || process.env.ProgramFiles;
  const winAppsRoot = process.platform === 'win32' && programFiles && path.join(programFiles, 'WindowsApps');
  try {
    if (winAppsRoot && fs.existsSync(winAppsRoot)) {
      const pkgs = fs
        .readdirSync(winAppsRoot)
        .filter((name) => name.startsWith('OpenAI.Codex_'))
        .sort()
        .reverse();
      for (const pkg of pkgs) {
        const exe = path.join(winAppsRoot, pkg, 'app', 'resources', 'codex.exe');
        if (isCliFile(exe)) {
          cachedCodexBinary = exe;
          return exe;
        }
      }
    }
  } catch {
    // WindowsApps listing is normally restricted for non-SYSTEM accounts
  }

  if (process.platform === 'win32' && process.env.APPDATA) {
    const npmBin = resolveCliCandidate(path.join(process.env.APPDATA, 'npm', 'codex'));
    if (npmBin) {
      cachedCodexBinary = npmBin;
      return npmBin;
    }
  }
  codexLastMissingAt = Date.now();
  return null;
}

function findWindowsDshBinary() {
  const cliPath = path.join('resources', 'runtime', 'cli', 'bin', 'dsh.cmd');
  const query = [
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    "$keys = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', " +
      "'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', " +
      "'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'",
    '$installs = Get-ItemProperty -Path $keys -ErrorAction SilentlyContinue | ' +
      'Where-Object { $_.DisplayName -like "*DeepSeek*" }',
    'foreach ($install in $installs) {',
    '  $location = [Environment]::ExpandEnvironmentVariables(([string]$install.InstallLocation).Trim().Trim([char]34))',
    "  $icon = ([string]$install.DisplayIcon).Trim() -replace ',\\s*-?\\d+\\s*$', ''",
    '  $iconPath = [Environment]::ExpandEnvironmentVariables($icon.Trim().Trim([char]34))',
    '  $iconDir = if ($iconPath) { try { [IO.Path]::GetDirectoryName($iconPath) } catch {} }',
    '  foreach ($dir in @($location, $iconDir)) {',
    '    if (!$dir) { continue }',
    "    $candidate = Join-Path $dir 'resources\\runtime\\cli\\bin\\dsh.cmd' -ErrorAction SilentlyContinue",
    '    if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { $candidate; exit 0 }',
    '  }',
    '}',
  ].join('\n');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], CLI_PROBE_OPTIONS);
  if (result.status === 0 && isCliFile(result.stdout.trim())) return result.stdout.trim();

  const { LOCALAPPDATA, ProgramFiles, ProgramW6432 } = process.env;
  const programs = LOCALAPPDATA && path.join(LOCALAPPDATA, 'Programs');
  return [programs, ProgramFiles, ProgramW6432].filter(Boolean)
    .map((root) => path.join(root, 'DeepSeek Harness', cliPath))
    .find((file) => isCliFile(file)) ?? null;
}

export function findDshBinary() {
  const overrideBinary = resolveCliCandidate(process.env.DSH_CLI_PATH);
  if (overrideBinary) return overrideBinary;
  if (isCliFile(cachedDshBinary)) return cachedDshBinary;
  if (Date.now() - dshLastMissingAt < CLI_MISS_CACHE_MS) return null;

  cachedDshBinary = (process.platform === 'darwin' ? findMacAppCli('dsh') : null) ?? findCliOnPath('dsh');
  if (!cachedDshBinary && process.platform === 'win32') cachedDshBinary = findWindowsDshBinary();
  if (!cachedDshBinary) dshLastMissingAt = Date.now();
  return cachedDshBinary;
}

export function detectAgentAvailability({ codexHome, dshHome, codexInstalled, dshInstalled } = {}) {
  const codexDir = resolveCodexHome(codexHome);
  const dshDir = resolveDshHome(dshHome);
  return {
    codex: {
      installed: typeof codexInstalled === 'boolean' ? codexInstalled : Boolean(findCodexBinary()),
      hasLocalData: ['config.toml', 'models_cache.json', 'sessions']
        .some((name) => fs.existsSync(path.join(codexDir, name))),
    },
    dsh: {
      installed: typeof dshInstalled === 'boolean' ? dshInstalled : Boolean(findDshBinary()),
      hasLocalData: ['.credentials.yaml', path.join('profiles', 'desktop', 'cordis.patch.yml'), '.dshw-usage.json']
        .some((name) => fs.existsSync(path.join(dshDir, name))),
    },
  };
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'darwin') {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* process group already exited */ }
    return;
  }
  try {
    spawnSync('taskkill.exe', ['/T', '/F', '/PID', String(child.pid)], {
      stdio: 'ignore',
      windowsHide: true,
    });
  } catch {
    // ignore
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // ignore
  }
}

function normalizeProxyUrl(raw, fallbackScheme = 'http') {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return trimmed;
  return `${fallbackScheme}://${trimmed}`;
}

function resolveWindowsProxyEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  if (
    process.platform !== 'win32' ||
    env.HTTPS_PROXY ||
    env.https_proxy ||
    env.HTTP_PROXY ||
    env.http_proxy ||
    env.ALL_PROXY ||
    env.all_proxy
  ) {
    return env;
  }

  try {
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
    const enableRes = spawnSync('reg.exe', ['query', key, '/v', 'ProxyEnable'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2000,
    });
    if (enableRes.status !== 0 || !/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(enableRes.stdout || '')) {
      return env;
    }

    const serverRes = spawnSync('reg.exe', ['query', key, '/v', 'ProxyServer'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2000,
    });
    const match = (serverRes.stdout || '').match(/ProxyServer\s+REG_SZ\s+(.+)/i);
    const rawServer = match ? match[1].trim() : '';
    if (!rawServer) return env;

    let httpProxy = null;
    let httpsProxy = null;
    let socksProxy = null;

    if (rawServer.includes('=')) {
      for (const part of rawServer.split(';')) {
        const eqIdx = part.indexOf('=');
        if (eqIdx <= 0) continue;
        const proto = part.slice(0, eqIdx).trim().toLowerCase();
        const addr = part.slice(eqIdx + 1).trim();
        if (proto === 'http') httpProxy = normalizeProxyUrl(addr, 'http');
        else if (proto === 'https') httpsProxy = normalizeProxyUrl(addr, 'http');
        else if (proto === 'socks' || proto === 'socks5') socksProxy = normalizeProxyUrl(addr, 'socks5');
      }
    } else {
      const unified = normalizeProxyUrl(rawServer, 'http');
      httpProxy = unified;
      httpsProxy = unified;
    }

    const effectiveHttps = httpsProxy || httpProxy || socksProxy;
    const effectiveHttp = httpProxy || httpsProxy || socksProxy;
    if (effectiveHttp) {
      env.HTTP_PROXY = effectiveHttp;
    }
    if (effectiveHttps) {
      env.HTTPS_PROXY = effectiveHttps;
    }
    if (!env.NO_PROXY && !env.no_proxy) {
      env.NO_PROXY = 'localhost,127.0.0.1,::1';
    }
  } catch {
    // ignore registry read errors and fall back to direct connection
  }
  return env;
}

export function resolveCodexAppServerSpawn(
  exe,
  baseEnv = process.env,
  { platform = process.platform, execPath = process.execPath } = {},
) {
  const ext = path.extname(exe).toLowerCase();
  if (platform !== 'win32' || (ext !== '.cmd' && ext !== '.bat')) {
    return {
      command: exe,
      args: ['app-server'],
      env: { ...baseEnv },
      windowsVerbatimArguments: false,
      mode: 'direct',
    };
  }

  const codexJs = path.join(path.dirname(exe), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  if (isRegularFile(codexJs)) {
    return {
      command: execPath,
      args: [codexJs, 'app-server'],
      env: { ...baseEnv },
      windowsVerbatimArguments: false,
      mode: 'node-script',
    };
  }

  if (/[\r\n\0"]/.test(exe)) {
    throw new Error('Codex 批处理文件路径包含无效字符');
  }

  // Expand the batch path inside quotes while keeping the command text fixed.
  return {
    command: baseEnv.ComSpec || baseEnv.COMSPEC || 'cmd.exe',
    args: ['/d', '/v:off', '/s', '/c', '""%AGENT_DESK_CODEX_BIN%" app-server"'],
    env: { ...baseEnv, AGENT_DESK_CODEX_BIN: exe },
    windowsVerbatimArguments: true,
    mode: 'cmd-wrapper',
  };
}

async function queryLiveQuotaViaAppServer(codexHome) {
  const exe = findCodexBinary();
  if (!exe) {
    throw new Error('未找到本机 Codex CLI');
  }

  const launch = resolveCodexAppServerSpawn(exe, { ...resolveWindowsProxyEnv(process.env), CODEX_HOME: codexHome });
  return new Promise((resolve, reject) => {
    const child = spawn(launch.command, launch.args, {
      detached: process.platform === 'darwin',
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: launch.windowsVerbatimArguments,
      env: launch.env,
    });

    let settled = false;
    let buffer = '';
    let retryTimer = null;
    let currentReadId = 2;
    let attempts = 0;
    const maxAttempts = 2;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (retryTimer) clearTimeout(retryTimer);
      killProcessTree(child);
      if (err) reject(err);
      else resolve(value);
    };

    const timer = setTimeout(() => {
      finish(new Error(`实时查询超时（${LIVE_RPC_TIMEOUT_MS / 1000}s）`));
    }, LIVE_RPC_TIMEOUT_MS);

    child.on('error', (err) => finish(err));
    child.stdin.on('error', (err) => finish(err));
    child.on('exit', (code) => {
      if (!settled) finish(new Error(`codex app-server 提前退出（code=${code}）`));
    });

    const send = (msg) => {
      if (child.stdin.writable) {
        child.stdin.write(`${JSON.stringify(msg)}\n`);
      }
    };

    const requestRateLimits = () => {
      attempts += 1;
      currentReadId = 1 + attempts;
      send({ jsonrpc: '2.0', id: currentReadId, method: 'account/rateLimits/read', params: {} });
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nlIdx;
      while ((nlIdx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nlIdx).trim();
        buffer = buffer.slice(nlIdx + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          if (msg.error) {
            finish(new Error(msg.error.message || 'initialize 失败'));
            return;
          }
          send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
          requestRateLimits();
        } else if (msg.id === currentReadId) {
          if (msg.error) {
            const errMsg = msg.error.message || 'account/rateLimits/read 失败';
            const isTransientNetErr = /error sending request|timed out|connection|reset|eof|dns/i.test(errMsg);
            if (isTransientNetErr && attempts < maxAttempts && !settled) {
              retryTimer = setTimeout(() => {
                if (!settled) requestRateLimits();
              }, 600);
              return;
            }
            finish(new Error(errMsg));
            return;
          }
          const rl = msg.result?.rateLimits || msg.result?.rate_limits || msg.result;
          finish(null, rl);
          return;
        }
      }
    });

    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'antigravity-codex-dsh-desk', version: '1.4.0' },
        capabilities: {},
      },
    });
  });
}

export async function readCodexQuota(codexHome, { refreshLive = false } = {}) {
  const home = resolveCodexHome(codexHome);
  const local = readLocalSessionQuota(home);

  if (!refreshLive) {
    return local;
  }

  const now = Date.now();
  const cooldownMs = lastLiveRefreshFailed ? LIVE_ERROR_COOLDOWN_MS : LIVE_REFRESH_COOLDOWN_MS;
  const elapsed = now - lastLiveRefreshAt;
  if (lastLiveRefreshAt > 0 && elapsed < cooldownMs) {
    const waitSec = Math.ceil((cooldownMs - elapsed) / 1000);
    return {
      ...local,
      warning: `为防频繁请求触发风控，实时刷新冷却中（${waitSec} 秒后可再次刷新），当前展示本地最新快照。`,
    };
  }

  lastLiveRefreshAt = now;
  try {
    const liveLimits = await queryLiveQuotaViaAppServer(home);
    const livePayload = buildQuotaPayload(liveLimits, {
      source: 'live-rpc',
      updatedAt: new Date().toISOString(),
      warning: null,
    });
    if (livePayload.available) {
      lastLiveRefreshFailed = false;
      return livePayload;
    }
    lastLiveRefreshFailed = true;
    return {
      ...local,
      warning: '实时接口未返回有效额度窗口，已自动回退至本地会话快照。',
    };
  } catch (err) {
    lastLiveRefreshFailed = true;
    return {
      ...local,
      warning: `实时拉取未成功（${err.message}），已自动回退至本地会话快照。`,
    };
  }
}

function clearBannerFiles(dir, keepExt) {
  for (const ext of BANNER_EXTS) {
    if (ext === keepExt) continue;
    const file = path.join(dir, `custom-banner.${ext}`);
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
    }
  }
}

function findBannerExtension(dir) {
  return BANNER_EXTS.find((ext) => fs.existsSync(path.join(dir, `custom-banner.${ext}`)));
}

export function readBannerDataUrl(dataDir) {
  const dir = ensureDataDir(dataDir);
  const ext = findBannerExtension(dir);
  if (!ext) return null;
  const buf = fs.readFileSync(path.join(dir, `custom-banner.${ext}`));
  const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
  return `data:${mime};base64,${buf.toString('base64')}`;
}

function normalizeBannerPosition(position) {
  const { x, y, scale = 1 } = position ?? {};
  if (!Number.isFinite(x) || x < 0 || x > 100 || !Number.isFinite(y) || y < 0 || y > 100) {
    throw new Error('横幅位置 x 和 y 必须为 0 到 100 之间的数字');
  }
  if (!Number.isFinite(scale) || scale < 1 || scale > 2.5) {
    throw new Error('横幅缩放 scale 必须为 1 到 2.5 之间的数字');
  }
  const round = (value) => Math.round(value * 100) / 100;
  return { x: round(x), y: round(y), scale: round(scale) };
}

export function readBannerPosition(dataDir) {
  const dir = ensureDataDir(dataDir);
  try {
    return normalizeBannerPosition(JSON.parse(fs.readFileSync(path.join(dir, BANNER_META_FILE), 'utf8')));
  } catch (err) {
    if (err.code && err.code !== 'ENOENT') throw err;
    return findBannerExtension(dir) ? CUSTOM_BANNER_POSITION : DEFAULT_BANNER_POSITION;
  }
}

function writeBannerFile(filePath, data) {
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tempPath, data);
    fs.renameSync(tempPath, filePath);
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}

export function saveBannerPosition(dataDir, position) {
  const normalized = normalizeBannerPosition(position);
  const dir = ensureDataDir(dataDir);
  writeBannerFile(path.join(dir, BANNER_META_FILE), `${JSON.stringify(normalized)}\n`);
  return normalized;
}

export function saveBannerDataUrl(dataDir, dataUrl, position = CUSTOM_BANNER_POSITION) {
  const dir = ensureDataDir(dataDir);
  if (dataUrl === null || dataUrl === '') {
    clearBannerFiles(dir);
    saveBannerPosition(dir, DEFAULT_BANNER_POSITION);
    return null;
  }
  if (typeof dataUrl !== 'string') {
    throw new Error('横幅图片数据无效');
  }
  const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) {
    throw new Error('仅支持 PNG / JPEG / WebP / GIF 格式图片');
  }
  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (buffer.length === 0 || buffer.length > MAX_BANNER_BYTES) {
    throw new Error('图片体积需在 2.5 MB 以内');
  }
  const normalized = normalizeBannerPosition(position);
  writeBannerFile(path.join(dir, `custom-banner.${ext}`), buffer);
  clearBannerFiles(dir, ext);
  saveBannerPosition(dir, normalized);
  const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
  return `data:${mime};base64,${buffer.toString('base64')}`;
}

function readOrInitializeSettings(dataDir, availability) {
  const file = path.join(dataDir, 'settings.json');
  const { codex, dsh } = availability;
  if (codex.installed !== dsh.installed && !fs.existsSync(file)) {
    const settings = sanitizeSettings({ enabled: codex.installed, dsh: { enabled: dsh.installed } });
    try {
      fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n', { flag: 'wx' });
      return settings;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  return readSettings(dataDir);
}

export async function getDashboardState(dataDir, {
  refreshQuota = false, refreshDshBalance = false, codexHome, dshHome, availability,
} = {}) {
  const resolvedDataDir = ensureDataDir(dataDir);
  const resolvedCodexHome = resolveCodexHome(codexHome);
  const resolvedAvailability = availability || detectAgentAvailability({ codexHome: resolvedCodexHome, dshHome });
  const settings = readOrInitializeSettings(resolvedDataDir, resolvedAvailability);
  const models = readModelsCatalog(resolvedCodexHome);
  const globalRaw = readGlobalConfig(resolvedCodexHome);
  const globalConfig = {
    ...globalRaw,
    inSync:
      globalRaw.exists &&
      globalRaw.model === settings.model &&
      globalRaw.reasoningEffort === settings.reasoningEffort &&
      (globalRaw.serviceTier === null || globalRaw.fastMode === settings.fastMode),
  };
  const [quota, liveDshUsage] = await Promise.all([
    readCodexQuota(resolvedCodexHome, { refreshLive: refreshQuota }),
    refreshDshBalance ? refreshDshUsage(dshHome, { dataDir: resolvedDataDir }) : null,
  ]);
  const bannerDataUrl = readBannerDataUrl(resolvedDataDir);

  return {
    settings,
    availability: resolvedAvailability,
    dshCatalog: readDshCatalog(dshHome),
    dshUsage: liveDshUsage ?? readDshUsage(dshHome, { dataDir: resolvedDataDir }),
    globalConfig,
    models,
    quota,
    bannerDataUrl,
    bannerPosition: readBannerPosition(resolvedDataDir),
    codexHome: resolvedCodexHome,
    dataDir: resolvedDataDir,
    serverTime: new Date().toISOString(),
  };
}
