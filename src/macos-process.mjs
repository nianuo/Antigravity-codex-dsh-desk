import { writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';

// Match DSH's text reasoning markers or its JSON events. A quiet tool call
// after a short reasoning burst must not count as continuous thinking.
function thinkingMonitor(seconds, json) {
  let start = 0, previous = 0, pending = '', skipLine = false;
  const grace = Math.min(8000, Math.max(1500, seconds * 500));
  return (stream, chunk) => {
    const now = performance.now();
    if (now - previous > grace) start = 0;
    if (!json && stream === 'stdout') { start = 0; return false; }
    if (stream !== (json ? 'stdout' : 'stderr')) return false;
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    let active = !json && start && chunk.trim();
    for (const line of lines) {
      if (skipLine) { skipLine = false; continue; }
      if (json) {
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (typeof event.type !== 'string') continue;
        active = event.type === 'thinking';
        if (!active) start = 0;
        else if (!start) start = now;
      } else if (/^dsh:\s*reasoning:\s*$/.test(line)) {
        start = now;
        active = true;
      }
    }
    if (pending.length > 1024 * 1024) { pending = ''; skipLine = true; }
    if (!active) return false;
    previous = now;
    return now - start >= seconds * 1000;
  };
}

export function runMacProcess({ executable, args, cwd, env, input, timeout, total, thinking, json, outputFd }) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const began = performance.now();
    let lastOutput = began, stopped, failure;
    const monitor = thinking ? thinkingMonitor(thinking, json) : null;
    function killGroup() {
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); }
        catch (error) { if (error.code !== 'ESRCH') failure ??= error; }
      }
    }
    function stop(code, message) {
      if (stopped) return;
      stopped = code;
      if (message) process.stderr.write(message + '\n');
      killGroup();
    }
    const interrupt = () => stop(130);
    const terminate = () => stop(143);
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', terminate);
    process.once('exit', killGroup);
    const timer = setInterval(() => {
      const now = performance.now();
      if (now - began >= total * 1000) stop(124, '任务总时长超时');
      else if (now - lastOutput >= timeout * 1000) stop(124, '任务无输出超时');
    }, 100);
    for (const stream of ['stdout', 'stderr']) {
      child[stream].setEncoding('utf8');
      child[stream].pipe(process[stream], { end: false });
      child[stream].on('data', chunk => {
        lastOutput = performance.now();
        // A synchronous write keeps result output bounded even for long tasks.
        try { if (stream === 'stdout' && outputFd !== undefined) writeFileSync(outputFd, chunk); }
        catch (error) { failure = error; stop(1); }
        if (monitor?.(stream, chunk)) {
          const elapsed = Math.floor((performance.now() - began) / 1000);
          stop(125, `思考超时熔断，阈值 ${thinking} 秒，已运行 ${elapsed} 秒，请切回 off 或拆小任务后重试。`);
        }
      });
    }
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') { failure = error; stop(1); } });
    child.once('error', error => { failure = error; });
    child.once('exit', killGroup);
    child.once('close', (code, signal) => {
      clearInterval(timer);
      process.removeListener('exit', killGroup);
      process.removeListener('SIGINT', interrupt);
      process.removeListener('SIGTERM', terminate);
      if (failure) reject(failure);
      else resolve(stopped ?? code ?? (signal === 'SIGINT' ? 130 : 1));
    });
    child.stdin.end(input);
  });
}
