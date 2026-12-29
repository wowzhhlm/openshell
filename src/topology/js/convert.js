/* ============================================================
   convert.js — openshell 拓扑导入导出（clean-room）
   ------------------------------------------------------------
   · 导入：YAML（netlab 风格子集）/ CSV（设备表 + 链路表）/ JSON
   · 导出：Containerlab .clab.yml / Mermaid / Graphviz DOT / NetBox JSON
   · 纯函数、零外部依赖：浏览器 <script> 挂 window.TopoConvert，Node 可 require
   ============================================================ */
(function (root, factory) {
  'use strict';
  var SC = (typeof module === 'object' && module.exports)
    ? require('./smart-config.js')
    : (root && root.SmartConfig);
  var api = factory(SC);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.TopoConvert = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (SC) {
  'use strict';

  var VERSION = '1.0.0';

  var KNOWN_VENDORS = ['huawei', 'h3c', 'cisco', 'ruijie', 'tplink'];
  var VENDOR_ALIAS = {
    'huawei': 'huawei', '华为': 'huawei',
    'h3c': 'h3c', '新华三': 'h3c', 'hp': 'h3c',
    'cisco': 'cisco', '思科': 'cisco',
    'ruijie': 'ruijie', '锐捷': 'ruijie',
    'tplink': 'tplink', 'tp-link': 'tplink', 'tplink': 'tplink', '普联': 'tplink'
  };
  var TYPE_ALIAS = {
    'router': 'router', '路由': 'router', '路由器': 'router', 'r': 'router',
    'core_switch': 'core_switch', 'core': 'core_switch', 'coreswitch': 'core_switch', '核心': 'core_switch', '核心交换机': 'core_switch',
    'agg_switch': 'agg_switch', 'agg': 'agg_switch', 'aggregation': 'agg_switch', '汇聚': 'agg_switch', '汇聚交换机': 'agg_switch',
    'acc_switch': 'acc_switch', 'acc': 'acc_switch', 'access': 'acc_switch', '接入': 'acc_switch', '接入交换机': 'acc_switch',
    'firewall': 'firewall', 'fw': 'firewall', '防火墙': 'firewall', '防火墙设备': 'firewall',
    'dumb_switch': 'dumb_switch', 'dumb': 'dumb_switch', 'dumbswitch': 'dumb_switch', 'unmanaged': 'dumb_switch',
    '傻瓜交换机': 'dumb_switch', '傻瓜': 'dumb_switch', '非网管交换机': 'dumb_switch', '非网管': 'dumb_switch',
    'switch': 'switch', '交换机': 'switch', 'sw': 'switch', 'l2': 'acc_switch', 'l3': 'core_switch', 'l3switch': 'core_switch',
    'pc': 'pc', 'host': 'pc', '终端': 'pc', '主机': 'pc',
    'server': 'server', '服务器': 'server',
    'camera': 'camera', 'ipc': 'camera', '摄像头': 'camera', '摄像机': 'camera',
    'nvr': 'nvr', '录像机': 'nvr'
  };

  function vendorOf(v) {
    if (!v) return '';
    var k = String(v).trim().toLowerCase();
    return VENDOR_ALIAS[k] || '';
  }
  function typeOf(v, fallback) {
    if (!v) return fallback || 'pc';
    var k = String(v).trim().toLowerCase();
    return TYPE_ALIAS[k] || fallback || 'pc';
  }

  /* ==========================================================
     1. YAML 子集解析器（缩进块 / 序列 / 内联 [..] {..} / 标量）
     ========================================================== */
  function stripYamlComment(line) {
    var inS = false, inD = false;
    for (var i = 0; i < line.length; i++) {
      var c = line[i];
      if (c === "'" && !inD) inS = !inS;
      else if (c === '"' && !inS) inD = !inD;
      else if (c === '#' && !inS && !inD && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
    }
    return line;
  }

  function splitTopLevel(s, sep) {
    var out = [], cur = '', inS = false, inD = false, depth = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (c === "'" && !inD) inS = !inS;
      else if (c === '"' && !inS) inD = !inD;
      if (!inS && !inD) {
        if (c === '[' || c === '{') depth++;
        else if (c === ']' || c === '}') depth--;
        else if (c === sep && depth === 0) { out.push(cur); cur = ''; continue; }
      }
      cur += c;
    }
    if (cur.trim() !== '' || out.length) out.push(cur);
    return out;
  }

  function splitKeyVal(s) {
    var inS = false, inD = false, depth = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (c === "'" && !inD) inS = !inS;
      else if (c === '"' && !inS) inD = !inD;
      else if (!inS && !inD) {
        if (c === '[' || c === '{') depth++;
        else if (c === ']' || c === '}') depth--;
        else if (c === ':' && depth === 0 && (i === s.length - 1 || s[i + 1] === ' ' || s[i + 1] === '\t')) {
          return { key: unquote(s.slice(0, i).trim()), val: s.slice(i + 1).trim() };
        }
      }
    }
    return null;
  }

  function unquote(s) {
    if (s.length >= 2 && ((s[0] === "'" && s[s.length - 1] === "'") || (s[0] === '"' && s[s.length - 1] === '"'))) {
      return s.slice(1, -1).replace(/\\(["'\\nrt])/g, function (m, ch) {
        return ch === 'n' ? '\n' : ch === 't' ? '\t' : ch === 'r' ? '\r' : ch;
      });
    }
    return s;
  }

  function parseScalar(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (s === '') return '';
    if (s[0] === '[' && s[s.length - 1] === ']') {
      var inner = s.slice(1, -1).trim();
      if (!inner) return [];
      return splitTopLevel(inner, ',').map(function (x) { return parseScalar(x); });
    }
    if (s[0] === '{' && s[s.length - 1] === '}') {
      var body = s.slice(1, -1).trim();
      var obj = {};
      if (!body) return obj;
      splitTopLevel(body, ',').forEach(function (part) {
        var kv = splitKeyVal(part.trim());
        if (kv) obj[kv.key] = parseScalar(kv.val);
      });
      return obj;
    }
    if ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'")) return unquote(s);
    if (/^(true|yes|on)$/i.test(s)) return true;
    if (/^(false|no|off)$/i.test(s)) return false;
    if (/^(null|~)$/i.test(s)) return null;
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
    return s;
  }

  function parseBlock(lines, i, indent) {
    if (i >= lines.length) return { value: null, next: i };
    if (/^-(\s|$)/.test(lines[i].content)) return parseSeq(lines, i, indent);
    return parseMap(lines, i, indent);
  }

  function parseSeq(lines, i, indent) {
    var arr = [];
    while (i < lines.length && lines[i].indent === indent && /^-(\s|$)/.test(lines[i].content)) {
      var rest = lines[i].content.slice(1).trim();
      if (rest === '') {
        i++;
        if (i < lines.length && lines[i].indent > indent) {
          var r0 = parseBlock(lines, i, lines[i].indent);
          arr.push(r0.value); i = r0.next;
        } else arr.push(null);
        continue;
      }
      var sub = [{ indent: indent + 2, content: rest }];
      var j = i + 1;
      while (j < lines.length && lines[j].indent > indent) { sub.push(lines[j]); j++; }
      if (splitKeyVal(rest)) {
        var r = parseBlock(sub, 0, indent + 2);
        arr.push(r.value);
      } else {
        arr.push(parseScalar(rest));
      }
      i = j;
    }
    return { value: arr, next: i };
  }

  function parseMap(lines, i, indent) {
    var obj = {};
    while (i < lines.length && lines[i].indent === indent && !/^-(\s|$)/.test(lines[i].content)) {
      var kv = splitKeyVal(lines[i].content);
      if (!kv) { i++; continue; }
      i++;
      if (kv.val === '') {
        if (i < lines.length && lines[i].indent > indent) {
          var r = parseBlock(lines, i, lines[i].indent);
          obj[kv.key] = r.value; i = r.next;
        } else if (i < lines.length && lines[i].indent === indent && /^-(\s|$)/.test(lines[i].content)) {
          var r2 = parseSeq(lines, i, indent);
          obj[kv.key] = r2.value; i = r2.next;
        } else obj[kv.key] = null;
      } else {
        obj[kv.key] = parseScalar(kv.val);
      }
    }
    return { value: obj, next: i };
  }

  function parseYaml(text) {
    var raw = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    var lines = [];
    raw.forEach(function (ln) {
      var clean = stripYamlComment(ln).replace(/\t/g, '    ').replace(/\s+$/g, '');
      if (clean.trim() === '') return;
      if (/^(---|\.\.\.)\s*$/.test(clean.trim())) return;
      var m = clean.match(/^(\s*)/);
      lines.push({ indent: m[1].length, content: clean.trim() });
    });
    if (!lines.length) return {};
    var first = lines[0].indent;
    return parseBlock(lines, 0, first).value;
  }

  /* ==========================================================
     2. CSV 解析
     ========================================================== */
  function parseCsvRows(text) {
    var s = String(text == null ? '' : text).replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
    var delim = (s.indexOf('\t') >= 0 && s.indexOf(',') < 0) ? '\t' : ',';
    var rows = [], row = [], cur = '', inQ = false;
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (inQ) {
        if (c === '"') {
          if (s[i + 1] === '"') { cur += '"'; i++; } else inQ = false;
        } else cur += c;
      } else if (c === '"') inQ = true;
      else if (c === delim) { row.push(cur.trim()); cur = ''; }
      else if (c === '\n') { row.push(cur.trim()); cur = ''; if (row.some(function (x) { return x !== ''; })) rows.push(row); row = []; }
      else cur += c;
    }
    row.push(cur.trim());
    if (row.some(function (x) { return x !== ''; })) rows.push(row);
    return rows;
  }

  var DEV_HEADERS = {
    name: ['name', '名称', '设备', '设备名', '设备名称', 'device', 'hostname', '主机名'],
    type: ['type', '类型', '设备类型'],
    vendor: ['vendor', '厂商', '品牌'],
    ip: ['ip', '管理ip', 'ip地址', 'ip address', 'mgmtip', 'managementip'],
    mask: ['mask', '掩码', '子网掩码', 'netmask'],
    gateway: ['gateway', '网关'],
    vlan: ['vlan', '管理vlan', 'mgmtvlan'],
    switchLayer: ['switchlayer', '层级', '层次', '交换机层级', 'layer'],
    ports: ['ports', '端口数', '端口数量', 'portcount'],
    loopback: ['loopback', '环回地址'],
    snmpCommunity: ['snmpcommunity', 'snmp团体名', '团体名', 'snmp', 'community'],
    adminUser: ['adminuser', '管理员', '管理员账号', '用户名', 'username'],
    adminPassword: ['adminpassword', '管理员密码', '密码', 'password'],
    ntpServer: ['ntpserver', 'ntp服务器', 'ntp'],
    logHost: ['loghost', '日志主机', '日志服务器', 'syslog'],
    routerId: ['routerid', 'router-id', 'ospf routerid'],
    dhcpRelayServer: ['dhcprelayserver', 'dhcp中继服务器', 'dhcp中继'],
    features: ['features', '特性', '功能', 'feature']
  };
  var LINK_HEADERS = {
    source: ['source', '本端设备', '源设备', '设备a', 'a', 'from', '起点', '本端'],
    target: ['target', '对端设备', '目标设备', '设备b', 'b', 'to', '终点', '对端'],
    sourcePort: ['sourceport', '本端端口', '源端口', 'a端口', 'fromport', 'aport', 'porta'],
    targetPort: ['targetport', '对端端口', '目标端口', 'b端口', 'toport', 'bport', 'portb'],
    type: ['type', '类型', '链路类型', 'linktype']
  };

  function mapHeaders(headerRow, dict) {
    var map = {};
    headerRow.forEach(function (h, idx) {
      var k = String(h || '').trim().toLowerCase().replace(/\s+/g, '');
      Object.keys(dict).forEach(function (field) {
        if (map[field] != null) return;
        if (dict[field].indexOf(k) >= 0) map[field] = idx;
      });
    });
    return map;
  }

  function detectCsvKind(text) {
    var rows = parseCsvRows(text);
    if (!rows.length) return null;
    var h = rows[0].map(function (x) { return String(x || '').trim().toLowerCase().replace(/\s+/g, ''); });
    var linkHit = h.some(function (x) { return LINK_HEADERS.source.indexOf(x) >= 0 || LINK_HEADERS.target.indexOf(x) >= 0; });
    if (linkHit) return 'links';
    var devHit = h.some(function (x) { return DEV_HEADERS.name.indexOf(x) >= 0; });
    if (devHit) return 'devices';
    return null;
  }

  function splitIpMask(v) {
    var s = String(v || '').trim();
    var m = s.match(/^(\d{1,3}(?:\.\d{1,3}){3})\s*\/\s*(\d{1,2})$/);
    if (m) {
      var p = Number(m[2]);
      if (p >= 0 && p <= 32) {
        var n = p === 0 ? 0 : ((0xFFFFFFFF << (32 - p)) >>> 0);
        var mask = [24, 16, 8, 0].map(function (sh) { return (n >>> sh) & 255; }).join('.');
        return { ip: m[1], mask: mask };
      }
    }
    return { ip: s, mask: '' };
  }

  function parseFeaturesCell(v) {
    var out = {};
    String(v || '').split(/[;|+,\s]+/).forEach(function (k) {
      k = k.trim();
      if (k) out[k] = true;
    });
    return out;
  }

  function importCsvDevices(text) {
    var rows = parseCsvRows(text);
    if (rows.length < 2) return [];
    var map = mapHeaders(rows[0], DEV_HEADERS);
    if (map.name == null) return [];
    return rows.slice(1).map(function (r, i) {
      var d = { id: 'n' + (i + 1), name: r[map.name] || ('设备' + (i + 1)) };
      if (map.type != null && r[map.type]) d.type = typeOf(r[map.type]);
      if (map.vendor != null && r[map.vendor]) d.vendor = vendorOf(r[map.vendor]) || r[map.vendor];
      if (map.ip != null && r[map.ip]) {
        var im = splitIpMask(r[map.ip]);
        d.ip = im.ip;
        if (im.mask) d.mask = im.mask;
      }
      if (map.mask != null && r[map.mask]) d.mask = r[map.mask];
      if (map.gateway != null) d.gateway = r[map.gateway] || '';
      if (map.vlan != null) d.vlan = r[map.vlan] || '';
      if (map.switchLayer != null && r[map.switchLayer]) d.switchLayer = /l3|三/i.test(r[map.switchLayer]) ? 'l3' : 'l2';
      if (map.ports != null && r[map.ports]) d.ports = Number(r[map.ports]) || 0;
      if (map.loopback != null) d.loopback = r[map.loopback] || '';
      if (map.snmpCommunity != null) d.snmpCommunity = r[map.snmpCommunity] || '';
      if (map.adminUser != null) d.adminUser = r[map.adminUser] || '';
      if (map.adminPassword != null) d.adminPassword = r[map.adminPassword] || '';
      if (map.ntpServer != null) d.ntpServer = r[map.ntpServer] || '';
      if (map.logHost != null) d.logHost = r[map.logHost] || '';
      if (map.routerId != null) d.routerId = r[map.routerId] || '';
      if (map.dhcpRelayServer != null) d.dhcpRelayServer = r[map.dhcpRelayServer] || '';
      if (map.features != null && r[map.features]) d.features = parseFeaturesCell(r[map.features]);
      if (!d.type) {
        d.type = (d.vendor && !d.ip) ? 'acc_switch' : (d.vendor ? 'router' : 'pc');
      }
      return d;
    });
  }

  function importCsvLinks(text) {
    var rows = parseCsvRows(text);
    if (rows.length < 2) return [];
    var map = mapHeaders(rows[0], LINK_HEADERS);
    if (map.source == null || map.target == null) return [];
    var out = [];
    rows.slice(1).forEach(function (r, i) {
      var s = r[map.source], t = r[map.target];
      if (!s || !t) return;
      // 保留设备名，统一由 importCsv 按 nameToId 映射；未声明的设备再自动补节点
      out.push({
        source: s,
        target: t,
        fromPort: map.sourcePort != null ? (r[map.sourcePort] || '') : '',
        toPort: map.targetPort != null ? (r[map.targetPort] || '') : '',
        linkType: map.type != null && r[map.type] ? r[map.type] : 'copper'
      });
    });
    return out;
  }

  /** 导入 CSV：单个字符串（按表头自动识别设备表/链路表，可含多段以空行分隔）或字符串数组 */
  function importCsv(input) {
    var texts = Array.isArray(input) ? input : String(input || '').split(/\n\s*\n/).filter(function (s) { return s.trim(); });
    var devices = [], edges = [];
    texts.forEach(function (txt) {
      var kind = detectCsvKind(txt);
      if (kind === 'devices') devices = devices.concat(importCsvDevices(txt));
    });
    var nameToId = {};
    devices.forEach(function (d) { nameToId[d.name] = d.id; });
    texts.forEach(function (txt) {
      if (detectCsvKind(txt) === 'links') edges = edges.concat(importCsvLinks(txt));
    });
    // 部分链路指向表中未声明的设备：自动补设备节点
    edges = edges.map(function (e) {
      var src = nameToId[e.source] || e.source, tgt = nameToId[e.target] || e.target;
      [e.source, e.target].forEach(function (nm) {
        if (nameToId[nm] == null) {
          var id = 'n' + (devices.length + 1);
          devices.push({ id: id, name: nm, type: 'acc_switch', vendor: '' });
          nameToId[nm] = id;
        }
      });
      return {
        source: nameToId[e.source] || src, target: nameToId[e.target] || tgt,
        fromPort: e.fromPort, toPort: e.toPort, linkType: e.linkType
      };
    });
    return { schemaVersion: 2, devices: devices, edges: edges, allTopologyVlans: [] };
  }

  /* ==========================================================
     3. YAML 导入（netlab 风格子集）
     ========================================================== */
  function importYaml(text) {
    var doc = parseYaml(text) || {};
    var nodesRaw = doc.nodes || doc.devices || {};
    var nodeList = [];
    if (Array.isArray(nodesRaw)) {
      nodesRaw.forEach(function (n, i) {
        if (!n) return;
        var cp = {}; Object.keys(n).forEach(function (k) { cp[k] = n[k]; });
        cp.name = cp.name || cp.id || ('设备' + (i + 1));
        nodeList.push(cp);
      });
    } else {
      Object.keys(nodesRaw).forEach(function (k) {
        var v = nodesRaw[k] || {};
        var cp = { name: k };
        if (typeof v === 'string') { cp.vendor = v; } else if (v && typeof v === 'object') { Object.keys(v).forEach(function (kk) { cp[kk] = v[kk]; }); }
        nodeList.push(cp);
      });
    }

    // 顶层 vlans 定义：name → {id, prefix} 或 "10.10.9.0/24"
    var vlanDefs = {};
    var vlansRaw = doc.vlans || {};
    function addVlanDef(name, v) {
      var id = '', prefix = '';
      if (v && typeof v === 'object') {
        id = String(v.id != null ? v.id : (v.vid != null ? v.vid : ''));
        prefix = String(v.prefix || v.subnet || '');
        if (!name) name = v.name || ('VLAN' + id);
      } else if (typeof v === 'string') prefix = v;
      if (!id && prefix) {
        var pm = prefix.match(/\/(\d+)$/);
        if (pm) id = String(pm[1]);
      }
      if (id) vlanDefs[String(id)] = { id: String(id), name: name || ('VLAN' + id), prefix: prefix };
    }
    if (Array.isArray(vlansRaw)) {
      vlansRaw.forEach(function (v) { if (v) addVlanDef(v.name, v); });
    } else if (vlansRaw && typeof vlansRaw === 'object') {
      Object.keys(vlansRaw).forEach(function (k) { addVlanDef(k, vlansRaw[k]); });
    }

    var devices = [];
    var nameToId = {};
    nodeList.forEach(function (n, i) {
      var id = 'n' + (i + 1);
      nameToId[n.name] = id;
      var vendor = vendorOf(n.vendor || n.device) || (n.vendor ? String(n.vendor) : '');
      var roleHint = n.role || n.type || '';
      var type;
      if (roleHint && TYPE_ALIAS[String(roleHint).toLowerCase()]) type = typeOf(roleHint);
      else if (Array.isArray(n.module) && n.module.some(function (m) { return /vlan|switch|svi/i.test(String(m)); })) type = 'acc_switch';
      else if (vendor && n.ip) type = 'router';
      else if (vendor) type = 'acc_switch';
      else type = 'pc';
      var im = splitIpMask(n.ip || '');
      var d = {
        id: id, name: n.name, type: type, vendor: vendor,
        ip: im.ip || '', mask: n.mask || im.mask || '255.255.255.0',
        gateway: n.gateway || '', vlan: n.vlan != null ? String(n.vlan) : '',
        switchLayer: (n.switchLayer || (type === 'core_switch' ? 'l3' : 'l2')),
        ports: n.ports != null ? Number(n.ports) : 0,
        loopback: n.loopback || '',
        snmpCommunity: n.snmpCommunity || '', adminUser: n.adminUser || '',
        adminPassword: n.adminPassword || '', ntpServer: n.ntpServer || '',
        logHost: n.logHost || '', routerId: n.routerId || '',
        dhcpRelayServer: n.dhcpRelayServer || '',
        customVlans: [],
        features: {}
      };
      if (Array.isArray(n.features)) {
        d.features = {};
        n.features.forEach(function (f) { d.features[String(f)] = true; });
      } else if (n.features && typeof n.features === 'object') d.features = n.features;
      // 节点自带的 vlan 定义（id + prefix）
      var nodeVlans = n.vlans || n.customVlans || [];
      var vlanRefs = Array.isArray(nodeVlans) ? nodeVlans : [];
      vlanRefs.forEach(function (v, vi) {
        if (v == null) return;
        if (typeof v === 'string' || typeof v === 'number') {
          var def = vlanDefs[String(v)];
          if (def && def.prefix) {
            var netp = splitIpMask(def.prefix);
            var net = SC.networkOf(netp.ip, netp.mask);
            d.customVlans.push({
              id: String(v), name: def.name,
              ip: net ? SC.intToIp(SC.ipToInt(net) + 1) : '', mask: netp.mask
            });
          } else {
            d.customVlans.push({ id: String(v), name: '', ip: '', mask: '255.255.255.0' });
          }
        } else if (v && typeof v === 'object') {
          var vid = String(v.id != null ? v.id : (v.vid != null ? v.vid : (vi + 1)));
          var pre = String(v.prefix || v.subnet || '');
          var ip2 = v.ip || '', mask2 = v.mask || '';
          if (pre && !ip2) {
            var pp = splitIpMask(pre);
            var n2 = SC.networkOf(pp.ip, pp.mask);
            ip2 = n2 ? SC.intToIp(SC.ipToInt(n2) + 1) : '';
            mask2 = pp.mask;
          }
          d.customVlans.push({ id: vid, name: v.name || '', ip: ip2, mask: mask2 || '255.255.255.0' });
        }
      });
      devices.push(d);
    });

    // allTopologyVlans：节点 vlan + 顶层 vlans
    var allV = {};
    devices.forEach(function (d) {
      if (d.vlan) allV[d.vlan] = 1;
      d.customVlans.forEach(function (v) { if (v.id) allV[v.id] = 1; });
    });
    Object.keys(vlanDefs).forEach(function (id) { allV[id] = 1; });

    var linksRaw = doc.links || [];
    var edges = [];
    function parseEnd(e) {
      if (e == null) return null;
      if (typeof e === 'string') {
        // "R1:eth1"
        var m = e.match(/^([^:]+):(\S+)$/);
        if (m && nameToId[m[1]] != null) return { name: m[1], port: m[2] };
        return nameToId[e] != null ? { name: e, port: '' } : null;
      }
      if (Array.isArray(e)) return { name: e[0], port: e[1] || '' };
      if (typeof e === 'object') {
        if (e.node && nameToId[e.node] != null) return { name: e.node, port: e.ifname || e.port || '' };
        var keys = Object.keys(e);
        if (keys.length === 1 && nameToId[keys[0]] != null) {
          var v = e[keys[0]];
          var port = (v && typeof v === 'object') ? (v.ifname || v.port || '') : (typeof v === 'string' ? v : '');
          return { name: keys[0], port: port };
        }
        // {a: {...}, b: {...}} 形式由上层处理
      }
      return null;
    }
    function parseLinkItem(l) {
      var ends = [];
      if (Array.isArray(l)) {
        ends = l.slice(0, 2).map(parseEnd);
      } else if (l && typeof l === 'object') {
        if (l.a && l.b) {
          var ea = parseEnd(l.a), eb = parseEnd(l.b);
          if (!ea && l.a.node) ea = { name: l.a.node, port: l.a.ifname || l.a.port || '' };
          if (!eb && l.b.node) eb = { name: l.b.node, port: l.b.ifname || l.b.port || '' };
          ends = [ea, eb];
        } else {
          var ks = Object.keys(l);
          if (ks.length >= 2) {
            ends = ks.slice(0, 2).map(function (k) {
              var v = l[k];
              var pt = (v && typeof v === 'object') ? (v.ifname || v.port || '') : (typeof v === 'string' ? v : '');
              return { name: k, port: pt };
            });
          }
        }
      }
      if (ends[0] && ends[1] && ends[0].name && ends[1].name) {
        edges.push({
          source: nameToId[ends[0].name] || ends[0].name,
          target: nameToId[ends[1].name] || ends[1].name,
          fromPort: ends[0].port || '', toPort: ends[1].port || '', linkType: 'copper'
        });
      }
    }
    linksRaw.forEach(parseLinkItem);

    return {
      schemaVersion: 2,
      devices: devices, edges: edges,
      allTopologyVlans: Object.keys(allV).sort(function (a, b) { return Number(a) - Number(b); })
    };
  }

  /** 自动识别导入：JSON（v1/v2 模型）→ YAML → CSV */
  function importAuto(text) {
    var s = String(text || '').replace(/^\uFEFF/, '').trim();
    if (!s) return SC.normalize(null);
    if (s[0] === '{') {
      try {
        var obj = JSON.parse(s);
        if (obj && Number(obj.schemaVersion) === 2 && Array.isArray(obj.devices) && obj.interfaces) {
          return { schemaVersion: 2, devices: obj.devices, links: obj.links, edges: obj.links, allTopologyVlans: obj.allTopologyVlans || [], _modelV2: obj };
        }
        return SC.normalize(obj);
      } catch (e) { /* 继续尝试其他格式 */ }
    }
    if (/^(nodes|devices|links|vlans)\s*:/m.test(s) && /:\s*$/m.test(s)) return SC.normalize(importYaml(s));
    var csvKind = detectCsvKind(s);
    if (csvKind) return SC.normalize(importCsv(s));
    // 最后尝试 YAML（单层键值结构）
    try {
      var y = parseYaml(s);
      if (y && typeof y === 'object' && (y.nodes || y.devices || y.links)) return SC.normalize(importYaml(s));
    } catch (e2) { /* ignore */ }
    throw new Error('无法识别的拓扑文件格式（支持 YAML / CSV / JSON）');
  }

  /* ==========================================================
     4. 导出：Containerlab / Mermaid / Graphviz DOT / NetBox JSON
     ========================================================== */
  function clabSafe(name, used) {
    var base = String(name || 'node').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'node';
    if (/^[0-9]/.test(base)) base = 'n-' + base;
    var out = base, n = 2;
    while (used[out]) out = base + '-' + (n++);
    used[out] = 1;
    return out;
  }

  function ethName(port, fallbackIdx) {
    if (!port) return 'eth' + fallbackIdx;
    var m = String(port).match(/(\d+)$/);
    return m ? 'eth' + (Number(m[1]) || fallbackIdx) : 'eth' + fallbackIdx;
  }

  function exportClabYml(topology) {
    var t = SC.normalize(topology);
    var used = {}, idToName = {};
    t.devices.forEach(function (d) { idToName[d.id] = clabSafe(d.name, used); });
    var lines = [];
    lines.push('name: openshell');
    lines.push('prefix: ""');
    lines.push('mgmt:');
    lines.push('  network: clab');
    lines.push('  ipv4-subnet: 172.20.20.0/24');
    lines.push('topology:');
    lines.push('  nodes:');
    t.devices.forEach(function (d) {
      var n = idToName[d.id];
      lines.push('    ' + n + ':');
      lines.push('      kind: linux');
      lines.push('      image: openshell/node:latest');
      lines.push('      labels:');
      lines.push('        openshell.vendor: "' + (d.vendor || '') + '"');
      lines.push('        openshell.type: "' + d.type + '"');
      lines.push('        openshell.name: ' + JSON.stringify(d.name));
    });
    lines.push('  links:');
    var idx = 0;
    t.edges.forEach(function (e) {
      var a = idToName[e.source], b = idToName[e.target];
      if (!a || !b) return;
      idx++;
      lines.push('    - endpoints: ["' + a + ':' + ethName(e.fromPort, idx) + '", "' + b + ':' + ethName(e.toPort, idx) + '"]');
    });
    return lines.join('\n') + '\n';
  }

  function mermaidId(name, used) {
    var base = 'n_' + String(name || 'x').replace(/[^0-9A-Za-z_\u4e00-\u9fa5]+/g, '_');
    var out = base, n = 2;
    while (used[out]) out = base + '_' + (n++);
    used[out] = 1;
    return out;
  }

  function exportMermaid(topology) {
    var t = SC.normalize(topology);
    var used = {}, idToM = {};
    var lines = ['flowchart TD'];
    var classes = {};
    t.devices.forEach(function (d) {
      var mid = mermaidId(d.name, used);
      idToM[d.id] = mid;
      classes[d.type] = 1;
      var label = String(d.name).replace(/"/g, '&quot;') +
        '<br/>' + d.type + (d.vendor ? ' · ' + d.vendor : '');
      lines.push('  ' + mid + '["' + label + '"]');
    });
    t.edges.forEach(function (e) {
      var a = idToM[e.source], b = idToM[e.target];
      if (!a || !b) return;
      var lbl = [e.fromPort, e.toPort].filter(Boolean).join(' ↔ ');
      if (lbl) lines.push('  ' + a + ' ---|"' + String(lbl).replace(/"/g, "'") + '"| ' + b);
      else lines.push('  ' + a + ' --- ' + b);
    });
    return lines.join('\n') + '\n';
  }

  function dotEscape(s) { return String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n'); }

  function exportDot(topology) {
    var t = SC.normalize(topology);
    var lines = [];
    lines.push('graph openshell_topology {');
    lines.push('  graph [rankdir=TB, overlap=false, splines=true, fontname="Microsoft YaHei", bgcolor="transparent"];');
    lines.push('  node [shape=box, style="rounded,filled", fillcolor="#ffffff", color="#94a3b8", fontname="Microsoft YaHei", fontsize=11];');
    lines.push('  edge [fontname="Microsoft YaHei", fontsize=9, color="#94a3b8"];');
    var byId = {};
    t.devices.forEach(function (d) { byId[d.id] = d; });
    t.devices.forEach(function (d) {
      var shape = (d.type === 'router') ? 'ellipse' : (/switch/.test(d.type) ? 'box' : 'box');
      var shapeAttr = (shape === 'ellipse')
        ? 'shape=ellipse,fillcolor="#e0f2fe"'
        : (d.type === 'core_switch' ? 'fillcolor="#dbeafe"' : (/switch/.test(d.type) ? 'fillcolor="#f1f5f9"' : 'fillcolor="#ffffff",style="rounded,filled",shape=box'));
      var lbl = d.name + '\\n' + d.type + (d.vendor ? ' · ' + d.vendor : '') + (d.ip ? '\\n' + d.ip : '');
      lines.push('  "' + dotEscape(d.id) + '" [label="' + lbl + '", ' + shapeAttr + '];');
    });
    t.edges.forEach(function (e) {
      if (!byId[e.source] || !byId[e.target]) return;
      var lbl = [e.fromPort, e.toPort].filter(Boolean).join(' ↔ ');
      lines.push('  "' + dotEscape(e.source) + '" -- "' + dotEscape(e.target) + '"' + (lbl ? ' [label="' + dotEscape(lbl) + '"]' : '') + ';');
    });
    lines.push('}');
    return lines.join('\n') + '\n';
  }

  function netboxJson(topology) {
    var t = SC.normalize(topology);
    var vendors = {}, roles = {};
    var out = {
      'dcim.site': [{ name: 'openshell', slug: 'openshell', status: 'active' }],
      'dcim.manufacturer': [],
      'dcim.devicetype': [],
      'dcim.devicerole': [],
      'dcim.device': [],
      'dcim.interface': [],
      'dcim.cable': [],
      'ipam.vlan': [],
      'ipam.prefix': [],
      'ipam.ipaddress': []
    };
    t.devices.forEach(function (d) {
      var v = d.vendor || d.type;
      if (!vendors[v]) {
        vendors[v] = 1;
        out['dcim.manufacturer'].push({ name: v, slug: String(v).toLowerCase() });
        out['dcim.devicetype'].push({
          manufacturer: { name: v }, model: v, slug: String(v).toLowerCase(), u_height: /router|switch/.test(d.type) ? 1 : 1
        });
      }
      if (!roles[d.type]) {
        roles[d.type] = 1;
        out['dcim.devicerole'].push({ name: d.type, slug: String(d.type).replace(/_/g, '-') });
      }
      out['dcim.device'].push({
        name: d.name,
        device_type: { model: v, manufacturer: { name: v } },
        role: { name: d.type },
        site: { name: 'openshell' },
        status: 'active',
        custom_fields: {
          openshell_vendor: d.vendor || '', openshell_type: d.type,
          management_ip: d.ip || '', management_vlan: d.vlan || ''
        }
      });
      if (d.ip) {
        out['ipam.ipaddress'].push({
          address: d.ip + '/' + SC.maskToPrefix(d.mask || '255.255.255.0'),
          device: { name: d.name }, interface: { name: 'Vlanif ' + (d.vlan || 1) },
          status: 'active'
        });
      }
      if (d.vlan) {
        if (!out['ipam.vlan'].some(function (x) { return String(x.vid) === String(d.vlan); })) {
          out['ipam.vlan'].push({ vid: Number(d.vlan), name: 'VLAN' + d.vlan, status: 'active' });
        }
      }
      d.customVlans.forEach(function (cv) {
        if (!cv.id) return;
        if (!out['ipam.vlan'].some(function (x) { return String(x.vid) === String(cv.id); })) {
          out['ipam.vlan'].push({ vid: Number(cv.id), name: cv.name || ('VLAN' + cv.id), status: 'active' });
        }
        if (cv.ip) {
          var net = SC.networkOf(cv.ip, cv.mask || '255.255.255.0');
          if (net) {
            var pfx = net + '/' + SC.maskToPrefix(cv.mask || '255.255.255.0');
            if (!out['ipam.prefix'].some(function (x) { return x.prefix === pfx; })) {
              out['ipam.prefix'].push({ prefix: pfx, vlan: { vid: Number(cv.id) }, status: 'active' });
            }
          }
          out['ipam.ipaddress'].push({
            address: cv.ip + '/' + SC.maskToPrefix(cv.mask || '255.255.255.0'),
            device: { name: d.name }, interface: { name: 'Vlanif ' + cv.id }, status: 'active'
          });
        }
      });
    });
    var byId = {};
    t.devices.forEach(function (d) { byId[d.id] = d; });
    var ifaceSeen = {};
    t.edges.forEach(function (e) {
      var a = byId[e.source], b = byId[e.target];
      if (!a || !b) return;
      var pa = e.fromPort || 'eth0', pb = e.toPort || 'eth0';
      [[a, pa], [b, pb]].forEach(function (pair) {
        var key = pair[0].name + '|' + pair[1];
        if (ifaceSeen[key]) return;
        ifaceSeen[key] = 1;
        out['dcim.interface'].push({
          device: { name: pair[0].name }, name: pair[1], type: '1000base-t', mgmt_only: false
        });
      });
      out['dcim.cable'].push({
        termination_a: { device: { name: a.name }, name: pa },
        termination_b: { device: { name: b.name }, name: pb },
        type: 'cat6', status: 'connected'
      });
    });
    return out;
  }

  function exportNetBoxJson(topology) {
    return JSON.stringify(netboxJson(topology), null, 2) + '\n';
  }

  return {
    VERSION: VERSION,
    parseYaml: parseYaml,
    parseCsvRows: parseCsvRows,
    detectCsvKind: detectCsvKind,
    importYaml: importYaml,
    importCsv: importCsv,
    importCsvDevices: importCsvDevices,
    importCsvLinks: importCsvLinks,
    importAuto: importAuto,
    exportClabYml: exportClabYml,
    exportMermaid: exportMermaid,
    exportDot: exportDot,
    netboxJson: netboxJson,
    exportNetBoxJson: exportNetBoxJson
  };
});
