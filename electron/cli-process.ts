import { spawn } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type CliInstallation,
  type CliProvider,
  cliProviders,
  providerNames,
} from '../src/agent-backends';

const win = process.platform === 'win32';
type Executable = { file: string; nodeScript?: string };
// Electron 从 Finder 启动时通常不继承交互终端的 PATH。不执行 shell 初始化文件或网页传入的命令。
function searchPaths() {
  const home = os.homedir();
  const common = [
    ...(process.env.PATH || '').split(path.delimiter),
    path.join(home, '.local', 'bin'),
    path.join(home, 'bin'),
    ...(win
      ? [path.join(process.env.APPDATA || home, 'npm'), path.join(home, '.codex', 'bin')]
      : [
          '/opt/homebrew/bin',
          '/usr/local/bin',
          '/usr/bin',
          '/bin',
          path.join(home, '.volta', 'bin'),
        ]),
    ...(process.platform === 'darwin'
      ? [
          '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS',
          '/Applications/Codex.app/Contents/Resources',
          path.join(
            home,
            'Applications',
            'ChatGPT.app',
            'Contents',
            'Resources',
            'codex-cli',
            'CodexCLI.app',
            'Contents',
            'MacOS',
          ),
        ]
      : []),
  ];
  const cwd = path.resolve(process.cwd());
  const project = cwd !== path.resolve(home) && cwd !== path.parse(cwd).root;
  return [
    ...new Set(
      common
        .filter((p) => path.isAbsolute(p))
        .map((p) => path.resolve(p))
        .filter(
          (p) =>
            p !== cwd &&
            !(project && p.startsWith(cwd + path.sep)) &&
            !/(^|[\\/])node_modules[\\/]\.bin$/i.test(p),
        ),
    ),
  ];
}
async function executable(file: string) {
  try {
    if (!(await fs.stat(file)).isFile()) return false;
    await fs.access(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}
async function resolveCli(provider: CliProvider): Promise<Executable | undefined> {
  const paths = searchPaths();
  for (const folder of paths) {
    const file = path.join(folder, provider + (win ? '.exe' : ''));
    if (await executable(file)) return { file };
  }
  // Windows 的 npm .cmd 需要 shell。只允许官方包的固定 JS 入口，直接用 Node 加载。
  if (win && provider !== 'agy') {
    const entry =
      provider === 'codex' ? '@openai/codex/bin/codex.js' : '@anthropic-ai/claude-code/cli.js';
    for (const folder of paths) {
      const nodeScript = path.join(folder, 'node_modules', entry);
      if (await executable(nodeScript)) return { file: process.execPath, nodeScript };
    }
  }
  return undefined;
}

// macOS 通过系统设置指定的本机代理通常不出现在 GUI 应用的环境变量里。
// 仅当三个目标的首选线路一致时传递给当前 Codex 子进程，不更改系统或其它 CLI。
export async function codexSystemProxy(
  env: NodeJS.ProcessEnv,
  resolve: (url: string) => Promise<string>,
): Promise<string | undefined> {
  if (Object.keys(env).some((k) => /^(?:https?|no|all)_proxy$/i.test(k))) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const sites = ['https://chatgpt.com/', 'https://auth.openai.com/', 'https://api.openai.com/'];
    const routes = await Promise.race([
      Promise.all(sites.map((url) => resolve(url))),
      new Promise<undefined>((done) => {
        timer = setTimeout(() => done(undefined), 1500);
        timer.unref();
      }),
    ]);
    if (!routes) return;
    const first = routes.map((route) => route.split(';')[0].trim());
    if (!first.every((entry) => entry === first[0])) return;
    const match = /^PROXY (127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{0,4})$/.exec(first[0]);
    if (!match || Number(match[2]) > 65535) return;
    return 'http://' + match[1] + ':' + match[2];
  } catch {
    return;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function cliEnvironment(provider: CliProvider, target: Executable) {
  const env: NodeJS.ProcessEnv = { PATH: searchPaths().join(path.delimiter), NO_COLOR: '1' };
  const keys = [
    'HOME',
    'USER',
    'LOGNAME',
    'TMPDIR',
    'TEMP',
    'TMP',
    'SHELL',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'PROGRAMDATA',
    'SystemRoot',
    'WINDIR',
    'ProgramFiles',
    'PATHEXT',
    'COMSPEC',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_CACHE_HOME',
    'XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS',
    'SSL_CERT_FILE',
    'NODE_EXTRA_CA_CERTS',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
    'ALL_PROXY',
    'http_proxy',
    'https_proxy',
    'all_proxy',
    'no_proxy',
  ];
  if (provider === 'codex') keys.push('CODEX_HOME');
  if (provider === 'claude') keys.push('CLAUDE_CONFIG_DIR');
  for (const name of keys) if (process.env[name] !== undefined) env[name] = process.env[name];
  if (target.nodeScript && process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  return env;
}
const active = new Set<AbortController>();
export function stopAgentClis() {
  for (const ctrl of active) ctrl.abort();
}

// 仅此错误类型允许在脚本库展示。构造时只传入固定提示，不包含进程原始输出。
export class CliUnavailable extends Error {}
export function cliFailure(provider: CliProvider, detail: string) {
  const label = providerNames[provider];
  if (
    /authenticat|not logged|not signed|login|log in|sign in|登录|unauthorized|401\b|api key/i.test(
      detail,
    )
  )
    return new CliUnavailable(label + ' 未通过认证，请先在终端完成登录，再验证连接');
  if (/quota|rate limit|usage limit|429\b|额度|限流/i.test(detail))
    return new CliUnavailable(label + ' 额度不足或请求受限');
  if (
    /unknown.*(?:option|argument|flag)|unexpected argument|unrecognized option|flag provided but not defined/i.test(
      detail,
    )
  )
    return new CliUnavailable(label + ' 版本不支持所需的非交互参数，请更新 CLI');
  if (
    /invalid.*model|model.*not (?:found|recognized)|not support.*effort|unsupported.*model/i.test(
      detail,
    )
  )
    return new CliUnavailable(label + ' 不支持当前模型或推理强度，请试用 CLI 默认设置');
  return new CliUnavailable(label + ' 未能完成请求，请核对登录、模型和 CLI 版本');
}

// 出错时仅返回归类信息，绝不把原始 stdout、stderr、环境变量或本地路径写入任务日志。
async function run(
  provider: CliProvider,
  target: Executable,
  args: string[],
  input: string,
  signal: AbortSignal,
  limit: number,
) {
  signal.throwIfAborted();
  const env = cliEnvironment(provider, target);
  if (
    provider === 'codex' &&
    args[0] === 'exec' &&
    process.platform === 'darwin' &&
    process.versions.electron
  ) {
    const { session } = await import('electron');
    const proxy = await codexSystemProxy(env, (url) => session.defaultSession.resolveProxy(url));
    if (proxy) {
      env.HTTPS_PROXY = proxy;
      env.https_proxy = proxy;
      env.NO_PROXY = 'localhost,127.0.0.1,::1';
    }
  }
  signal.throwIfAborted();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'goods-agent-'));
  try {
    signal.throwIfAborted();
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(target.file, target.nodeScript ? [target.nodeScript, ...args] : args, {
        cwd: dir,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
        detached: !win,
        env,
      });
      const stdout: Buffer[] = [],
        stderr: Buffer[] = [];
      let size = 0,
        errSize = 0,
        problem: Error | undefined,
        force: ReturnType<typeof setTimeout> | undefined;
      const kill = (sig: NodeJS.Signals) => {
        if (!child.pid) return;
        try {
          if (win) child.kill(sig);
          else process.kill(-child.pid, sig);
        } catch {
          try {
            child.kill(sig);
          } catch {}
        }
      };
      const stop = (error: Error) => {
        if (problem) return;
        problem = error;
        kill('SIGTERM');
        force = setTimeout(() => kill('SIGKILL'), 900);
        force.unref();
      };
      const cancel = () =>
        stop(
          Error(
            signal.reason?.name === 'TimeoutError'
              ? '本地 CLI 响应超时，已停止本次调用'
              : '本地 CLI 调用已取消',
          ),
        );
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
      child.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > limit) stop(Error('本地 CLI 返回内容过大'));
        else stdout.push(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (errSize < 16384) stderr.push(chunk.subarray(0, 16384 - errSize));
        errSize += chunk.length;
        if (errSize > 1024 * 1024) stop(Error('本地 CLI 日志过大'));
      });
      child.stdin.on('error', () => {
        /* 进程可能在读取前因登录失败而退出，统一在 close 处理。 */
      });
      child.on('error', () =>
        stop(new CliUnavailable(providerNames[provider] + ' 启动失败，请检查安装和运行权限')),
      );
      child.on('close', (code) => {
        signal.removeEventListener('abort', cancel);
        if (force) clearTimeout(force);
        if (problem) return reject(problem);
        const output = Buffer.concat(stdout).toString('utf8').trim();
        if (code !== 0)
          return reject(
            cliFailure(
              provider,
              Buffer.concat(stderr).toString('utf8') + ' ' + output.slice(0, 4096),
            ),
          );
        resolve(output);
      });
      child.stdin.end(input);
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
  }
}

