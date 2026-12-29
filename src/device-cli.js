/* ============================================================
   device-cli.js — 设备 SSH 交互会话封装（clean-room）
   ------------------------------------------------------------
   · 复用一条 SSH Shell 通道执行「只读采集 / 差异预览 / 增量下发 / 配置快照」
   · 只依赖 ssh2（openshell 既有依赖），不引入新的第三方库
   · 每条命令发出后等待「提示符回归」或「输出静默」再返回本次增量，
     返回值已去除命令回显、ANSI 控制序列与末尾提示符
   ============================================================ */
'use strict';
const fs = require('fs');
const { Client } = require('ssh2');

function decodeTextBuffer(buf) {
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return buf.slice(3).toString('utf8');
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) return buf.slice(2).toString('utf16le');
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    const swapped = Buffer.from(buf.slice(2));
    for (let i = 0; i < swapped.length - 1; i += 2) {
      const tmp = swapped[i]; swapped[i] = swapped[i + 1]; swapped[i + 1] = tmp;
    }
    return swapped.toString('utf16le');
  }
  return buf.toString('utf8');
}

function stripAnsi(s) {
  return String(s == null ? '' : s)
    .replace(/\r/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b[()][A-Z0-9]/g, '');
}

/** 设备快照文件名：去掉路径与非法字符，防止路径穿越 */
function sanitizeSnapshotName(name) {
  const s = String(name == null ? '' : name)
    .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 60);
  return s || 'device';
}

