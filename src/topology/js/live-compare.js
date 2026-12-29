/* ============================================================
   live-compare.js — openshell 「设计 vs 实际」现网比对（clean-room）
   ------------------------------------------------------------
   · 解析 show / display 输出：LLDP / CDP 邻居、IP 接口简表、VLAN
   · 与设计拓扑（SmartConfig.normalize 结果）比对，输出差异清单
   · 纯函数、零外部依赖：浏览器 <script> 挂 window.TopoLive，Node 可 require
   ============================================================ */
(function (root, factory) {
  'use strict';
  var SC = (typeof module === 'object' && module.exports)
    ? require('./smart-config.js')
    : (root && root.SmartConfig);
  var api = factory(SC);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.TopoLive = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (SC) {
  'use strict';

  var VERSION = '1.0.0';

  /* ---------------- 端口/接口名归一化 ---------------- */
  function basePortKey(name) {
    var s = String(name == null ? '' : name).trim().toLowerCase().replace(/\s+/g, '');
    if (!s) return '';
    s = s.replace(/^ten-gigabitethernet/, 'tengigabitethernet')
      .replace(/^xgigabitethernet/, 'tengigabitethernet')
      .replace(/^xge/, 'tengigabitethernet')
      .replace(/^10ge/, 'tengigabitethernet')
      .replace(/^gi(?=\d)/, 'gigabitethernet')
      .replace(/^ge(?=\d)/, 'gigabitethernet')
      .replace(/^g(?=\d+\/)/, 'gigabitethernet')
      .replace(/^fa(?=\d)/, 'fastethernet')
      .replace(/^te(?=\d)/, 'tengigabitethernet')
      .replace(/^vlanif/, 'vlan')
      .replace(/^vlan-interface/, 'vlan')
      .replace(/^vl(?=\d)/, 'vlan')
      .replace(/^eth-trunk/, 'ethtrunk')
      .replace(/^bridge-aggregation/, 'bagg')
      .replace(/^bagg/, 'bagg')
      .replace(/^port-channel/, 'portchannel')
      .replace(/^po(?=\d)/, 'portchannel')
      .replace(/^aggregateport/, 'aggport')
      .replace(/^ap(?=\d)/, 'aggport');
    return s;
  }
  function trailingNumber(key) {
    var m = String(key).match(/(\d+(?:\/\d+)*)$/);
    return m ? m[1] : '';
  }
  function portMatches(a, b) {
    var ka = basePortKey(a), kb = basePortKey(b);
    if (!ka || !kb) return true; // 任一侧无端口信息时不做端口级否定
    if (ka === kb) return true;
    // 设计端口常为纯序号（如 48），现网为接口名（如 GE0/0/48）：按末尾端口号匹配
    if (/^\d+$/.test(ka)) {
      var ma = kb.match(/(\d+)$/);
      return !!ma && String(parseInt(ka, 10)) === ma[1];
    }
    if (/^\d+$/.test(kb)) {
      var mb = ka.match(/(\d+)$/);
      return !!mb && String(parseInt(kb, 10)) === mb[1];
    }
    var ta = trailingNumber(ka), tb = trailingNumber(kb);
    return !!ta && ta === tb;
  }
  function ifaceMatches(a, b) {
    var ka = basePortKey(a), kb = basePortKey(b);
    if (!ka || !kb) return false;
    if (ka === kb) return true;
    // VLAN 接口：Vlanif10 / Vlan-interface 10 / Vlan 10
    var va = ka.match(/^vlan(\d+)$/), vb = kb.match(/^vlan(\d+)$/);
    if (va && vb) return va[1] === vb[1];
    return trailingNumber(ka) === trailingNumber(kb) && ka.replace(/\d+(?:\/\d+)*$/, '') === kb.replace(/\d+(?:\/\d+)*$/, '');
  }
  function nameEq(a, b) {
    return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  }
  function ipEq(a, b) {
    var x = String(a || '').trim(), y = String(b || '').trim();
    if (x.indexOf('/') >= 0) x = x.split('/')[0];
    if (y.indexOf('/') >= 0) y = y.split('/')[0];
    return x === y;
  }
  function isIpv4(s) { return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(String(s || '')); }

  /* ---------------- 文本预处理 ---------------- */
  function toLines(text) {
    return String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
  }
  function splitColumns(line) {
    var trimmed = String(line || '').replace(/\s+$/, '');
    var out = trimmed.split(/\s{2,}/).map(function (s) { return s.trim(); }).filter(function (s) { return s !== ''; });
    return out;
  }

  /* ==========================================================
     1. 邻居（LLDP / CDP）
     ========================================================== */
  function pushNeighbor(list, localPort, neighbor, neighborPort, protocol) {
    if (!localPort || !neighbor) return;
    list.push({
      localPort: String(localPort).trim(),
      neighbor: String(neighbor).trim(),
      neighborPort: String(neighborPort || '').trim(),
      protocol: protocol || 'lldp'
    });
  }

  function parseCiscoDetail(text, protocol, list) {
    toLines(text).forEach(function (ln) {
      var local = ln.match(/^\s*Local Intf:\s*(\S+)/i);
      if (local) {
        var cur = { localPort: local[1], neighbor: '', neighborPort: '' };
        list.push(cur);
        return;
      }
      if (!list.length) return;
      var curObj = list[list.length - 1];
      var sys = ln.match(/^\s*System Name:\s*(.+?)\s*$/i);
      if (sys) { curObj.neighbor = sys[1]; return; }
      var pid = ln.match(/^\s*Port id:\s*(.+?)\s*$/i) || ln.match(/^\s*Port ID:\s*(.+?)\s*$/i);
      if (pid && !curObj.neighborPort) { curObj.neighborPort = pid[1]; }
    });
    list.forEach(function (n) { if (!n.protocol) n.protocol = protocol; });
  }

  function parseHuaweiDetail(text, list) {
    var lines = toLines(text);
    var cur = null;
    lines.forEach(function (ln) {
      var start = ln.match(/^(\S+)\s+has\s+\d+\s+neighbor\(s\)/i);
      if (start) { cur = { localPort: start[1], neighbor: '', neighborPort: '', protocol: 'lldp' }; list.push(cur); return; }
      if (!cur) return;
      var sys = ln.match(/^\s*System name\s*:\s*(.+?)\s*$/i);
      if (sys && !cur.neighbor) cur.neighbor = sys[1];
      var pid = ln.match(/^\s*Port ID\s*:\s*(.+?)\s*$/i);
      if (pid && !cur.neighborPort) cur.neighborPort = pid[1];
    });
  }

  function parseH3cDetail(text, list) {
    var cur = null;
    toLines(text).forEach(function (ln) {
      var start = ln.match(/LLDP neighbor-information of port\s+\d+\s*\[([^\]]+)\]/i);
      if (start) { cur = { localPort: start[1], neighbor: '', neighborPort: '', protocol: 'lldp' }; list.push(cur); return; }
      if (!cur) return;
      var sys = ln.match(/^\s*System name\s*:\s*(.+?)\s*$/i);
      if (sys && !cur.neighbor) cur.neighbor = sys[1];
      var pid = ln.match(/^\s*Port ID\s*:\s*(.+?)\s*$/i);
      if (pid && !cur.neighborPort) cur.neighborPort = pid[1];
    });
  }

  function parseCdpDetail(text, list) {
    var cur = null;
    toLines(text).forEach(function (ln) {
      var dev = ln.match(/^\s*Device ID:\s*(\S+)/i);
      if (dev) {
        cur = { localPort: '', neighbor: dev[1], neighborPort: '', protocol: 'cdp' };
        list.push(cur);
        return;
      }
      if (!cur) return;
      var ifm = ln.match(/^\s*Interface:\s*([^,]+?)(?:,|$)/i);
      if (ifm && !cur.localPort) cur.localPort = ifm[1].trim();
      var pid = ln.match(/Port ID[^:]*:\s*([^\s,]+)/i);
      if (pid && !cur.neighborPort) cur.neighborPort = pid[1];
    });
  }

  /** 表格式输出：按表头列名识别列（华为 brief / H3C list / 思科 brief） */
  function parseNeighborTable(text, list) {
    var lines = toLines(text);
    var headerIdx = -1, cols = null;
    for (var i = 0; i < lines.length; i++) {
      var low = lines[i].toLowerCase();
      var hasLocal = /local\s*(intf|interface|port)/.test(low) || /本地接口/.test(lines[i]);
      var hasNeighbor = /(device\s*id|system\s*name|neighbor\s*(dev(ice)?|system|name|id))/.test(low) || /邻居/.test(lines[i]);
      if (hasLocal && hasNeighbor) {
        headerIdx = i;
        var parts = splitColumns(lines[i]);
        var starts = [];
        var pos = 0;
        parts.forEach(function (p) {
          var at = lines[i].indexOf(p, pos);
          starts.push(at >= 0 ? at : pos);
          pos = (at >= 0 ? at : pos) + p.length;
        });
        cols = { names: parts.map(function (p) { return p.toLowerCase(); }), starts: starts };
        break;
      }
    }
    if (headerIdx < 0) return false;
    function fieldOf(h, patterns) {
      for (var c = 0; c < cols.names.length; c++) {
        for (var p = 0; p < patterns.length; p++) if (patterns[p].test(cols.names[c])) return c;
      }
      return -1;
    }
    var cLocal = fieldOf(null, [/local\s*(intf|interface|port)/, /本地接口/, /本地端口/]);
    var cNeighbor = fieldOf(null, [/device\s*id/, /system\s*name/, /neighbor\s*dev(ice)?/, /neighbor\s*system/, /neighbor\s*name/, /neighbor\s*id/, /邻居/, /^system$/]);
    var cPort = fieldOf(null, [/^port\s*id$/, /neighbor\s*(port|intf|interface)/, /port\s*id/, /port\s*interface/, /^port$/]);
    if (cLocal < 0 || cNeighbor < 0) return false;
    for (var r = headerIdx + 1; r < lines.length; r++) {
      var line = lines[r];
      if (!line.trim()) { if (list.length) break; continue; }
      if (/^\s*[-=]+\s*$/.test(line)) continue;
      if (/^\s*(total|display|show|brief)/i.test(line)) continue;
      var cells = splitColumns(line);
      if (cells.length !== cols.names.length) {
        // 回退：按表头列起始位置切分（设备名/系统名带空格时）
        cells = cols.starts.map(function (from, c) {
          var to = (c + 1 < cols.starts.length) ? cols.starts[c + 1] : line.length;
          return line.slice(from, to).trim();
        });
      }
      var local = cells[cLocal];
      var neighbor = cells[cNeighbor];
      var port = cPort >= 0 ? cells[cPort] : '';
      if (local && neighbor) pushNeighbor(list, local, neighbor, port, 'lldp');
    }
    return true;
  }

  /** 解析邻居输出：自动识别 思科/H3C/华为 的 brief 与 detail 格式 */
  function parseNeighbors(text, vendor) {
    var list = [];
    var s = String(text || '');
    if (!s.trim()) return list;
    if (/^\s*Local Intf:/mi.test(s)) parseCiscoDetail(s, 'lldp', list);
    else if (/has\s+\d+\s+neighbor\(s\)/i.test(s)) parseHuaweiDetail(s, list);
    else if (/LLDP neighbor-information of port/i.test(s)) parseH3cDetail(s, list);
    if (!list.length && /Device ID:/i.test(s)) parseCdpDetail(s, list);
    if (!list.length) parseNeighborTable(s, list);
    if (!list.length && /Device ID/i.test(s) && /Port ID/i.test(s)) parseNeighborTable(s, list);
    return list.filter(function (n) { return n.localPort && n.neighbor; });
  }

  /* ==========================================================
     2. IP 接口简表
     ========================================================== */
  function parseIpBrief(text, vendor) {
    var out = [];
    var lines = toLines(text);
    lines.forEach(function (ln) {
      var line = ln.trim();
      if (!line) return;
      if (/^(interface|display|show)\b/i.test(line)) return;
      if (/^-+\s/.test(line) || /^\[~?/.test(line)) return;
      if (/^IP Address\/Mask/i.test(line) || /^IP-Address/i.test(line)) return;
      if (/^Interface\b/i.test(line)) return;
      // 思科/锐捷：Interface  IP  YES/NO  Method  Status  Protocol
      var c = line.match(/^(\S+)\s+(\d{1,3}(?:\.\d{1,3}){3}|unassigned)\s+(YES|NO)\s+(\S+)\s+(\S+)\s+(\S+)/i);
      if (c) {
        out.push({
          interface: c[1], ip: c[2] === 'unassigned' ? '' : c[2], mask: '',
          status: c[5], protocol: c[6], method: c[4]
        });
        return;
      }
      // 华为/H3C：Interface  IP/Mask  Physical  Protocol（地址带 / 前缀）
      var m = line.match(/^(\S+)\s+(\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2})\s+(\S+)\s+(\S+)/);
      if (m) {
        var sp = m[2].split('/');
        var prefixLen = Number(sp[1]);
        out.push({
          interface: m[1], ip: sp[0],
          mask: (prefixLen >= 0 && prefixLen <= 32) ? SC.prefixToMask(prefixLen) : '',
          status: m[3], protocol: m[4]
        });
        return;
      }
      // 华为/H3C 未分配地址：Interface  unassigned  up/down  up/down
      var u = line.match(/^(\S+)\s+unassigned\s+(\S+)\s+(\S+)/i);
      if (u) {
        out.push({ interface: u[1], ip: '', mask: '', status: u[2], protocol: u[3] });
        return;
      }
      // 华为/H3C 其它形态：Interface  IP  Physical  Protocol（无掩码）
      if (/^(?:vlan|gigabitethernet|ge|gi|eth|xge|10ge|loopback|serial|mgmt)/i.test(line)) {
        var g = line.match(/^(\S+)\s+(\d{1,3}(?:\.\d{1,3}){3})\s+(\S+)\s+(\S+)/);
        if (g) {
          out.push({ interface: g[1], ip: g[2], mask: '', status: g[3], protocol: g[4] });
        }
      }
    });
    return out;
  }

  /* ==========================================================
     3. VLAN
     ========================================================== */
  /** 从单个 token 识别端口名（兼容 UT:GE0/0/1(U) / TG:GE0/0/2(U) / Gi0/1 等形态） */
  function portToken(tok) {
    var s = String(tok == null ? '' : tok).replace(/[;,]+$/, '');
    var m = s.match(/^(?:(?:UT|TG|MP|ST):)?([A-Za-z][A-Za-z0-9\-\/\.]*?)(?:\([UD]\))?$/);
    if (!m) return '';
    var p = m[1];
    if (!/\d/.test(p)) return '';
    var tagged = /^(?:UT|TG|MP|ST):/i.test(s);
    if (!tagged && !/^(ge|gi|fa|te|xe|xge|10ge|xgigabit|eth|ether|gigabit|fast|port|po|ap|agg|bridge|bagg|trunk|vlan|loop|mgmt|me|serial)/i.test(p)) return '';
    return p;
  }

  function extractPorts(str) {
    var ports = [];
    String(str || '').split(/[,\s]+/).forEach(function (tok) {
      var p = portToken(tok);
      if (p) ports.push(p);
    });
    return ports;
  }

  function parseVlanTable(text) {
    var out = [], byId = {};
    function merge(vlan) {
      var id = vlan.id;
      if (byId[id]) {
        byId[id].ports = byId[id].ports.concat(vlan.ports);
        if (!byId[id].name && vlan.name) byId[id].name = vlan.name;
      } else {
        byId[id] = vlan; out.push(vlan);
      }
    }
    toLines(text).forEach(function (ln) {
      var line = ln.replace(/\s+$/, '');
      if (!line.trim()) return;
      var m = line.match(/^(\d{1,4})\s+(\S.*)$/);
      if (!m) return;
      var id = Number(m[1]);
      if (id < 1 || id > 4094) return;
      var rest = m[2];
      var vlan = { id: id, name: '', status: 'active', ports: [] };

      // 华为格式：VID Type Status Property ... MAC-LRN Statistics Description
      if (/^(common|super|trunk|hybrid|qinq)\b/i.test(rest)) {
        var tokens = rest.replace(/\s+/g, ' ').split(' ');
        vlan.status = /enable|active/i.test(tokens[1] || '') ? 'active' : String(tokens[1] || 'active').toLowerCase();
        var tail = [];
        tokens.slice(2).forEach(function (t) {
          var p = portToken(t);
          if (p) vlan.ports.push(p);
          else if (!/^(enable|disable|default|static|active|up|down)$/i.test(t)) tail.push(t);
        });
        if (tail.length) vlan.name = tail[tail.length - 1];
        merge(vlan);
        return;
      }

      // 思科/锐捷格式：VLAN Name  Status  Ports
      var cm = rest.match(/^(.+?)\s{2,}(active|act\/unsup|suspended|shutdown|enable|disable)\s*(.*)$/i) ||
               rest.match(/^(\S+)\s+(active|act\/unsup|suspended|shutdown)\s*(.*)$/i);
      if (cm) {
        vlan.name = cm[1].trim();
        vlan.status = /^(active|enable)$/i.test(cm[2]) ? 'active' : cm[2].toLowerCase();
        vlan.ports = extractPorts(cm[3]);
      } else {
        vlan.name = rest.trim();
      }
      merge(vlan);
    });
    return out;
  }

  function parseVlanH3c(text) {
    var out = [], cur = null;
    toLines(text).forEach(function (ln) {
      var idm = ln.match(/^\s*VLAN ID:\s*(\d+)/i);
      if (idm) {
        cur = { id: Number(idm[1]), name: '', status: 'active', ports: [] };
        out.push(cur);
        return;
      }
      if (!cur) return;
      var desc = ln.match(/^\s*Description:\s*(.+?)\s*$/i);
      if (desc) { cur.name = desc[1]; return; }
      var tp = ln.match(/^\s*(Tagged|Untagged)\s+ports:\s*(.*)$/i);
      if (tp) { cur.ports = cur.ports.concat(extractPorts(tp[2])); return; }
    });
    return out;
  }

  function parseVlan(text) {
    var s = String(text || '');
    if (/^\s*VLAN ID:/mi.test(s)) return parseVlanH3c(s);
    return parseVlanTable(s);
  }

  /* ==========================================================
     4. 设计视图 + 比对
     ========================================================== */
  function buildDesignView(topology, options) {
    var opt = options || {};
    var t = SC.normalize(topology);
    var nameOf = {}, byId = {};
    t.devices.forEach(function (d) { nameOf[d.id] = d.name; byId[d.id] = d; });

    var links = [];
    t.edges.forEach(function (e) {
      var a = nameOf[e.source], b = nameOf[e.target];
      if (!a || !b) return;
      var ed = e.data || {};
      links.push({ a: a, b: b, aPort: e.fromPort || ed.fromPort || '', bPort: e.toPort || ed.toPort || '' });
    });

    var interfaces = [];
    t.devices.forEach(function (d) {
      if (!d.ip) return;
      var name = (String(d.type).indexOf('switch') >= 0 || d.type === 'router' || d.type === 'firewall') ? ('Vlanif ' + (d.vlan || 1)) : 'Mgmt 0';
      interfaces.push({ device: d.name, interface: name, ip: d.ip, mask: d.mask });
      d.customVlans.forEach(function (v) {
        if (v.ip) interfaces.push({ device: d.name, interface: 'Vlanif ' + v.id, ip: v.ip, mask: v.mask || d.mask });
      });
    });

    var vlans = [];
    t.devices.forEach(function (d) {
      var isSw = /switch/.test(d.type);
      var set = {};
      if (d.vlan) set[String(d.vlan)] = 1;
      d.customVlans.forEach(function (v) { if (v.id) set[String(v.id)] = 1; });
      (d.vlansOnDevice || []).forEach(function (v) { set[String(v)] = 1; });
      if (isSw && opt.includeGlobalVlans !== false) {
        (t.allTopologyVlans || []).forEach(function (v) { set[String(v)] = 1; });
      }
      Object.keys(set).forEach(function (id) {
        if (id !== '1' || (opt.includeVlan1 !== false)) vlans.push({ device: d.name, id: Number(id) });
      });
    });

    return { topology: t, links: links, interfaces: interfaces, vlans: vlans };
  }

  /**
   * @param topology 设计拓扑
   * @param live { devices: [{ name, vendor?, lldp?, cdp?, ipBrief?, vlan? }] } 或 { 设备名: {...} }
   */
  function compare(topology, live) {
    var design = buildDesignView(topology);
    var diffs = [];
    function add(severity, code, device, message, extra) {
      var o = { severity: severity, code: code, device: device || '', message: message };
      if (extra) Object.keys(extra).forEach(function (k) { o[k] = extra[k]; });
      diffs.push(o);
    }

    var liveList = [];
    if (Array.isArray(live)) liveList = live;
    else if (live && Array.isArray(live.devices)) liveList = live.devices;
    else if (live && typeof live === 'object') {
      Object.keys(live).forEach(function (k) {
        var v = live[k] || {};
        var o = {}; Object.keys(v).forEach(function (kk) { o[kk] = v[kk]; }); o.name = o.name || k; liveList.push(o);
      });
    }

    var designNames = design.topology.devices.map(function (d) { return d.name; });
    var seenLive = {};

    liveList.forEach(function (dev) {
      var name = String(dev.name || '').trim();
      if (!name) return;
      var designDev = design.topology.devices.filter(function (d) { return nameEq(d.name, name); })[0];
      seenLive[name.toLowerCase()] = 1;
      if (!designDev) {
        add('warning', 'DEVICE_UNKNOWN', name, '现网设备 ' + name + ' 不在设计拓扑中');
        return;
      }
      var dname = designDev.name;

      // LLDP / CDP 邻居
      var neighborText = [dev.lldp, dev.cdp].filter(Boolean).join('\n');
      if (neighborText) {
        var actualNeighbors = parseNeighbors(neighborText, dev.vendor || designDev.vendor);
        var expected = [];
        design.links.forEach(function (l) {
          if (nameEq(l.a, dname)) expected.push({ localPort: l.aPort, neighbor: l.b, neighborPort: l.bPort });
          if (nameEq(l.b, dname)) expected.push({ localPort: l.bPort, neighbor: l.a, neighborPort: l.aPort });
        });
        expected.forEach(function (exp) {
          var hit = actualNeighbors.some(function (act) {
            var sameDev = nameEq(act.neighbor, exp.neighbor);
            var sameLocal = exp.localPort ? portMatches(act.localPort, exp.localPort) : true;
            var samePort = (exp.neighborPort && act.neighborPort) ? portMatches(act.neighborPort, exp.neighborPort) : true;
            return sameDev && (sameLocal || samePort) && (sameLocal || !exp.localPort);
          });
          // 宽松匹配：设备名一致且（本地端口一致或对端端口一致）
          if (!hit) {
            hit = actualNeighbors.some(function (act) {
              if (!nameEq(act.neighbor, exp.neighbor)) return false;
              if (!exp.localPort && !exp.neighborPort) return true;
              var a = exp.localPort ? portMatches(act.localPort, exp.localPort) : false;
              var b = (exp.neighborPort && act.neighborPort) ? portMatches(act.neighborPort, exp.neighborPort) : false;
              return a || b;
            });
          }
          if (!hit) {
            add('warning', 'LLDP_NEIGHBOR_MISSING', dname,
              '设备 ' + dname + ' ' + (exp.localPort ? '端口 ' + exp.localPort + ' ' : '') +
              '设计邻居 ' + exp.neighbor + (exp.neighborPort ? ':' + exp.neighborPort : '') + '，现网未发现',
              { interface: exp.localPort, neighbor: exp.neighbor });
          }
        });
        actualNeighbors.forEach(function (act) {
          var designed = expected.some(function (exp) {
            return nameEq(act.neighbor, exp.neighbor) &&
              (!exp.localPort || portMatches(act.localPort, exp.localPort) ||
                (exp.neighborPort && act.neighborPort && portMatches(act.neighborPort, exp.neighborPort)));
          });
          if (!designed && designNames.some(function (n) { return nameEq(n, act.neighbor); })) {
            add('info', 'LLDP_NEIGHBOR_UNEXPECTED', dname,
              '设备 ' + dname + ' 端口 ' + act.localPort + ' 现网发现设计中不存在的邻居 ' + act.neighbor,
              { interface: act.localPort, neighbor: act.neighbor });
          }
        });
      }

      // IP 接口
      if (dev.ipBrief) {
        var actualIps = parseIpBrief(dev.ipBrief, dev.vendor || designDev.vendor).filter(function (x) { return x.ip; });
        var expectedIfs = design.interfaces.filter(function (i) { return nameEq(i.device, dname); });
        expectedIfs.forEach(function (exp) {
          var hit = actualIps.filter(function (a) { return ifaceMatches(a.interface, exp.interface); })[0];
          if (!hit) {
            add('warning', 'IP_MISSING', dname,
              '设备 ' + dname + ' 接口 ' + exp.interface + ' 设计地址 ' + exp.ip + '，现网未找到该接口地址',
              { interface: exp.interface });
          } else if (!ipEq(hit.ip, exp.ip)) {
            add('error', 'IP_MISMATCH', dname,
              '设备 ' + dname + ' 接口 ' + exp.interface + ' 地址不一致：设计 ' + exp.ip + ' / 现网 ' + hit.ip,
              { interface: exp.interface, expected: exp.ip, actual: hit.ip });
          }
        });
        actualIps.forEach(function (act) {
          var designed = expectedIfs.some(function (exp) { return ifaceMatches(act.interface, exp.interface) && ipEq(act.ip, exp.ip); });
          if (!designed) {
            var known = expectedIfs.some(function (exp) { return ifaceMatches(act.interface, exp.interface); });
            if (!known) {
              add('info', 'IP_UNEXPECTED', dname,
                '设备 ' + dname + ' 接口 ' + act.interface + ' 现网存在设计外地址 ' + act.ip,
                { interface: act.interface, actual: act.ip });
            }
          }
        });
      }

      // VLAN
      if (dev.vlan) {
        var actualVlans = parseVlan(dev.vlan);
        var actualIds = {};
        actualVlans.forEach(function (v) { actualIds[String(v.id)] = 1; });
        var expectedVlans = design.vlans.filter(function (v) { return nameEq(v.device, dname); });
        expectedVlans.forEach(function (exp) {
          if (!actualIds[String(exp.id)]) {
            add('warning', 'VLAN_MISSING', dname,
              '设备 ' + dname + ' 缺少设计中的 VLAN ' + exp.id, { vlan: exp.id });
          }
        });
        actualVlans.forEach(function (act) {
          if (String(act.id) === '1') return;
          var designed = expectedVlans.some(function (exp) { return String(exp.id) === String(act.id); });
          if (!designed) {
            add('info', 'VLAN_UNEXPECTED', dname,
              '设备 ' + dname + ' 现网存在设计外 VLAN ' + act.id + (act.name ? '（' + act.name + '）' : ''),
              { vlan: act.id });
          }
        });
      }
    });

    designNames.forEach(function (dn) {
      if (!seenLive[dn.toLowerCase()]) {
        add('info', 'DEVICE_NO_DATA', dn, '设计设备 ' + dn + ' 没有采集到现网数据（可能未纳入本次采集范围）');
      }
    });

    var summary = { total: diffs.length, error: 0, warning: 0, info: 0, byCode: {} };
    diffs.forEach(function (d) {
      summary[d.severity] = (summary[d.severity] || 0) + 1;
      summary.byCode[d.code] = (summary.byCode[d.code] || 0) + 1;
    });
    return { diffs: diffs, summary: summary, design: design };
  }

  function formatReport(result) {
    var s = result && result.summary ? result.summary : { total: 0, error: 0, warning: 0, info: 0 };
    var lines = [];
    lines.push('openshell · 设计 vs 现网 比对报告');
    lines.push('差异总数: ' + s.total + '（错误 ' + (s.error || 0) + ' / 警告 ' + (s.warning || 0) + ' / 提示 ' + (s.info || 0) + '）');
    lines.push('');
    if (!result.diffs.length) { lines.push('未发现差异。'); return lines.join('\n'); }
    var tag = { error: '[错误]', warning: '[警告]', info: '[提示]' };
    result.diffs.forEach(function (d) {
      lines.push((tag[d.severity] || '[提示]') + ' ' + d.code + ' · ' + d.message);
    });
    return lines.join('\n');
  }

  return {
    VERSION: VERSION,
    basePortKey: basePortKey,
    portMatches: portMatches,
    ifaceMatches: ifaceMatches,
    parseNeighbors: parseNeighbors,
    parseIpBrief: parseIpBrief,
    parseVlan: parseVlan,
    buildDesignView: buildDesignView,
    compare: compare,
    formatReport: formatReport
  };
});
