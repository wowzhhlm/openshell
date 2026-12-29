/* net-tunnel.js — 无第三方依赖的 SOCKS5 / HTTP CONNECT 隧道（仅主进程使用）
   用于 openshell 2.5 的代理连接与跳板机链路：建立到代理的 TCP 连接并完成握手后，
   将已就绪的 socket 交给 ssh2 的 cfg.sock 使用。支持 SOCKS5（无认证 / 用户名密码）
   与 HTTP CONNECT（可选 Basic 认证）。DNS 解析在 SOCKS5 下采用域名地址类型（0x03），
   由代理解析，避免本地 DNS 泄漏。 */
'use strict';
const net = require('net');

function normalizeProxy(proxy) {
  if (!proxy || typeof proxy !== 'object') return null;
  if (proxy.enabled === false) return null;
  const host = String(proxy.host || '').trim();
  const port = Number(proxy.port) || 0;
  if (!host || !(port >= 1 && port <= 65535)) return null;
  const type = String(proxy.type || 'socks5').toLowerCase() === 'http' ? 'http' : 'socks5';
  return {
    type,
    host,
    port,
    user: String(proxy.user || ''),
    pass: String(proxy.pass || '')
  };
}

function connectSocket(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port });
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      sock.destroy();
      reject(new Error('连接代理 ' + host + ':' + port + ' 超时'));
    }, timeoutMs || 15000);
    const onErr = (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new Error('无法连接代理 ' + host + ':' + port + '：' + (e.message || e)));
    };
    sock.once('error', onErr);
    sock.once('connect', () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.removeListener('error', onErr);
      resolve(sock);
    });
  });
}

/* 带内部缓冲的读取器：持续监听 data 并把数据累积到缓冲区，
   支持 read(n)（读满 n 字节）与 readUntil(marker)（读到分隔符为止）。
   相比在每次读取里反复添加/移除 data 监听并 unshift，这个模型不会丢数据，
   也不依赖 unshift 在 flowing 模式下的行为。握手完成后 detach() 把未消费的
   剩余字节归还 socket，交由 ssh2 继续读取。 */
function makeReader(sock) {
  let buf = Buffer.alloc(0);
  let waiting = null;
  const onData = (d) => {
    buf = Buffer.concat([buf, d]);
    if (waiting) flush();
  };
  const onErr = (e) => fail(e);
  const onClose = () => fail(new Error('代理连接提前关闭'));
  function fail(e) {
    if (!waiting) return;
    const w = waiting;
    waiting = null;
    w.reject(e);
  }
  function flush() {
    if (!waiting) return;
    let r;
    try { r = waiting.check(); } catch (e) { const w = waiting; waiting = null; w.reject(e); return; }
    if (r == null) return;
    const w = waiting;
    waiting = null;
    w.resolve(r);
  }
  sock.on('data', onData);
  sock.once('error', onErr);
  sock.once('close', onClose);

  return {
    read(n) {
      return new Promise((resolve, reject) => {
        if (buf.length >= n) {
          const out = buf.subarray(0, n);
          buf = buf.subarray(n);
          resolve(out);
          return;
        }
        waiting = {
          resolve,
          reject,
          check: () => {
            if (buf.length < n) return null;
            const out = buf.subarray(0, n);
            buf = buf.subarray(n);
            return out;
          }
        };
      });
    },
    readUntil(marker, maxBytes) {
      const check = () => {
        const idx = buf.indexOf(marker);
        if (idx >= 0) {
          const head = buf.subarray(0, idx);
          buf = buf.subarray(idx + marker.length);
          return head;
        }
        if (buf.length > (maxBytes || 16384)) throw new Error('代理响应头过长');
        return null;
      };
      return new Promise((resolve, reject) => {
        let r;
        try { r = check(); } catch (e) { reject(e); return; }
        if (r != null) { resolve(r); return; }
        waiting = { resolve, reject, check };
      });
    },
    detach() {
      sock.removeListener('data', onData);
      sock.removeListener('error', onErr);
      sock.removeListener('close', onClose);
      if (waiting) { const w = waiting; waiting = null; w.reject(new Error('握手已结束')); }
      const rest = buf;
      buf = Buffer.alloc(0);
      if (rest.length) { try { sock.unshift(rest); } catch (_) {} }
    }
  };
}

function ipv4Bytes(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map((x) => Number(x));
  if (parts.some((n) => n < 0 || n > 255)) return null;
  return parts;
}

const SOCKS5_ERRORS = {
  1: '通用失败', 2: '规则不允许', 3: '网络不可达', 4: '主机不可达',
  5: '连接被拒绝', 6: 'TTL 过期', 7: '命令不支持', 8: '地址类型不支持'
};

