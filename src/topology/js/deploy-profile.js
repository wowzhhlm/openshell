/* ============================================================
   deploy-profile.js — openshell 多厂商下发会话方言表（clean-room）
   ------------------------------------------------------------
   · 统一下发/采集所需的进入、退出、保存、只读查询、报错判定
   · 浏览器可 <script> 引入（window.DeployProfile），Node / Electron 主进程可 require
   ============================================================ */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.DeployProfile = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var VERSION = '1.0.0';

  var COMMON_ERRORS = [
    '^\\s*%\\s*(Error|Invalid|Unrecognized|Incomplete|Ambiguous|Unknown|Too many)',
    '^\\s*Error:',
    '^\\s*Wrong parameter',
    '^\\s*Unrecognized command',
    '^\\s*Incomplete command',
    '^\\s*Ambiguous command',
    '^\\s*Invalid input',
    '^\\s*Unsupported',
    '\\^\\s*$' // 华为/H3C 的 ^ 指示符
  ];

  var PROFILES = {
    huawei: {
      label: '华为 VRP', family: 'vrp', undoKeyword: 'undo',
      enter: ['system-view'], exit: ['return'], save: ['save', 'y'],
      pager: ['screen-length 0 temporary'],
      saveCmd: 'save', showRunning: 'display current-configuration',
      showLldp: ['display lldp neighbor brief'], showCdp: [],
      showIpBrief: 'display ip interface brief', showVlan: 'display vlan',
      promptPattern: '[<\\[]~?[^>\\]]+[>\\]]\\s*$'
    },
    h3c: {
      label: 'H3C Comware', family: 'vrp', undoKeyword: 'undo',
      enter: ['system-view'], exit: ['return'], save: ['save', 'y'],
      pager: ['screen-length 0 temporary'],
      saveCmd: 'save', showRunning: 'display current-configuration',
      showLldp: ['display lldp neighbor-information list'], showCdp: [],
      showIpBrief: 'display ip interface brief', showVlan: 'display vlan',
      promptPattern: '[<\\[]~?[^>\\]]+[>\\]]\\s*$'
    },
    cisco: {
      label: '思科 IOS', family: 'ios', undoKeyword: 'no',
      enter: ['configure terminal'], exit: ['end'], save: ['write memory'],
      pager: ['terminal length 0'],
      saveCmd: 'write memory', showRunning: 'show running-config',
      showLldp: ['show lldp neighbors detail'], showCdp: ['show cdp neighbors detail'],
      showIpBrief: 'show ip interface brief', showVlan: 'show vlan brief',
      promptPattern: '[>#]\\s*$'
    },
    ruijie: {
      label: '锐捷 RGOS', family: 'ios', undoKeyword: 'no',
      enter: ['configure terminal'], exit: ['end'], save: ['write memory'],
      pager: ['terminal length 0'],
      saveCmd: 'write memory', showRunning: 'show running-config',
      showLldp: ['show lldp neighbors detail'], showCdp: ['show cdp neighbors detail'],
      showIpBrief: 'show ip interface brief', showVlan: 'show vlan',
      promptPattern: '[>#]\\s*$'
    },
    tplink: {
      label: 'TP-Link', family: 'ios', undoKeyword: 'no',
      enter: ['configure'], exit: ['end'], save: ['write memory'],
      pager: ['terminal length 0'],
      saveCmd: 'write memory', showRunning: 'show running-config',
      showLldp: ['show lldp neighbors'], showCdp: [],
      showIpBrief: 'show ip interface brief', showVlan: 'show vlan',
      promptPattern: '[>#]\\s*$'
    }
  };

  var GENERIC = {
    label: '通用（VRP 风格）', family: 'vrp', undoKeyword: 'undo',
    enter: ['system-view'], exit: ['return'], save: ['save', 'y'],
      pager: ['screen-length 0 temporary'],
    saveCmd: 'save', showRunning: 'display current-configuration',
    showLldp: ['display lldp neighbor brief'], showCdp: [],
    showIpBrief: 'display ip interface brief', showVlan: 'display vlan',
    promptPattern: '[<\\[]~?[^>\\]]+[>\\]]\\s*$'
  };

  function normalizeVendor(v) {
    var k = String(v || '').trim().toLowerCase();
    if (k === 'tp-link' || k === 'tp_link') k = 'tplink';
    if (k === '华为') k = 'huawei';
    if (k === '新华三') k = 'h3c';
    if (k === '思科') k = 'cisco';
    if (k === '锐捷') k = 'ruijie';
    return k;
  }

  function profileFor(vendor) {
    var k = normalizeVendor(vendor);
    var base = PROFILES[k] || GENERIC;
    var prof = {};
    Object.keys(GENERIC).forEach(function (key) { prof[key] = base[key]; });
    prof.vendor = PROFILES[k] ? k : 'generic';
    prof.known = !!PROFILES[k];
    prof.errorPattern = COMMON_ERRORS.join('|');
    prof.errorRegExp = new RegExp(COMMON_ERRORS.join('|'), 'm');
    return prof;
  }

  function isComment(line) {
    var s = String(line || '').trim();
    return s === '' || s.charAt(0) === '!' || s.charAt(0) === '#';
  }

  /** 去掉注释/空行，返回可下发命令数组 */
  function cleanCommands(text) {
    return String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n').map(function (l) {
      return l.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').replace(/\s+$/, '');
    }).filter(function (l) { return !isComment(l); }).map(function (l) { return l.trim(); });
  }

  /** 去掉脚本首尾已带的进入/退出/保存包装，避免重复进入或中途退出 */
  function stripWrappers(lines, prof) {
    var out = lines.slice();
    var enters = prof.enter.concat(['system-view', 'configure terminal', 'configure', 'enable', 'config']);
    var exits = prof.exit.concat(['return', 'end', 'exit']);
    var saves = prof.save.concat(['save', 'write memory', 'write', 'copy running-config startup-config']);
    function matches(cmd, list) {
      var c = cmd.toLowerCase().replace(/\s+/g, ' ');
      return list.some(function (x) { return x.toLowerCase() === c; });
    }
    while (out.length && matches(out[0], enters)) out.shift();
    while (out.length && matches(out[out.length - 1], saves)) out.pop();
    while (out.length && matches(out[out.length - 1], exits)) out.pop();
    while (out.length && matches(out[out.length - 1], saves)) out.pop();
    return out;
  }

  /**
   * 生成下发脚本：进入 → 配置正文 → 退出 → 保存（逐行返回）
   * @returns {{enter:string[], body:string[], exit:string[], save:string[], lines:string[]}}
   */
  function buildDeployPlan(text, vendor) {
    var prof = profileFor(vendor);
    var body = stripWrappers(cleanCommands(text), prof);
    var lines = prof.enter.concat(body, prof.exit, prof.save);
    return { profile: prof, enter: prof.enter.slice(), body: body, exit: prof.exit.slice(), save: prof.save.slice(), lines: lines };
  }

  /** 下发正文（不含保存），进入命令单独发送更利于先进入配置视图 */
  function buildDeployBody(text, vendor) {
    var plan = buildDeployPlan(text, vendor);
    return { profile: plan.profile, enter: plan.enter, body: plan.body, exit: plan.exit, save: plan.save };
  }

  /** 终态判断：下发输出中是否出现厂商报错 */
  function hasError(output, vendor) {
    var prof = profileFor(vendor);
    return prof.errorRegExp.test(String(output || ''));
  }

  /** 采集现网信息所需的只读命令 */
  function collectCommands(vendor) {
    var prof = profileFor(vendor);
    return {
      running: prof.showRunning,
      neighbors: prof.showLldp.concat(prof.showCdp || []),
      ipBrief: prof.showIpBrief,
      vlan: prof.showVlan
    };
  }

  function vendors() { return Object.keys(PROFILES); }

  return {
    VERSION: VERSION,
    PROFILES: PROFILES,
    normalizeVendor: normalizeVendor,
    profileFor: profileFor,
    isComment: isComment,
    cleanCommands: cleanCommands,
    stripWrappers: stripWrappers,
    buildDeployPlan: buildDeployPlan,
    buildDeployBody: buildDeployBody,
    hasError: hasError,
    collectCommands: collectCommands,
    vendors: vendors
  };
});