let detection: Promise<CliInstallation[]> | undefined;
export function detectAgentClis() {
  return (detection ??= inspectInstallations().finally(() => {
    detection = undefined;
  }));
}
async function inspectInstallations(): Promise<CliInstallation[]> {
  return Promise.all(
    cliProviders.map(async (provider) => {
      const target = await resolveCli(provider);
      if (!target) return { provider, installed: false };
      const file = target.nodeScript || target.file;
      try {
        const result = await run(
          provider,
          target,
          ['--version'],
          '',
          AbortSignal.timeout(4500),
          8192,
        );
        const version = result.match(/\b\d+\.\d+(?:\.\d+)*(?:-[A-Za-z0-9.-]+)?/)?.[0];
        return { provider, installed: true, path: file, version };
      } catch {
        return { provider, installed: false, path: file, error: '版本检测失败' };
      }
    }),
  );
}

// 互不共享上下文的 CLI 进程限制并发，等待期间仍可取消。
const queue = new Set<() => void>();
let slots = 3;
async function acquire(signal: AbortSignal) {
  signal.throwIfAborted();
  if (slots > 0) {
    slots--;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const start = () => {
      signal.removeEventListener('abort', abort);
      queue.delete(start);
      resolve();
    };
    const abort = () => {
      queue.delete(start);
      reject(Error('本地 CLI 等待已取消或超时'));
    };
    signal.addEventListener('abort', abort, { once: true });
    queue.add(start);
  });
}
export async function runAgentCli(
  provider: CliProvider,
  args: string[],
  input: string,
  signal?: AbortSignal,
) {
  if (!cliProviders.includes(provider)) throw Error('不支持的 CLI 后端');
  if (Buffer.byteLength(input) > 512 * 1024) throw Error('本次 CLI 输入过大，请缩小商品范围');
  const controller = new AbortController();
  const stop = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(90000),
    ...(signal ? [signal] : []),
  ]);
  active.add(controller);
  try {
    await acquire(stop);
    try {
      const target = await resolveCli(provider);
      if (!target)
        throw new CliUnavailable('没有找到 ' + providerNames[provider] + '，请先安装对应 CLI');
      return await run(provider, target, args, input, stop, 1024 * 1024);
    } finally {
      const next = queue.values().next().value;
      if (next) next();
      else slots++;
    }
  } finally {
    active.delete(controller);
  }
}
