import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  DSH_OFFICIAL_PROVIDERS,
  PLUGIN_ROOT,
  ensureDataDir,
  getDashboardState,
  readBannerDataUrl,
  readBannerPosition,
  readSettings,
  saveBannerDataUrl,
  saveBannerPosition,
  syncGlobalConfig,
  updateSettings,
} from './backend.mjs';

const APP_URI = 'ui://antigravity-codex-dsh-desk/app.html';
const APP_MIME = 'text/html;profile=mcp-app';

function parseDataDirArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      return arg.slice('--data-dir='.length);
    }
    if (arg === '--data-dir' && argv[i + 1]) {
      return argv[i + 1];
    }
  }
  return process.env.AGENT_DESK_DATA_DIR || path.join(PLUGIN_ROOT, 'data');
}

function loadAppHtml() {
  const htmlPath = process.env.AGENT_DESK_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');
  if (fs.existsSync(htmlPath)) {
    return fs.readFileSync(htmlPath, 'utf8');
  }
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body style="font-family:sans-serif;padding:24px;"><h2>子代理控制台 UI 尚未构建</h2><p>请运行 <code>npm run build:ui</code> 生成 dist/app.html。</p></body></html>';
}

function summarizeState(state) {
  const { settings, quota, dshCatalog, dshUsage } = state;
  const { dsh } = settings;
  const switchLabel = settings.enabled ? '开启' : '已停用';
  const fiveH =
    quota?.fiveHour?.remainingPercent != null
      ? `${quota.fiveHour.remainingPercent}% 剩余`
      : '暂无数据';
  const weekly =
    quota?.weekly?.remainingPercent != null
      ? `${quota.weekly.remainingPercent}% 剩余`
      : '暂无数据';
  const dshStatus = dsh.enabled ? '开启' : '已停用';
  const dshBalance = dshUsage.balance === null
    ? '暂无数据'
    : `${dshUsage.currency === 'CNY' ? '¥' : `${dshUsage.currency} `}${dshUsage.balance.toFixed(2)}`;
  const codexTimeouts = `静默 ${settings.timeoutSec}s / 兜底 ${settings.maxTotalTimeoutSec}s`;
  const codexSpeed = settings.fastMode ? ' · ⚡极速' : '';
  const thinkingLimit = dsh.maxThinkingSec === 0 ? '关闭' : `${dsh.maxThinkingSec}s`;
  const dshTimeouts = `静默 ${dsh.timeoutSec}s / 兜底 ${dsh.maxTotalTimeoutSec}s / 思考熔断 ${thinkingLimit}`;
  const dshModel = dshCatalog?.providers.find(({ id }) => id === dsh.provider)?.models.find(({ id }) => id === dsh.model);
  const dshEffort = DSH_OFFICIAL_PROVIDERS.has(dsh.provider) || dshModel?.reasoningSupported !== false
    ? dsh.reasoningEffort : '不支持思考';
  return `子代理控制台已打开｜Codex：${switchLabel} (${settings.model} · ${settings.reasoningEffort}${codexSpeed} · ${codexTimeouts})｜5h 余额：${fiveH}｜一周余额：${weekly}｜DSH：${dshStatus} (${dsh.provider}/${dsh.model} · ${dshEffort} · ${dshTimeouts})｜余额：${dshBalance}`;
}

const dataDir = ensureDataDir(parseDataDirArg(process.argv.slice(2)));

const server = new McpServer({
  name: 'antigravity-codex-dsh-desk',
  version: '1.4.2',
});

server.registerResource(
  'antigravity-codex-dsh-desk-ui',
  APP_URI,
  {
    title: '子代理控制台 · 风绫面板',
    description: 'Antigravity 内置子代理（Codex / DSH）设置与额度看板 UI',
    mimeType: APP_MIME,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME,
        text: loadAppHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  }),
);

server.registerTool(
  'open_agent_desk',
  {
    title: '子代理控制台',
    description: '打开子代理控制台（风绫面板）：查看 Codex 5 小时与一周剩余额度、DeepSeek 本地余额，独立控制 Codex 与 DSH（DeepSeek / Qwen）子代理开关、渠道、模型、推理强度与自定义顶部横幅。',
    inputSchema: {
      refreshQuota: z.boolean().optional().describe('是否尝试通过官方本地 RPC 实时刷新额度（默认仅读取本地会话快照）'),
      refreshDshBalance: z.boolean().optional().describe('是否实时刷新 DeepSeek 余额（默认读取本地账本）'),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: '子代理控制台' },
          { type: 'global', title: '子代理控制台' },
        ],
      },
    },
  },
  async (args = {}) => {
    const state = await getDashboardState(dataDir, args);
    return {
      content: [{ type: 'text', text: summarizeState(state) }],
      structuredContent: state,
    };
  },
);

