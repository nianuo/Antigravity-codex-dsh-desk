import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const pkgVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const installer = path.join(root, 'bin', 'install.mjs');
const files = ['plugin.json', 'mcp_config.json', 'package.json', 'package-lock.json', 'README.md', 'LICENSE'];
const directories = ['assets', 'bin', 'rules', 'scripts', 'skills', 'src', 'tests'];

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-codex-dsh-desk-install-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runInstaller(args, script = installer, env = process.env) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}

function assertCopied(source, target) {
  if (fs.statSync(source).isDirectory()) {
    const children = fs.readdirSync(source).filter((name) =>
      process.platform !== 'darwin' || source !== path.join(root, 'scripts') ||
      !['run-codex-sol.ps1', 'run-dsh-agent.ps1'].includes(name)).sort();
    assert.deepEqual(fs.readdirSync(target).sort(), children);
    for (const name of children) assertCopied(path.join(source, name), path.join(target, name));
  } else {
    assert.deepEqual(fs.readFileSync(target), fs.readFileSync(source), target);
  }
}

test('--help 和 -h 显示 npx 用法', () => {
  for (const flag of ['--help', '-h']) {
    assert.match(runInstaller([flag]), /npx -y github:nianuo\/Antigravity-codex-dsh-desk/);
  }
});

test('--dry-run 显示复制和构建计划且不创建目标目录', (t) => {
  const parent = path.join(tempDir(t), '新 目录');
  const target = path.join(parent, '插件');
  const output = runInstaller(['--dry-run', '--dir', target]);
  assert.match(output, /plugin\.json/);
  assert.match(output, /npm(?:\.cmd)? install --include=dev --no-audit --no-fund/);
  assert.match(output, /node scripts\/build-ui\.mjs/);
  assert.equal(fs.existsSync(parent), false);
});

test('全新安装完整复制白名单，不复制数据、Git 元数据或构建产物', (t) => {
  const target = path.join(tempDir(t), '安装 位置');
  const output = runInstaller(['--dir', target, '--skip-npm']);
  assert.ok(output.includes(`v${pkgVersion}`), output);
  assert.match(output, /已完成全新安装/);
  assert.match(output, /antigravity-codex-dsh-desk_desk/);
  assert.deepEqual(fs.readdirSync(target).sort(), [...files, ...directories].sort());
  for (const name of [...files, ...directories]) assertCopied(path.join(root, name), path.join(target, name));
});

test('覆盖升级清理旧源码并按字节保留 data/', (t) => {
  const dir = tempDir(t);
  const target = path.join(dir, 'plugin');
  const installArgs = ['--dir', target, '--skip-npm'];
  runInstaller(installArgs);

  const expected = path.join(dir, 'expected-data');
  fs.mkdirSync(path.join(expected, 'wallpapers'), { recursive: true });
  fs.writeFileSync(path.join(expected, 'settings.json'), '{\r\n  "theme": "墨月"\r\n}\r\n');
  fs.writeFileSync(path.join(expected, 'banner-meta.json'), '{"x":40,"y":20,"scale":1.5}\n');
  fs.writeFileSync(path.join(expected, 'custom-banner.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  fs.writeFileSync(path.join(expected, 'wallpapers', 'kept.txt'), '个人文件');
  fs.cpSync(expected, path.join(target, 'data'), { recursive: true });
  fs.writeFileSync(path.join(target, 'src', 'stale.mjs'), 'stale');
  fs.writeFileSync(path.join(target, 'src', 'server.mjs'), 'old server');

  assert.match(runInstaller(installArgs), /已完成无损升级/);
  assertCopied(expected, path.join(target, 'data'));
  assertCopied(path.join(root, 'src'), path.join(target, 'src'));
  assert.equal(fs.existsSync(path.join(target, 'src', 'stale.mjs')), false);
});

test('默认安装迁移同级旧版个人配置，预览和再次安装保留数据', (t) => {
  const home = tempDir(t);
  const plugins = path.join(home, '.gemini', 'config', 'plugins');
  const legacyData = path.join(plugins, 'codex-sol-desk', 'data');
  const target = path.join(plugins, 'antigravity-codex-dsh-desk');
  const data = path.join(target, 'data');
  fs.mkdirSync(path.join(legacyData, 'wallpapers'), { recursive: true });
  const oldSettings = '{ "enabled": false, "dsh": { "enabled": true } }\r\n';
  fs.writeFileSync(path.join(legacyData, 'settings.json'), oldSettings);
  fs.writeFileSync(path.join(legacyData, 'wallpapers', 'custom.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const env = { ...process.env, HOME: home, USERPROFILE: home, ANTIGRAVITY_PLUGIN_DIR: '' };
  const run = (...args) => runInstaller(['--skip-npm', ...args], installer, env);
  assert.match(run('--dry-run'), /将迁移旧版个人配置/);
  assert.equal(fs.existsSync(target), false);

  const output = run();
  assert.match(output, /已迁移旧版个人配置/);
  assert.match(output, /手动移除旧目录 codex-sol-desk/);
  assertCopied(legacyData, data);
  assert.equal(fs.readFileSync(path.join(legacyData, 'settings.json'), 'utf8'), oldSettings);

  const editedSettings = '{"enabled":true}\n';
  fs.writeFileSync(path.join(data, 'settings.json'), editedSettings);
  assert.doesNotMatch(run(), /已迁移旧版个人配置/);
  assert.equal(fs.readFileSync(path.join(data, 'settings.json'), 'utf8'), editedSettings);
});

test('卸载保留个人配置，--purge-data 删除目标目录', (t) => {
  const target = path.join(tempDir(t), 'plugin');
  runInstaller(['--dir', target, '--skip-npm']);
  for (const name of ['data', 'dist', 'node_modules']) fs.mkdirSync(path.join(target, name));
  const settings = path.join(target, 'data', 'settings.json');
  fs.writeFileSync(settings, '{"enabled":false}\n');

  const uninstallArgs = ['--uninstall', '--dir', target];
  runInstaller([...uninstallArgs, '--dry-run']);
  assert.equal(fs.existsSync(path.join(target, 'plugin.json')), true);
  assert.match(runInstaller(uninstallArgs), /保留 data\//);
  assert.deepEqual(fs.readdirSync(target), ['data']);
  assert.equal(fs.readFileSync(settings, 'utf8'), '{"enabled":false}\n');

  runInstaller([...uninstallArgs, '--purge-data']);
  assert.equal(fs.existsSync(target), false);
});

test('从不含 package-lock.json 的 npm 打包目录复制文件', (t) => {
  const dir = tempDir(t);
  const packed = path.join(dir, 'packed');
  const target = path.join(dir, 'plugin');
  runInstaller(['--dir', packed, '--skip-npm']);
  fs.unlinkSync(path.join(packed, 'package-lock.json'));

  runInstaller(['--dir', target, '--skip-npm'], path.join(packed, 'bin', 'install.mjs'));
  assert.deepEqual(fs.readdirSync(target).sort(), fs.readdirSync(packed).sort());
  assertCopied(path.join(root, 'plugin.json'), path.join(target, 'plugin.json'));
});
