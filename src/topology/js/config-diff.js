/* ============================================================
   config-diff.js — openshell 配置树差异与幂等下发引擎（clean-room）
   ------------------------------------------------------------
   · 把配置文本按缩进解析成命令树，再按「树节点集合」求差：
     顺序无关、只输出最小增量（新增子树 + 删除项），二次下发 diff 为空
   · 忽略注释行（! / #）与会话包装命令（system-view / configure terminal …）
   · 厂商否定命令：华为 / H3C 用 undo，思科 / 锐捷 / TP-Link 用 no
   · 默认 managedOnly：只回退「期望配置里出现过的上下文」内的多余命令，
     避免把 running-config 里的系统默认配置（version / service 等）全部 undo
   · 可在浏览器 <script> 直接引用，也可在 Node 中 require 单测
   ============================================================ */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ConfigDiff = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var VERSION = '1.0.0';
  var WRAPPER_CMDS = ['system-view', 'configure terminal', 'configure', 'enable', 'end', 'return', 'exit', 'quit',
    'save', 'write memory', 'write', 'copy running-config startup-config'];

  function vendorFamily(vendor) {
    var v = String(vendor || '').toLowerCase();
    if (v === 'cisco' || v === 'ruijie' || v === 'tplink' || v === 'ios') return 'ios';
    return 'vrp';
  }

  function normKey(cmd) {
    return String(cmd == null ? '' : cmd).trim().replace(/\s+/g, ' ').toLowerCase();
  }

  function cleanCmd(cmd) {
    return String(cmd == null ? '' : cmd).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function isComment(line) {
    return /^\s*[!#]/.test(line) || /^\s*[═=─-]{5,}\s*$/.test(line);
  }

  function isWrapper(cmd) {
    var k = normKey(cmd);
    return WRAPPER_CMDS.indexOf(k) >= 0;
  }

  /** 命令的比较键：shutdown / undo shutdown / no shutdown 归为同一「接口开关状态」属性，
   *  避免把状态切换误判成「新增一条 + 删除一条」的重复命令 */
  function cmdKey(cmd) {
    var k = normKey(cmd);
    if (/^(undo|no)\s+shutdown$/.test(k)) return '@state:up';
    if (k === 'shutdown') return '@state:down';
    return k;
  }

  function isStateKey(k) { return k.indexOf('@state:') === 0; }

  /** 配置文本 → 命令树。缩进即层级（Tab 视作 4 空格）；注释与包装命令忽略 */
  function parseTree(text) {
    var root = { cmd: '', key: '', indent: -1, children: [] };
    var stack = [root];
    var lines = String(text == null ? '' : text).split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/\t/g, '    ');
      if (!line.trim() || isComment(line)) continue;
      var indent = line.match(/^ */)[0].length;
      var cmd = cleanCmd(line);
      if (!cmd) continue;
      if (isWrapper(cmd)) continue;
      while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
      var parent = stack[stack.length - 1];
      // 同一父级下同 key 的重复行只保留第一次
      var key = cmdKey(cmd);
      if (parent.children.some(function (c) { return c.key === key; })) continue;
      var node = { cmd: cmd, key: key, indent: indent, children: [] };
      parent.children.push(node);
      stack.push(node);
    }
    return root;
  }

  function serializeNodes(nodes, depth) {
    var out = [];
    (nodes || []).forEach(function (n) {
      out.push(new Array((depth || 0) + 1).join(' ') + n.cmd);
      if (n.children && n.children.length) {
        serializeNodes(n.children, (depth || 0) + 1).forEach(function (l) { out.push(l); });
      }
    });
    return out;
  }

  function findChild(node, key) {
    for (var i = 0; i < node.children.length; i++) {
      if (node.children[i].key === key) return node.children[i];
    }
    return null;
  }

  /** 生成否定命令（undo / no）；不可简单否定的命令返回 '' */
  function negate(cmd, vendor) {
    var c = cleanCmd(cmd);
    if (!c) return '';
    var fam = vendorFamily(vendor);
    if (/^(sysname|hostname)\s+/i.test(c)) return '';
    if (fam === 'vrp') {
      if (/^undo\s+/i.test(c)) return c.replace(/^undo\s+/i, '');
      if (/^port link-type\s+/i.test(c)) return 'undo port link-type';
      if (/^port default vlan\s+/i.test(c)) return 'undo port default vlan';
      if (/^stp edged-port enable$/i.test(c)) return 'undo stp edged-port';
      if (/^port-security enable$/i.test(c)) return 'undo port-security enable';
      if (/^shutdown$/i.test(c)) return 'undo shutdown';
      if (/^ip address\s+/i.test(c)) return 'undo ip address';
      if (/^description\s+/i.test(c)) return 'undo description';
      return 'undo ' + c;
    }
    if (/^no\s+/i.test(c)) {
      var body = c.replace(/^no\s+/i, '');
      if (/^shutdown$/i.test(body)) return 'shutdown';
      return body;
    }
    if (/^shutdown$/i.test(c)) return 'no shutdown';
    if (/^switchport mode trunk$/i.test(c)) return 'switchport mode access';
    if (/^switchport mode access$/i.test(c)) return 'switchport mode access';
    if (/^ip address\s+/i.test(c)) return 'no ip address';
    if (/^description\s+/i.test(c)) return 'no description';
    return 'no ' + c;
  }

  /** 把否定命令还原为对应的正向命令 key（constrained=true 时返回匹配器） */
  function negBody(cmd, vendor) {
    var c = cleanCmd(cmd);
    if (vendorFamily(vendor) === 'vrp') {
      if (!/^undo\s+/i.test(c)) return null;
      return c.replace(/^undo\s+/i, '');
    }
    if (!/^no\s+/i.test(c)) return null;
    return c.replace(/^no\s+/i, '');
  }

  function findNegationTarget(children, negCmd, vendor) {
    var body = negBody(negCmd, vendor);
    if (body == null) return -1;
    var bk = normKey(body);
    var bKey = cmdKey(body);
    var fam = vendorFamily(vendor);
    // shutdown 状态键：目标就是同状态键的节点（shutdown ↔ undo shutdown 互斥）
    if (isStateKey(bKey)) {
      for (var s = 0; s < children.length; s++) {
        if (children[s].key === bKey) return s;
      }
    }
    for (var i = 0; i < children.length; i++) {
      var k = children[i].key;
      if (k === bk) return i;
      if (fam === 'vrp') {
        if (/^port link-type\b/.test(bk) && /^port link-type\b/.test(k)) return i;
        if (/^port default vlan\b/.test(bk) && /^port default vlan\b/.test(k)) return i;
        if (/^stp edged-port\b/.test(bk) && /^stp edged-port\b/.test(k)) return i;
        if (/^port-security enable\b/.test(bk) && /^port-security\b/.test(k)) return i;
        if (/^description\b/.test(bk) && /^description\b/.test(k)) return i;
        if (/^ip address\b/.test(bk) && /^ip address\b/.test(k)) return i;
      } else {
        if (bk === 'shutdown' && k === 'no shutdown') return i;
        if (bk === 'no shutdown' && k === 'shutdown') return i;
        if (/^ip address\b/.test(bk) && /^ip address\b/.test(k)) return i;
        if (/^description\b/.test(bk) && /^description\b/.test(k)) return i;
        if (/^switchport mode access\b/.test(bk) && /^switchport mode trunk\b/.test(k)) return i;
      }
    }
    return -1;
  }

  function cloneNode(n) {
    return { cmd: n.cmd, key: n.key, children: (n.children || []).map(cloneNode) };
  }

  /** 计算差异：返回结构化 add / remove 记录与双树（正向增量树、回滚树） */
  function diffTrees(desiredRoot, currentRoot, vendor, opts) {
    var managedOnly = !opts || opts.managedOnly !== false;
    var adds = [], removes = [], pendingRestore = [];
    var patchRoot = { children: [] };
    var rollbackRoot = { children: [] };

    function ensureContainer(rootNode, pathCmds) {
      var cur = rootNode;
      for (var i = 0; i < pathCmds.length; i++) {
        var key = normKey(pathCmds[i]);
        var found = findChild(cur, key);
        if (!found) {
          found = { cmd: pathCmds[i], key: key, children: [] };
          cur.children.push(found);
        }
        cur = found;
      }
      return cur;
    }

    function pushUnique(container, node) {
      var nonNeg = node.key.replace(/^!/, '');
      for (var i = 0; i < container.children.length; i++) {
        var k = container.children[i].key.replace(/^!/, '');
        if (k === nonNeg) return;
      }
      container.children.push(node);
    }

    function addRemoval(ctxPath, cNode) {
      var neg = negate(cNode.cmd, vendor);
      if (!neg) return;                       // sysname / hostname 等只能覆盖，不做否定
      removes.push({ context: ctxPath.slice(), cmd: cNode.cmd, negated: neg });
      var container = ensureContainer(patchRoot, ctxPath);
      pushUnique(container, { cmd: neg, key: cmdKey(neg), children: [] });
      // 回滚恢复项稍后统一追加（排在「撤销新增」之后，保证回滚顺序正确）
      pendingRestore.push({ ctxPath: ctxPath.slice(), node: cloneNode(cNode) });
    }

    function walk(dNode, cNode, ctxPath) {
      // 1) 现网有、期望没有 → 先删除（managedOnly 时根级系统配置不动）
      if (!managedOnly || ctxPath.length > 0) {
        cNode.children.forEach(function (c) {
          if (!findChild(dNode, c.key)) addRemoval(ctxPath, c);
        });
      }
      // 2) 期望有、现网没有 → 新增整棵子树（删除在前、新增在后，避免 undo 掉刚加的同名配置）
      dNode.children.forEach(function (d) {
        var c = findChild(cNode, d.key);
        if (c) {
          walk(d, c, ctxPath.concat(d.cmd));
          return;
        }
        adds.push({ context: ctxPath.slice(), cmd: d.cmd });
        var pContainer = ensureContainer(patchRoot, ctxPath);
        pushUnique(pContainer, cloneNode(d));
        // 回滚：对新增子树根节点取否定
        var neg = negate(d.cmd, vendor);
        if (neg) {
          var rbContainer = ensureContainer(rollbackRoot, ctxPath);
          pushUnique(rbContainer, { cmd: neg, key: cmdKey(neg), children: [] });
        }
      });
    }

    walk(desiredRoot, currentRoot, []);
    // 回滚恢复项：追加在每个上下文容器的末尾
    pendingRestore.forEach(function (r) {
      var rbContainer = ensureContainer(rollbackRoot, r.ctxPath);
      pushUnique(rbContainer, r.node);
    });
    return { adds: adds, removes: removes, patchRoot: patchRoot, rollbackRoot: rollbackRoot };
  }

  function header(title) {
    return ['! ══════════════════════════════════════════════',
      '! openshell · ' + title,
      '! 生成时间: ' + new Date().toLocaleString('zh-CN'),
      '! ══════════════════════════════════════════════', ''];
  }

  /** 主入口：diffConfig(desiredText, currentText, vendor, options)
   *  @returns { empty, adds, removes, patchText, rollbackText, remediation, rollback, stats } */
  function diffConfig(desiredText, currentText, vendor, options) {
    var opts = options || {};
    var dRoot = parseTree(desiredText);
    var cRoot = parseTree(currentText);
    var r = diffTrees(dRoot, cRoot, vendor, opts);
    var patchLines = serializeNodes(r.patchRoot.children, 0);
    var rbLines = serializeNodes(r.rollbackRoot.children, 0);
    var empty = r.adds.length === 0 && r.removes.length === 0;
    var body = empty ? ['! 期望配置与现网一致，无需下发（增量 0 行）'] : patchLines;
    var rbBody = empty ? ['! 无变更，无需回滚'] : rbLines;
    return {
      empty: empty,
      adds: r.adds,
      removes: r.removes,
      patchText: (empty ? '' : patchLines.join('\n') + '\n'),
      rollbackText: (rbLines.length ? rbLines.join('\n') + '\n' : ''),
      remediation: header('最小增量配置（remediation.cfg）').concat(body).join('\n') + '\n',
      rollback: header('回滚配置（rollback.cfg）').concat(rbBody).join('\n') + '\n',
      stats: { add: r.adds.length, remove: r.removes.length }
    };
  }

  /** 把增量脚本合并进现网配置树：否定命令删除目标节点，正向命令新增/合并（幂等） */
  function applyPatch(currentText, patchText, vendor) {
    var cRoot = parseTree(currentText);
    var pRoot = parseTree(patchText);

    function merge(cNode, pNodes) {
      pNodes.forEach(function (p) {
        var isNeg = vendorFamily(vendor) === 'vrp' ? /^undo\s+/i.test(p.cmd) : /^no\s+/i.test(p.cmd);
        // 接口开关状态（shutdown / undo shutdown / no shutdown）要先处理：
        // 目标状态的命令行本身可能形如 undo/no 开头，不能当否定命令直接 return
        if (isStateKey(p.key)) {
          var oldIdx = -1;
          for (var i = 0; i < cNode.children.length; i++) {
            if (isStateKey(cNode.children[i].key)) { oldIdx = i; break; }
          }
          if (oldIdx >= 0) {
            if (cNode.children[oldIdx].key === p.key) return;   // 已处于目标状态
            cNode.children.splice(oldIdx, 1);
          }
          cNode.children.push({ cmd: p.cmd, key: p.key, children: [] });
          return;
        }
        if (isNeg) {
          var idx = findNegationTarget(cNode.children, p.cmd, vendor);
          if (idx >= 0) cNode.children.splice(idx, 1);
          return;
        }
        var existing = findChild(cNode, p.key);
        if (!existing) {
          existing = { cmd: p.cmd, key: p.key, children: [] };
          cNode.children.push(existing);
        }
        if (p.children.length) merge(existing, p.children);
      });
    }
    merge(cRoot, pRoot.children);
    return serializeNodes(cRoot.children, 0).join('\n') + '\n';
  }

  /** 幂等校验：下发一次后再次 diff 必须为空 */
  function isIdempotent(desiredText, currentText, vendor, options) {
    var first = diffConfig(desiredText, currentText, vendor, options);
    if (first.empty) return true;
    var merged = applyPatch(currentText, first.patchText, vendor);
    var second = diffConfig(desiredText, merged, vendor, options);
    return second.empty === true;
  }

  return {
    VERSION: VERSION,
    vendorFamily: vendorFamily,
    parseTree: parseTree,
    serializeNodes: serializeNodes,
    negate: negate,
    diffConfig: diffConfig,
    applyPatch: applyPatch,
    isIdempotent: isIdempotent
  };
});