server.registerTool(
  'desk_get_state',
  {
    title: '读取子代理控制台状态',
    description: '获取最新设置、模型列表、5h/7d 余额与横幅数据（仅面板内部调用）',
    inputSchema: {
      refreshQuota: z.boolean().optional(),
      refreshDshBalance: z.boolean().optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args = {}) => {
    const state = await getDashboardState(dataDir, args);
    return {
      content: [{ type: 'text', text: summarizeState(state) }],
      structuredContent: state,
    };
  },
);

server.registerTool(
  'desk_update_settings',
  {
    title: '更新子代理控制台设置',
    description: '持久化保存 Codex 与 DSH 的开关、模型及执行设置（仅面板内部调用）',
    inputSchema: {
      enabled: z.boolean().optional(),
      model: z.string().min(1).optional(),
      reasoningEffort: z.string().min(1).optional(),
      fastMode: z.boolean().optional(),
      timeoutSec: z.number().int().min(30).max(1800).optional(),
      maxTotalTimeoutSec: z.number().int().min(60).max(7200).optional(),
      disableNodeRepl: z.boolean().optional(),
      dsh: z.object({
        enabled: z.boolean().optional(),
        provider: z.string().min(1).optional(),
        model: z.string().min(1).optional(),
        reasoningEffort: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
        mode: z.enum(['read-only', 'workspace-write']).optional(),
        timeoutSec: z.number().int().min(30).max(1800).optional(),
        maxTotalTimeoutSec: z.number().int().min(60).max(7200).optional(),
        maxThinkingSec: z.number().int().refine((value) => value === 0 || (value >= 15 && value <= 600),
          '必须为 0 或 15 到 600 之间的整数').optional(),
      }).optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args = {}) => {
    updateSettings(dataDir, args);
    const state = await getDashboardState(dataDir, { refreshQuota: false });
    return {
      content: [{ type: 'text', text: '设置已保存' }],
      structuredContent: state,
    };
  },
);

server.registerTool(
  'desk_sync_global_config',
  {
    title: '同步设置到全局 config.toml',
    description: '将面板中的模型、推理强度与极速模式同步至 Codex 全局 config.toml（仅面板内部调用）',
    inputSchema: {},
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async () => {
    const current = readSettings(dataDir);
    syncGlobalConfig(undefined, {
      model: current.model,
      reasoningEffort: current.reasoningEffort,
      fastMode: current.fastMode,
    });
    const state = await getDashboardState(dataDir, { refreshQuota: false });
    return {
      content: [{ type: 'text', text: `已将 ${current.model} (${current.reasoningEffort}) 同步到全局 config.toml` }],
      structuredContent: { ...state, synced: true },
    };
  },
);

server.registerTool(
  'desk_set_banner',
  {
    title: '设置顶部横幅与构图',
    description: '保存自定义横幅或构图位置，也可恢复默认横幅（仅面板内部调用）',
    inputSchema: {
      dataUrl: z.string().nullable().optional(),
      position: z.object({
        x: z.number().min(0).max(100),
        y: z.number().min(0).max(100),
        scale: z.number().min(1).max(2.5).optional(),
      }).optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async ({ dataUrl, position } = {}) => {
    let message = '已读取顶部横幅';
    let bannerDataUrl;
    if (dataUrl === undefined) {
      if (position !== undefined) {
        saveBannerPosition(dataDir, position);
        message = '横幅构图已保存';
      }
      bannerDataUrl = readBannerDataUrl(dataDir);
    } else {
      bannerDataUrl = saveBannerDataUrl(dataDir, dataUrl, position);
      message = bannerDataUrl ? '顶部横幅已更新' : '已恢复默认横幅';
    }
    return {
      content: [{ type: 'text', text: message }],
      structuredContent: { bannerDataUrl, bannerPosition: readBannerPosition(dataDir) },
    };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