async function socks5Handshake(sock, reader, p, targetHost, targetPort) {
  const hasAuth = !!(p.user || p.pass);
  sock.write(Buffer.from(hasAuth ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00]));
  const sel = await reader.read(2);
  if (sel[0] !== 0x05) throw new Error('SOCKS5 代理响应异常');
  if (sel[1] === 0xff) throw new Error('SOCKS5 代理不接受可用的认证方式');
  if (sel[1] === 0x02) {
    const u = Buffer.from(p.user || '', 'utf8');
    const pw = Buffer.from(p.pass || '', 'utf8');
    if (u.length > 255 || pw.length > 255) throw new Error('SOCKS5 用户名或密码过长');
    sock.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([pw.length]), pw]));
    const ar = await reader.read(2);
    if (ar[1] !== 0x00) throw new Error('SOCKS5 用户名密码认证失败');
  } else if (sel[1] !== 0x00) {
    throw new Error('SOCKS5 代理要求不支持的认证方式（' + sel[1] + '）');
  }

  const portBuf = Buffer.from([(targetPort >> 8) & 0xff, targetPort & 0xff]);
  const hostStr = String(targetHost);
  const v4 = ipv4Bytes(hostStr);
  let req;
  if (v4) {
    req = Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x01, v4[0], v4[1], v4[2], v4[3]]), portBuf]);
  } else {
    const hostBuf = Buffer.from(hostStr, 'utf8');
    if (hostBuf.length > 255) throw new Error('目标主机名过长');
    req = Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf, portBuf]);
  }
  sock.write(req);
  const rep = await reader.read(4);
  if (rep[0] !== 0x05) throw new Error('SOCKS5 代理响应异常');
  if (rep[1] !== 0x00) {
    throw new Error('SOCKS5 代理连接目标失败：' + (SOCKS5_ERRORS[rep[1]] || ('错误码 ' + rep[1])));
  }
  let addrLen = 0;
  if (rep[3] === 0x01) addrLen = 4;
  else if (rep[3] === 0x03) {
    const len = await reader.read(1);
    addrLen = len[0];
  } else if (rep[3] === 0x04) addrLen = 16;
  else throw new Error('SOCKS5 代理返回未知地址类型');
  await reader.read(addrLen + 2);
}

async function httpConnectHandshake(sock, reader, p, targetHost, targetPort) {
  const authority = String(targetHost) + ':' + Number(targetPort);
  let head = 'CONNECT ' + authority + ' HTTP/1.1\r\nHost: ' + authority + '\r\nProxy-Connection: Keep-Alive\r\n';
  if (p.user || p.pass) {
    head += 'Proxy-Authorization: Basic ' +
      Buffer.from(p.user + ':' + p.pass, 'utf8').toString('base64') + '\r\n';
  }
  head += '\r\n';
  sock.write(head);
  const resp = (await reader.readUntil(Buffer.from('\r\n\r\n'))).toString('utf8');
  const first = resp.split('\r\n')[0] || '';
  const m = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(first);
  if (!m) throw new Error('HTTP 代理响应格式异常：' + first.slice(0, 80));
  if (m[1] !== '200') throw new Error('HTTP 代理 CONNECT 失败：' + first);
}

/* 打开到 targetHost:targetPort 的代理隧道，返回已完成握手的 socket。 */
async function openProxyTunnel(proxy, targetHost, targetPort, opts) {
  const p = normalizeProxy(proxy);
  if (!p) throw new Error('代理配置不完整（需要主机与端口）');
  const options = opts || {};
  const host = String(targetHost || '').trim();
  const port = Number(targetPort) || 0;
  if (!host || !(port >= 1 && port <= 65535)) throw new Error('目标主机或端口无效');
  const timeout = options.timeout || 15000;
  const sock = await connectSocket(p.host, p.port, timeout);
  // 握手阶段的空闲超时：代理不响应时销毁 socket 让等待中的读取立即失败，避免连接流程永久挂起
  const onTimeout = () => { try { sock.destroy(new Error('代理握手超时（' + timeout + 'ms 无响应）')); } catch (_) {} };
  sock.setTimeout(timeout, onTimeout);
  const reader = makeReader(sock);
  try {
    sock.setNoDelay(true);
    if (p.type === 'socks5') await socks5Handshake(sock, reader, p, host, port);
    else await httpConnectHandshake(sock, reader, p, host, port);
    sock.setTimeout(0);
    sock.removeListener('timeout', onTimeout);
    reader.detach();
    return sock;
  } catch (e) {
    try { sock.destroy(); } catch (_) {}
    throw e;
  }
}

module.exports = { normalizeProxy, openProxyTunnel, connectSocket };