/** 清理一条命令的增量输出：去回显行、去末尾提示符行、去 ANSI */
function cleanCliOutput(chunk, command, promptSource) {
  let text = stripAnsi(chunk);
  let lines = text.split('\n');
  const cmd = String(command || '').trim();
  // 去掉命令回显（可能带在提示符后面，如 <HUAWEI>display current-configuration）
  if (cmd && lines.length) {
    const first = lines[0].trim();
    if (first === cmd || (first.endsWith(cmd) && first.length <= cmd.length + 80)) lines.shift();
  }
  // 去掉末尾空行与提示符行
  let promptRe = null;
  try { promptRe = promptSource ? new RegExp(promptSource) : null; } catch { promptRe = null; }
  for (let guard = 0; guard < 8 && lines.length; guard++) {
    const last = lines[lines.length - 1].trim();
    if (last === '') { lines.pop(); continue; }
    if (promptRe && promptRe.test(last)) { lines.pop(); continue; }
    if (/^[<\[]?[A-Za-z0-9._\-~]+[>\])#]?[>#\]$]\s*$/.test(last) && last.length <= 80 && promptRe && promptRe.test(last)) { lines.pop(); continue; }
    break;
  }
  // 去掉开头空行
  while (lines.length && lines[0].trim() === '') lines.shift();
  return lines.join('\n');
}

/**
 * 打开一条设备 SSH Shell 并在其中执行 handler(session)
 * @param {object} cfg  ssh2 连接参数（host/port/username/password/privateKey/passphrase…）
 * @param {(session: object) => Promise<any>} handler
 * @param {object} [options] { timeout, promptPattern, eachWaitMs }
 */
function runShellSession(cfg, handler, options) {
  const o = options || {};
  return new Promise((resolve) => {
    const conn = new Client();
    const logs = [];
    let settled = false;
    let overallTimer = null;
    let streamRef = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (overallTimer) { clearTimeout(overallTimer); overallTimer = null; }
      try { if (streamRef) streamRef.end && streamRef.end(); } catch {}
      try { conn.end(); } catch {}
      resolve(result);
    };
    overallTimer = setTimeout(() => {
      finish({ ok: false, error: '设备会话超时（' + Math.round((o.timeout || 90000) / 1000) + ' 秒）', logs });
    }, o.timeout || 90000);

    conn.on('ready', () => {
      conn.shell((err, stream) => {
        if (err) { finish({ ok: false, error: '打开设备 Shell 失败：' + err.message, logs }); return; }
        streamRef = stream;
        let buf = '';
        let closed = false;
        stream.on('data', (d) => { buf += decodeTextBuffer(d); });
        stream.stderr.on('data', (d) => { buf += decodeTextBuffer(d); });
        stream.on('close', () => { closed = true; });
        stream.on('error', () => { closed = true; });

        const promptRe = (() => {
          try { return o.promptPattern ? new RegExp(o.promptPattern) : null; } catch { return null; }
        })();

        const session = {
          logs,
          isClosed: () => closed,
          raw: () => buf,
          sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
          /**
           * 发送一条命令并等待输出稳定
           * @param {string} command
           * @param {object} [opts] { maxMs, idleMs }
           * @returns {Promise<string>} 去除回显/提示符后的增量输出
           */
          async sendAndWait(command, opts) {
            const p = opts || {};
            const cmd = String(command == null ? '' : command).replace(/[\r\n]+/g, ' ').trim();
            if (closed) throw new Error('设备连接已关闭');
            const start = buf.length;
            if (cmd) {
              stream.write(cmd + '\n');
              logs.push('> ' + cmd);
            }
            const maxMs = p.maxMs || o.eachWaitMs || 9000;
            const idleMs = p.idleMs || o.idleMs || 900;
            const started = Date.now();
            let lastLen = -1;
            let lastChange = Date.now();
            let promptSeenAt = 0;
            while (Date.now() - started < maxMs) {
              await session.sleep(100);
              if (closed) break;
              if (buf.length !== lastLen) { lastLen = buf.length; lastChange = Date.now(); }
              const chunk = stripAnsi(buf.slice(start));
              if (chunk.length && promptRe && promptRe.test(chunk)) {
                if (!promptSeenAt) promptSeenAt = Date.now();
                if (Date.now() - promptSeenAt >= 250 && Date.now() - lastChange >= 150) break;
              } else if (chunk.length && Date.now() - lastChange >= idleMs) {
                break;
              }
            }
            if (!cmd) await session.sleep(250);
            return cleanCliOutput(buf.slice(start), cmd, o.promptPattern || '');
          },
          /** 直接写入原始文本（用于一次粘贴多行配置） */
          writeRaw(text) {
            if (closed) throw new Error('设备连接已关闭');
            stream.write(String(text == null ? '' : text));
          },
          /**
           * 一次粘贴多行命令并等待设备处理后回显（不折叠换行）
           * @returns {Promise<string>} 原始增量输出（含命令回显，用于报错判定）
           */
          async sendBlock(text, opts) {
            const p = opts || {};
            if (closed) throw new Error('设备连接已关闭');
            const block = String(text == null ? '' : text).replace(/\r\n?/g, '\n').replace(/\n+$/, '');
            if (!block) return '';
            const start = buf.length;
            stream.write(block + '\n');
            logs.push('> [批量 ' + block.split('\n').length + ' 行]');
            const maxMs = p.maxMs || 30000;
            const idleMs = p.idleMs || 1500;
            const started = Date.now();
            let lastLen = -1;
            let lastChange = Date.now();
            let promptSeenAt = 0;
            while (Date.now() - started < maxMs) {
              await session.sleep(120);
              if (closed) break;
              if (buf.length !== lastLen) { lastLen = buf.length; lastChange = Date.now(); }
              const chunk = stripAnsi(buf.slice(start));
              if (chunk.length && promptRe && promptRe.test(chunk)) {
                if (!promptSeenAt) promptSeenAt = Date.now();
                if (Date.now() - promptSeenAt >= 250 && Date.now() - lastChange >= 150) break;
              } else if (chunk.length && Date.now() - lastChange >= idleMs) {
                break;
              }
            }
            return stripAnsi(buf.slice(start));
          }
        };

        Promise.resolve()
          .then(() => handler(session))
          .then((r) => finish(Object.assign({ ok: true, logs }, r && typeof r === 'object' ? r : { value: r })))
          .catch((e) => finish({ ok: false, error: e && e.message ? e.message : String(e), logs, output: buf.slice(-4000) }));
      });
    });
    conn.on('close', () => {
      if (!settled) finish({ ok: false, error: 'SSH 连接在操作完成前关闭', logs });
    });
    conn.on('error', (e) => {
      if (!settled) finish({ ok: false, error: e.message, logs });
    });
    try { conn.connect(cfg); } catch (e) { finish({ ok: false, error: e.message, logs }); }
  });
}

/** 把主进程里的会话记录转成 ssh2 连接参数（调用方注入凭据解析函数） */
function buildDeviceCfg(session, resolveCred) {
  const s = session || {};
  const cred = typeof resolveCred === 'function' ? resolveCred(s) : {};
  let privateKey;
  if (s.keyfile) { try { privateKey = fs.readFileSync(s.keyfile); } catch { privateKey = undefined; } }
  return {
    host: String(s.host || ''),
    port: Number(s.port) || 22,
    username: String(s.user || ''),
    password: cred.password,
    privateKey,
    passphrase: cred.passphrase || undefined,
    readyTimeout: 20000
  };
}

module.exports = {
  runShellSession,
  buildDeviceCfg,
  sanitizeSnapshotName,
  cleanCliOutput,
  stripAnsi,
  decodeTextBuffer
};
