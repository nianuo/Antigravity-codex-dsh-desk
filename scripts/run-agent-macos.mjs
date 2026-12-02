import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import {
  PLUGIN_ROOT, ALLOWED_EFFORTS, DSH_ALLOWED_EFFORTS, DSH_OFFICIAL_EFFORTS, DSH_OFFICIAL_PROVIDERS,
  readSettings, findCodexBinary, findDshBinary, readDshProviderBlock, buildDshOverlayYaml, dshTaskKeyEnv,
} from '../src/backend.mjs';
import { runMacProcess } from '../src/macos-process.mjs';

const usage = 'run-agent-macos codex|dsh --cwd 路径 (--prompt 文本 | --prompt-file 文件) [--mode read-only|workspace-write] [--model 模型] [--output-file 文件]';
const string = { type: 'string' }, boolean = { type: 'boolean' };
function seconds(value, fallback, minimum = 1) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < minimum) throw Error('超时秒数无效');
  return n;
}

async function confirmDesktopAccount(model, cwd) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) return false;
  const tty = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await tty.question(`本次 DSH 任务将使用桌面账号和额度。模型 ${model}，工作目录 ${cwd}。输入「同意」继续：`);
    return answer.trim() === '同意';
  } finally { tty.close(); }
}

async function main() {
  const [agent, ...args] = process.argv.slice(2);
  if (agent === '--help' || args.includes('--help')) { console.log(usage); return 0; }
  if (process.platform !== 'darwin' || !['codex', 'dsh'].includes(agent)) throw Error(usage);
  const codex = agent === 'codex';
  const { values: v } = parseArgs({ args, options: {
    prompt: string, 'prompt-file': string, cwd: string, mode: string, model: string, effort: string,
    'session-id': string, json: boolean, 'output-file': string, timeout: string, 'total-timeout': string,
    ...(codex ? { 'resume-last': boolean, fast: boolean, standard: boolean, 'enable-node-repl': boolean }
      : { provider: string, 'max-thinking-sec': string }),
  } });
  const dataDir = process.env.AGENT_DESK_DATA_DIR || path.join(PLUGIN_ROOT, 'data');
  const settings = readSettings(dataDir);
  const selected = codex ? settings : settings.dsh;
  if (!selected.enabled) { console.error(`${agent} 已在面板中关闭`); return 42; }
  if ((v.prompt === undefined) === (v['prompt-file'] === undefined)) throw Error(usage);
  const input = v.prompt ?? fs.readFileSync(v['prompt-file'], 'utf8');
  if (!input.trim()) throw Error('任务内容为空');
  const cwd = fs.realpathSync(v.cwd || '.');
  if (!fs.statSync(cwd).isDirectory()) throw Error('工作目录必须是目录');
  const mode = v.mode ?? (codex ? 'read-only' : selected.mode);
  if (!['read-only', 'workspace-write'].includes(mode)) throw Error('无效的任务权限');
  const model = v.model ?? selected.model;
  const provider = v.provider ?? selected.provider;
  const session = v['session-id'];
  if (!model.trim() || (!codex && !provider.trim())) throw Error('渠道和模型名称不能为空');
  if (session !== undefined && (!session.trim() || session.startsWith('-') || /[\x00-\x1f]/.test(session))) throw Error('会话 ID 无效');
  const official = DSH_OFFICIAL_PROVIDERS.has(provider);
  const allowed = codex ? ALLOWED_EFFORTS : (official ? new Set(DSH_OFFICIAL_EFFORTS) : DSH_ALLOWED_EFFORTS);
  const effort = v.effort ?? (allowed.has(selected.reasoningEffort) ? selected.reasoningEffort : (codex ? 'high' : 'off'));
  if (!allowed.has(effort)) throw Error(`支持的推理档位为 ${[...allowed].join('、')}，收到 ${effort}`);
  const timeout = seconds(v.timeout, selected.timeoutSec);
  const total = seconds(v['total-timeout'], selected.maxTotalTimeoutSec);
  const thinking = codex ? 0 : seconds(v['max-thinking-sec'], selected.maxThinkingSec, 0);
  const executable = codex ? findCodexBinary() : findDshBinary();
  if (!executable) { console.error(`未找到 ${agent} CLI`); return 127; }
  const desktopAccount = !codex && provider === 'deepseek-account';
  if (desktopAccount && !await confirmDesktopAccount(model, cwd)) {
    console.error('本次任务尚未获得桌面账号授权，请在本机终端确认。');
    return 77;
  }

  const env = { ...process.env };
  const argv = [];
  const output = v['output-file'] && path.resolve(v['output-file']);
  let tempDir, outputFd, tempOutput;
  try {
    if (output) fs.mkdirSync(path.dirname(output), { recursive: true });
    if (codex) {
      if (v.fast && v.standard) throw Error('--fast 与 --standard 只能选一项');
      if (session && v['resume-last']) throw Error('请指定一种续聊方式');
      argv.push('exec');
      if (session || v['resume-last']) argv.push('resume', session || '--last', '-c', `sandbox_mode=${JSON.stringify(mode)}`);
      else argv.push('-s', mode, '-C', cwd);
      argv.push('-m', model, '-c', `model_reasoning_effort=${JSON.stringify(effort)}`);
      if (settings.disableNodeRepl && !v['enable-node-repl']) argv.push('-c', 'mcp_servers.node_repl.enabled=false');
      const fast = v.fast || (!v.standard && settings.fastMode);
      argv.push('-c', fast ? 'service_tier="priority"' : 'service_tier="default"', '--skip-git-repo-check');
      if (output) argv.push('-o', output);
    } else {
      const home = env.DSH_HOME || path.join(os.homedir(), '.dsh');
      env.DSH_HOME = home;
      env.DSH_PERMISSION_MODE = mode;
      const desktopFile = path.join(home, 'profiles/desktop/cordis.patch.yml');
      if (output && fs.existsSync(output) && fs.existsSync(desktopFile) &&
          fs.realpathSync(output) === fs.realpathSync(desktopFile)) throw Error('输出文件不能覆盖 DSH 桌面配置');
      const llmYaml = readDshProviderBlock(home);
      Object.assign(env, dshTaskKeyEnv(home, provider, llmYaml));
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-dsh-'));
      const overlay = path.join(tempDir, 'task.yml');
      const yaml = buildDshOverlayYaml({ llmYaml, provider, model, reasoningEffort: effort, macDesktopAccount: desktopAccount });
      fs.writeFileSync(overlay, yaml, { mode: 0o600, flag: 'wx' });
      argv.push('--profile', 'headless', '--patch', overlay);
      if (session) argv.push('--session-id', session);
      if (output) {
        tempOutput = fs.mkdtempSync(path.join(path.dirname(output), '.desk-output-'));
        outputFd = fs.openSync(path.join(tempOutput, 'result'), 'wx', 0o600);
      }
    }
    if (v.json) argv.push('--json');
    argv.push('-');
    const code = await runMacProcess({ executable, args: argv, cwd, env, input, timeout, total, thinking, json: v.json, outputFd });
    if (code === 0 && tempOutput) fs.renameSync(path.join(tempOutput, 'result'), output);
    return code;
  } finally {
    if (outputFd !== undefined) fs.closeSync(outputFd);
    if (tempOutput) fs.rmSync(tempOutput, { recursive: true, force: true });
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

try { process.exitCode = await main(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
