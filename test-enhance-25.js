'use strict';
/* openshell 2.5 回归测试：触发器 / 认证配置文件 / SOCKS5 & HTTP CONNECT 隧道 / 跳板链路 / SFTP 目录递归下载 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const net = require('net');

const ROOT = __dirname;
const tools = require('./src/terminal-tools');
const Fmt = require('./src/session-format');
const tunnel = require('./src/net-tunnel');
const pkg = require('./package.json');

(async () => {
  /* ---------- 1. 触发器纯逻辑 ---------- */
  assert.strictEqual(tools.decodeTriggerSend('yes\\r'), 'yes\r');
  assert.strictEqual(tools.decodeTriggerSend('a\\nb\\tc'), 'a\nb\tc');

  const trigText = [
    'Are you sure you want to continue connecting.* => yes\\r',
    '# 注释行忽略',
    'password:\\s*$ => secret\\n',
    'bad[regex => nope',
    'password: => dup',
    'Valid => ok'
  ].join('\n');
  const rules = tools.parseTriggers(trigText);
  assert.strictEqual(rules.length, 4, '应解析 4 条有效触发器规则（忽略注释、非法正则）');
  assert.strictEqual(rules[0].reply, 'yes\r', '\\r 应解码为回车');
  assert.strictEqual(rules[1].reply, 'secret\n', '\\n 应解码为换行');
  assert.strictEqual(rules[3].pattern, 'Valid');
  assert.strictEqual(rules[3].reply, 'ok');
  assert.strictEqual(tools.parseTriggers('').length, 0);
  assert.strictEqual(tools.parseTriggers('no arrow line').length, 0);

  const state = {};
  const r1 = tools.matchTriggers(
    'The authenticity of host can\'t be established. Are you sure you want to continue connecting (yes/no)? ',
    rules, state, 1000, 2000);
  assert.strictEqual(r1.length, 1, '应命中 continue connecting 规则');
  assert.strictEqual(r1[0].pattern, 'Are you sure you want to continue connecting.*');
  const r2 = tools.matchTriggers('Are you sure you want to continue connecting (yes/no)? ', rules, state, 1500, 2000);
  assert.strictEqual(r2.length, 0, '冷却期内同一规则不应重复触发');
  const r3 = tools.matchTriggers('Are you sure you want to continue connecting (yes/no)? ', rules, state, 3500, 2000);
  assert.strictEqual(r3.length, 1, '冷却期结束后应可再次触发');
  const r4 = tools.matchTriggers('user@host\'s PASSWORD: ', rules, state, 4000, 2000);
  assert.strictEqual(r4.length, 2, 'PASSWORD: 同时命中 password 与 password:\\s*$ 两条规则（忽略大小写）');
  assert(r4.some((x) => x.reply === 'secret\n'), '应包含末尾锚定规则');
  assert(r4.some((x) => x.reply === 'dup'), '应包含前缀规则');
  assert.strictEqual(tools.matchTriggers('nothing to see', rules, state, 5000, 2000).length, 0);

  /* ---------- 2. 认证配置文件纯逻辑 ---------- */
  const profText = [
    '# 注释',
    '运维账号 | ops | password',
    '堡垒机密钥 | ops | privatekey | D:\\keys\\id_rsa',
    'dup | other | password',
    'dup | again | password',
    '| nouser | password',
    '中文私钥 | root | 私钥 | /home/root/.ssh/id_ed25519'
  ].join('\n');
  const profs = tools.parseAuthProfiles(profText);
  assert.strictEqual(profs.length, 4, '应解析 4 条认证配置（去重、忽略无名行）');
  assert.deepStrictEqual(profs[0], { name: '运维账号', user: 'ops', auth: 'password', keyfile: '' });
  assert.deepStrictEqual(profs[1], { name: '堡垒机密钥', user: 'ops', auth: 'privatekey', keyfile: 'D:\\keys\\id_rsa' });
  assert.strictEqual(profs[2].name, 'dup');
  assert.deepStrictEqual(profs[3], { name: '中文私钥', user: 'root', auth: 'privatekey', keyfile: '/home/root/.ssh/id_ed25519' });

  /* ---------- 3. 会话格式：proxy / jump 字段保留且导出剥离代理密码 ---------- */
  const srcSession = {
    id: 's-jump', name: '跳板机', host: '10.0.0.1', port: 22, user: 'ops', protocol: 'ssh', auth: 'password',
    proxy: { enabled: true, type: 'http', host: '127.0.0.1', port: 8080, user: 'pu', pass: 'TOP-SECRET' },
    jump: { enabled: true, sessionId: 's-gw' }
  };
  const opt = Fmt.withOptions({ id: 'x' }, srcSession);
  assert.strictEqual(opt.proxy.host, '127.0.0.1');
  assert.strictEqual(opt.proxy.pass, undefined, 'withOptions 必须剥离 proxy.pass');
  assert.deepStrictEqual(opt.jump, { enabled: true, sessionId: 's-gw' });
  const exported = Fmt.toOpenShell([srcSession]).content;
  assert(exported.includes('"sessionId": "s-gw"'), '导出会话应保留跳板机引用');
  assert(!exported.includes('TOP-SECRET'), '导出文件不得包含代理密码');

  /* ---------- 4. net-tunnel 模拟服务器测试 ---------- */
  function readAtLeast(sock, n) {
    return new Promise((resolve, reject) => {
      let b = Buffer.alloc(0);
      const t = setTimeout(() => reject(new Error('read timeout')), 4000);
      const on = (d) => {
        b = Buffer.concat([b, d]);
        if (b.length >= n) { clearTimeout(t); sock.removeListener('data', on); resolve(b); }
      };
      sock.on('data', on);
      sock.once('error', (e) => { clearTimeout(t); reject(e); });
    });
  }

  function startSocksMock(opts) {
    const o = opts || {};
    const targets = [];
    const server = net.createServer((sock) => {
      let buf = Buffer.alloc(0);
      let stage = 0;
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        if (stage === 0) {
          if (buf.length < 2) return;
          const n = buf[1];
          if (buf.length < 2 + n) return;
          const methods = [...buf.subarray(2, 2 + n)];
          buf = buf.subarray(2 + n);
          const needAuth = !!(o.user || o.pass);
          if (needAuth && methods.includes(2)) { sock.write(Buffer.from([5, 2])); stage = 1; }
          else if (!needAuth && methods.includes(0)) { sock.write(Buffer.from([5, 0])); stage = 2; }
          else { sock.write(Buffer.from([5, 0xff])); sock.end(); return; }
        }
        if (stage === 1) {
          if (buf.length < 2) return;
          const ulen = buf[1];
          if (buf.length < 3 + ulen) return;
          const u = buf.subarray(2, 2 + ulen).toString('utf8');
          const plen = buf[2 + ulen];
          if (buf.length < 3 + ulen + plen) return;
          const pw = buf.subarray(3 + ulen, 3 + ulen + plen).toString('utf8');
          buf = buf.subarray(3 + ulen + plen);
          if (u === o.user && pw === o.pass) { sock.write(Buffer.from([1, 0])); stage = 2; }
          else { sock.write(Buffer.from([1, 1])); sock.end(); }
          return;
        }
        if (stage === 2) {
          if (buf.length < 5) return;
          const atyp = buf[3];
          let host, off;
          if (atyp === 1) {
            if (buf.length < 10) return;
            host = [...buf.subarray(4, 8)].join('.');
            off = 8;
          } else if (atyp === 3) {
            const l = buf[4];
            if (buf.length < 5 + l + 2) return;
            host = buf.subarray(5, 5 + l).toString('utf8');
            off = 5 + l;
          } else { sock.end(); return; }
          const port = buf.readUInt16BE(off);
          targets.push({ host, port, atyp });
          buf = buf.subarray(off + 2);
          if (o.failCode) { sock.write(Buffer.from([5, o.failCode, 0, 1, 0, 0, 0, 0, 0, 0])); sock.end(); return; }
          sock.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
          stage = 3;
          if (buf.length) sock.write(Buffer.concat([Buffer.from('ECHO:'), buf]));
          buf = Buffer.alloc(0);
          return;
        }
        if (stage === 3) {
          sock.write(Buffer.concat([Buffer.from('ECHO:'), buf]));
          buf = Buffer.alloc(0);
        }
      });
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port, targets, close: () => new Promise((r) => server.close(r))
    })));
  }

  function startHttpMock(opts) {
    const o = opts || {};
    const seen = [];
    const server = net.createServer((sock) => {
      let buf = Buffer.alloc(0);
      let connected = false;
      sock.on('data', (d) => {
        if (connected) { sock.write(Buffer.concat([Buffer.from('ECHO:'), d])); return; }
        buf = Buffer.concat([buf, d]);
        const idx = buf.indexOf('\r\n\r\n');
        if (idx < 0) return;
        const head = buf.subarray(0, idx).toString('utf8');
        const rest = buf.subarray(idx + 4);
        const first = head.split('\r\n')[0];
        const m = /^CONNECT\s+(\S+)\s+HTTP\/1\.1$/.exec(first);
        seen.push({ first, head });
        if (!m) { sock.write('HTTP/1.1 405 Method Not Allowed\r\n\r\n'); sock.end(); return; }
        const authNeed = o.user || o.pass;
        const authOk = new RegExp('Proxy-Authorization: Basic ' + Buffer.from((o.user || '') + ':' + (o.pass || '')).toString('base64'), 'i').test(head);
        if (authNeed && !authOk) { sock.write('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'); sock.end(); return; }
        connected = true;
        sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (rest.length) sock.write(Buffer.concat([Buffer.from('ECHO:'), rest]));
      });
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port, seen, close: () => new Promise((r) => server.close(r))
    })));
  }
  /* 4.1 SOCKS5 无认证，域名目标 */
  {
    const mock = await startSocksMock({});
    const sock = await tunnel.openProxyTunnel({ type: 'socks5', host: '127.0.0.1', port: mock.port }, 'db.internal', 5432);
    sock.write('ping');
    const got = await readAtLeast(sock, 9);
    assert.strictEqual(got.subarray(0, 9).toString('utf8'), 'ECHO:ping', 'SOCKS5 隧道应透传数据');
    sock.destroy();
    assert.deepStrictEqual(mock.targets[0], { host: 'db.internal', port: 5432, atyp: 3 }, '域名目标应以地址类型 3 发送');
    await mock.close();
  }
  /* 4.2 SOCKS5 用户名密码认证 + IPv4 目标 */
  {
    const mock = await startSocksMock({ user: 'u1', pass: 'p1' });
    const sock = await tunnel.openProxyTunnel({ type: 'socks5', host: '127.0.0.1', port: mock.port, user: 'u1', pass: 'p1' }, '10.1.2.3', 2222);
    sock.write('hi');
    const got = await readAtLeast(sock, 7);
    assert.strictEqual(got.subarray(0, 7).toString('utf8'), 'ECHO:hi');
    sock.destroy();
    assert.deepStrictEqual(mock.targets[0], { host: '10.1.2.3', port: 2222, atyp: 1 }, 'IP 目标应以地址类型 1 发送');
    await mock.close();
  }
  /* 4.3 SOCKS5 认证失败 / 目标拒绝 */
  {
    const mock = await startSocksMock({ user: 'u1', pass: 'right' });
    await assert.rejects(
      tunnel.openProxyTunnel({ type: 'socks5', host: '127.0.0.1', port: mock.port, user: 'u1', pass: 'wrong' }, 'h', 22),
      /认证失败/, '密码错误应报认证失败');
    await mock.close();
    const mock2 = await startSocksMock({ failCode: 5 });
    await assert.rejects(
      tunnel.openProxyTunnel({ type: 'socks5', host: '127.0.0.1', port: mock2.port }, 'h', 22),
      /连接被拒绝/, 'SOCKS5 拒绝连接应翻译错误码');
    await mock2.close();
  }
  /* 4.4 HTTP CONNECT（Basic 认证 + 拒绝场景） */
  {
    const mock = await startHttpMock({ user: 'pu', pass: 'pp' });
    const sock = await tunnel.openProxyTunnel({ type: 'http', host: '127.0.0.1', port: mock.port, user: 'pu', pass: 'pp' }, 'web.internal', 443);
    sock.write('abc');
    const got = await readAtLeast(sock, 8);
    assert.strictEqual(got.subarray(0, 8).toString('utf8'), 'ECHO:abc', 'HTTP CONNECT 隧道应透传数据');
    sock.destroy();
    assert(mock.seen[0].first.startsWith('CONNECT web.internal:443 HTTP/1.1'), '应发送 CONNECT 请求');
    await mock.close();

    const mockBad = await startHttpMock({ user: 'pu', pass: 'pp' });
    await assert.rejects(
      tunnel.openProxyTunnel({ type: 'http', host: '127.0.0.1', port: mockBad.port, user: 'pu', pass: 'no' }, 'web.internal', 443),
      /407/, 'HTTP 代理 407 应报错');
    await mockBad.close();
  }
  /* 4.5 normalizeProxy 校验 */
  assert.strictEqual(tunnel.normalizeProxy(null), null);
  assert.strictEqual(tunnel.normalizeProxy({ enabled: false, host: 'a', port: 1 }), null);
  assert.strictEqual(tunnel.normalizeProxy({ host: 'a' }), null, '缺端口应视为无效');
  assert.deepStrictEqual(tunnel.normalizeProxy({ host: ' 1.2.3.4 ', port: '1080', type: 'HTTP', user: 'u' }),
    { type: 'http', host: '1.2.3.4', port: 1080, user: 'u', pass: '' });

  /* ---------- 5. 源码/文档结构断言 ---------- */
  const mainJs = fs.readFileSync(path.join(ROOT, 'src/main.js'), 'utf8');
  const preloadJs = fs.readFileSync(path.join(ROOT, 'src/preload.js'), 'utf8');
  const rendererJs = fs.readFileSync(path.join(ROOT, 'src/renderer.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');

  assert(/ipcMain\.handle\('sftp:downloadDir'/.test(mainJs), '主进程应实现 sftp:downloadDir');
  assert(/async function sftpDownloadDirRecursive/.test(mainJs), '主进程应实现目录递归下载');
  assert(/async function openSshTunnel/.test(mainJs) && /async function openTunnel/.test(mainJs) === false, '主进程应实现 jump 隧道');
  assert(/cfg\.sock = await openSshTunnel/.test(mainJs), 'ssh:connect 应把跳板流交给 cfg.sock');
  assert(/cfg\.sock = await openProxyTunnel/.test(mainJs), 'ssh:connect 应支持代理流');
  assert(/ipcMain\.handle\('dialog:selectFolder'/.test(mainJs), '应有选择下载目录的对话框');
  assert(/ipcMain\.handle\('app:version', \(\) => '2\.\d+(?:\.\d+)?'\)/.test(mainJs), 'app:version 应为 2.x');

  assert(/'sftp:downloadDir'/.test(preloadJs) && /selectFolder:/.test(preloadJs), 'preload 应暴露新接口');
  assert(/sftpDownloadDir:/.test(preloadJs), 'preload 应提供 sftpDownloadDir');

  assert(/function feedTriggers\(/.test(rendererJs), '渲染层应实现触发器输出匹配');
  assert(/TTools\.matchTriggers\(/.test(rendererJs), '渲染层应调用 matchTriggers');
  assert(/tab\.triggerBuf = '';\s*\n\s*sendRawToTab\(tab, reply\)/.test(rendererJs), '触发后应清空匹配缓冲，防止冷却结束后旧文本重复误发');
  assert(/function resolveJumpChain\(/.test(rendererJs), '渲染层应实现跳板链解析');
  assert(/function refreshAuthProfileSelect\(/.test(rendererJs), '渲染层应实现认证配置文件下拉');
  assert(/function fillJumpSessionSelect\(/.test(rendererJs), '渲染层应实现跳板机会话下拉');
  assert(/api\.sftpDownloadDir\(/.test(rendererJs), 'SFTP 下载按钮应支持目录递归下载');
  assert(/api\.selectFolder\(/.test(rendererJs), '目录下载应选择本地目录');

  ['id="f-proxy-enabled"', 'id="f-proxy-type"', 'id="f-jump-enabled"', 'id="f-jump-session"',
    'id="f-authprofile"', 'id="s-triggers"', 'id="s-authprofiles"', 'data-panel="route"',
    'data-action="open-advanced-settings"'].forEach((needle) => {
    assert(html.includes(needle), 'index.html 应包含 ' + needle);
  });
  assert(/openshell 2\.\d/.test(html), '页面标题应为 openshell 2.x');
  assert(readme.includes('v2.5'), 'README 应包含 2.5 迭代说明');
  assert(/^2\.\d+\.\d+$/.test(pkg.version), 'package.json 版本应为 2.x.y');

  console.log('ENHANCE_25_ALL_PASS');
})().catch((e) => {
  console.error('ENHANCE_25_FAIL', e && e.stack || e);
  process.exit(1);
});
