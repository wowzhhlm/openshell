/* terminal-tools.js — 纯逻辑工具（无 DOM / Node 依赖，可在浏览器与 Node 测试中复用）
   为 openshell 的查找栏、关键字高亮集、快速命令栏提供可测试的解析与匹配能力。 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.TerminalTools = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const HIGHLIGHT_PALETTE = ['#facc15', '#38bdf8', '#34d399', '#fb923c', '#f472b6', '#a78bfa'];
  const MAX_MATCHES = 5000;
  const MAX_RULES = 40;
  const MAX_QUICK = 30;
  const MAX_TRIGGERS = 30;
  const MAX_PROFILES = 30;

  /* 只接受 #RRGGBB（xterm 装饰的 backgroundColor 仅支持该格式），否则按调色板回退 */
  function normalizeHex(color, index) {
    const raw = String(color || '').trim();
    const m = /^#?([0-9a-f]{6})$/i.exec(raw);
    if (m) return '#' + m[1].toLowerCase();
    const s = /^#?([0-9a-f]{3})$/i.exec(raw);
    if (s) return '#' + s[1].split('').map((c) => c + c).join('').toLowerCase();
    return HIGHLIGHT_PALETTE[(index || 0) % HIGHLIGHT_PALETTE.length];
  }

  /* 在若干行文本中查找字符串/正则，返回匹配坐标（行号从 0 起、列号为字符下标、长度为字符数）。
     空查询返回空数组；大小写不敏感时按 toLowerCase 对齐（对 ASCII 与常见中文等长字符安全）。 */
  function findMatches(lines, query, opts) {
    const options = opts || {};
    const q = String(query == null ? '' : query);
    if (!q) return [];
    const caseSensitive = !!options.caseSensitive;
    const limit = Math.min(Number(options.maxMatches) || MAX_MATCHES, MAX_MATCHES);
    const out = [];
    const useRegex = !!options.regex;
    let re = null;
    if (useRegex) {
      try { re = new RegExp(q, caseSensitive ? 'g' : 'gi'); } catch (_) { return []; }
    }
    const needle = caseSensitive ? q : q.toLowerCase();
    for (let row = 0; row < lines.length && out.length < limit; row++) {
      const text = String(lines[row] == null ? '' : lines[row]);
      if (!text) continue;
      if (re) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(text)) && out.length < limit) {
          if (!m[0].length) { re.lastIndex++; continue; }
          out.push({ row, col: m.index, len: m[0].length });
        }
      } else {
        const hay = caseSensitive ? text : text.toLowerCase();
        let from = 0;
        while (out.length < limit) {
          const idx = hay.indexOf(needle, from);
          if (idx < 0) break;
          out.push({ row, col: idx, len: needle.length });
          from = idx + needle.length;
        }
      }
    }
    return out;
  }

  /* 关键字高亮集：每行一个「关键字」或「关键字=#RRGGBB」；空行与 // 注释忽略 */
  function parseHighlights(text) {
    const out = [];
    const seen = new Set();
    String(text == null ? '' : text).split(/\r?\n/).forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line || line.startsWith('//')) return;
      let word = line;
      let color = '';
      // 从右侧分割颜色：支持 word=#ff0000 / word #ff0000；关键字本身可含 = 或 #
      const m = /^(.*?)\s*(?:=|,|\s)\s*(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})$/.exec(line);
      if (m && m[1].trim()) { word = m[1].trim(); color = m[2]; }
      word = word.replace(/^["']|["']$/g, '').trim();
      if (!word) return;
      const key = word.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      if (out.length >= MAX_RULES) return;
      out.push({ text: word, color: normalizeHex(color, out.length) });
    });
    return out;
  }

  /* 快速命令：每行「名称 = 命令」；未写等号时名称取命令前 16 个字符。*/
  function parseQuickCommands(text) {
    const out = [];
    const seen = new Set();
    String(text == null ? '' : text).split(/\r?\n/).forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) return;
      const eq = line.indexOf('=');
      let label = '';
      let cmd = '';
      if (eq > 0) { label = line.slice(0, eq).trim(); cmd = line.slice(eq + 1).trim(); }
      else { cmd = line; label = cmd.length > 16 ? cmd.slice(0, 16) + '…' : cmd; }
      if (!cmd) return;
      if (seen.has(label)) return;           // 名称去重，避免按钮重复
      seen.add(label);
      if (out.length >= MAX_QUICK) return;
      out.push({ label, text: cmd });
    });
    return out;
  }

  const DEFAULT_QUICK_COMMANDS = [
    '磁盘使用 = df -h',
    '内存使用 = free -m',
    '进程列表 = ps aux',
    '监听端口 = ss -tulnp',
    '系统负载 = uptime',
    '当前目录 = pwd && ls -alh'
  ].join('\n');

  /* 触发器：每行「匹配模式 => 发送内容」。
     - 匹配模式按正则解析（忽略大小写），非法正则所在行忽略；
     - 发送内容支持 \r \n \t 转义；# 或 // 开头为注释；
     - 以左侧首 个 "=>" 分隔，模式中可包含单个 =。 */
  function decodeTriggerSend(text) {
    return String(text == null ? '' : text)
      .replace(/\\r/g, '\r').replace(/\\n/g, '\n').replace(/\\t/g, '\t');
  }
  function parseTriggers(text) {
    const out = [];
    const seen = new Set();
    String(text == null ? '' : text).split(/\r?\n/).forEach((rawLine, index) => {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith('//')) return;
      const sep = line.indexOf('=>');
      if (sep <= 0) return;
      const pattern = line.slice(0, sep).trim();
      const reply = decodeTriggerSend(line.slice(sep + 2).trim());
      if (!pattern || !reply) return;
      try { new RegExp(pattern, 'i'); } catch (_) { return; }
      const key = pattern.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      if (out.length >= MAX_TRIGGERS) return;
      out.push({ id: 'trig-' + index, pattern, reply });
    });
    return out;
  }
  /* 对一段输出文本匹配触发器；state 记录各规则上次触发时间（键为 pattern），
     同一规则在 cooldownMs 内只触发一次，避免连续输出导致重复发送。 */
  function matchTriggers(text, triggers, state, now, cooldownMs) {
    const fired = [];
    const hay = String(text == null ? '' : text);
    if (!hay) return fired;
    const t = now == null ? Date.now() : now;
    const cd = cooldownMs == null ? 2000 : cooldownMs;
    const st = state && typeof state === 'object' ? state : {};
    (Array.isArray(triggers) ? triggers : []).forEach((rule) => {
      if (!rule || !rule.pattern || !rule.reply) return;
      let re;
      try { re = new RegExp(rule.pattern, 'i'); } catch (_) { return; }
      if (!re.test(hay)) return;
      const key = rule.pattern;
      if (st[key] != null && t - st[key] < cd) return;
      st[key] = t;
      fired.push(rule);
    });
    return fired;
  }

  /* 认证配置文件：每行「名称 | 用户名 | 认证方式 | 私钥路径」。
     认证方式接受 password / privatekey（或 密码 / 私钥）；密码不存入配置文件。 */
  function parseAuthProfiles(text) {
    const out = [];
    const seen = new Set();
    String(text == null ? '' : text).split(/\r?\n/).forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith('//')) return;
      const parts = line.split('|').map((x) => x.trim());
      if (parts.length < 2) return;
      const name = parts[0];
      if (!name) return;
      const key = name.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      if (out.length >= MAX_PROFILES) return;
      const user = parts[1] || '';
      const authRaw = (parts[2] || 'password').toLowerCase();
      const auth = /key|私钥/.test(authRaw) ? 'privatekey' : 'password';
      const keyfile = auth === 'privatekey' ? (parts[3] || '') : '';
      out.push({ name, user, auth, keyfile });
    });
    return out;
  }

  return {
    HIGHLIGHT_PALETTE, MAX_MATCHES, MAX_TRIGGERS, MAX_PROFILES,
    normalizeHex, findMatches, parseHighlights, parseQuickCommands, DEFAULT_QUICK_COMMANDS,
    decodeTriggerSend, parseTriggers, matchTriggers, parseAuthProfiles
  };
});
