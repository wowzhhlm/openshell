/* ============================================================
   registry.js — 命令模板注册中心 + 匹配引擎（openshell 自研）
   ------------------------------------------------------------
   · 按 `${vendor}_${deviceClass}` 存储正向 / 回滚两类模板函数
   · 模板由 engine.js 的声明式渲染器注册（clean-room，无上游模板）
   · 对外入口：generate / generateAll / generateRollback /
               generateAllRollback / generateAllParts
   ============================================================ */

const CmdTpl = (function() {
  'use strict';

  // 内部模板表: key = "vendor_deviceClass" (例: "huawei_router")
  const _templates = {};
  const _rbTemplates = {};

  /** 净化配置里所有用户可控字符串：移除控制字符，防止 name/peerName/desc/ip 等
   *  字段里的 \r\n 变成新的设备命令行（配置注入）。只处理字符串值，不动模板自身
   *  用于生成多行命令的 '\n' 字面量。返回浅拷贝，不修改传入对象。 */
  function sanitizeConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return cfg;
    const clean = (v) => String(v == null ? '' : v).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
    const out = {};
    Object.keys(cfg).forEach(function(k) {
      const v = cfg[k];
      if (typeof v === 'string') out[k] = clean(v);
      else if (Array.isArray(v)) out[k] = v.map(function(item) {
        if (typeof item === 'string') return clean(item);
        if (item && typeof item === 'object') {
          const o = {};
          Object.keys(item).forEach(function(ik) {
            o[ik] = (typeof item[ik] === 'string') ? clean(item[ik]) : item[ik];
          });
          return o;
        }
        return item;
      });
      else out[k] = v;
    });
    return out;
  }

  /** 注册正向模板
   *  @param {string}   vendor      — 厂商标识 (huawei / h3c / cisco / …)
   *  @param {string}   deviceClass — 设备类别 (router / switch / endpoint)
   *  @param {function} fn          — 模板函数, 接收标准配置对象, 返回命令字符串
   */
  function register(vendor, deviceClass, fn) {
    const key = vendor + '_' + deviceClass;
    _templates[key] = fn;
  }

  /** 注册反向回滚模板（华为/H3C undo，思科/锐捷/TP-Link no） */
  function registerRollback(vendor, deviceClass, fn) {
    const key = vendor + '_' + deviceClass;
    _rbTemplates[key] = fn;
  }

  /** 查找模板 (先精确匹配, 再回退同类任意厂商, 最后回退通用模板) */
  function _lookupIn(table, vendor, deviceClass) {
    const exactKey = vendor + '_' + deviceClass;
    if (table[exactKey]) return table[exactKey];
    const fallbackKey = Object.keys(table).find(function(k) {
      return k.endsWith('_' + deviceClass);
    });
    if (fallbackKey) return table[fallbackKey];
    if (table['_default']) return table['_default'];
    return null;
  }

  function _lookup(vendor, deviceClass) {
    return _lookupIn(_templates, vendor, deviceClass);
  }

  function _lookupRollback(vendor, deviceClass) {
    return _lookupIn(_rbTemplates, vendor, deviceClass);
  }

  /** 生成单设备正向命令 */
  function generate(vendor, deviceClass, config) {
    if (!vendor) {
      return '# 错误: 未选择厂商，请在右侧面板中选择设备厂商后再生成命令。\n';
    }
    if (vendor === 'endpoint' || deviceClass === 'endpoint') {
      return '# [跳过] ' + ((config && config.name) || '终端设备') + ' — 终端/监控设备无需生成 CLI 命令。\n';
    }
    if (vendor === 'unmanaged' || deviceClass === 'unmanaged') {
      return '# [跳过] ' + ((config && config.name) || '非网管设备') + ' — 非网管设备（傻瓜交换机）即插即用，无需生成 CLI 命令。\n';
    }
    const fn = _lookup(vendor, deviceClass);
    if (!fn) {
      return '# 错误: 未找到匹配的命令模板\n' +
        '# 厂商: ' + vendor + ' | 设备类别: ' + deviceClass + '\n' +
        '# 已注册模板: ' + (Object.keys(_templates).join(', ') || '无') + '\n' +
        '# 请确认 engine.js 已加载。\n';
    }
    try {
      return fn(sanitizeConfig(config));
    } catch (err) {
      return '# 错误: 模板执行异常\n# ' + err.message + '\n';
    }
  }

  /** 生成单设备反向回滚命令 */
  function generateRollback(vendor, deviceClass, config) {
    if (!vendor) {
      return '# 错误: 未选择厂商，无法生成回滚命令。\n';
    }
    if (vendor === 'endpoint' || deviceClass === 'endpoint') {
      return '# [跳过] ' + ((config && config.name) || '终端设备') + ' — 终端/监控设备无需回滚。\n';
    }
    if (vendor === 'unmanaged' || deviceClass === 'unmanaged') {
      return '# [跳过] ' + ((config && config.name) || '非网管设备') + ' — 非网管设备（傻瓜交换机）无需回滚。\n';
    }
    const fn = _lookupRollback(vendor, deviceClass);
    if (!fn) {
      return '# 错误: 未找到匹配的回滚模板\n# 厂商: ' + vendor + ' | 设备类别: ' + deviceClass + '\n';
    }
    try {
      return fn(sanitizeConfig(config));
    } catch (err) {
      return '# 错误: 回滚模板执行异常\n# ' + err.message + '\n';
    }
  }

  /** 收集图中所有可生成配置的设备及其最终 config（含 localStorage VLAN 覆盖） */
  function _collectEntries(g) {
    const analysis = analyzeTopology(g);
    const entries = [];
    analysis.devices.forEach(function(dev) {
      const vendor = dev.vendor || '';
      const dClass = DeviceClassMap[dev.type] || 'endpoint';
      if (vendor === 'endpoint' || dClass === 'endpoint' || vendor === 'unmanaged' || dClass === 'unmanaged') return;

      const config = sanitizeConfig(buildEnhancedConfig(dev));

      // 强制注入 customVlans: localStorage (用 dev.id) > 模型数据
      let savedVlans = null;
      try { if (dev.id) { var raw = localStorage.getItem('vlan_' + dev.id); if (raw) savedVlans = JSON.parse(raw); } } catch (e) {}
      if (!savedVlans || savedVlans.length === 0) savedVlans = config.customVlans;
      if (!savedVlans || savedVlans.length === 0) savedVlans = window.__savedCustomVlans;
      if (savedVlans && savedVlans.length > 0) config.customVlans = savedVlans;
      const nodeItem = g.findById(dev.id);
      if (nodeItem) {
        const nodeData = nodeItem.getModel().data || {};
        if (nodeData.switchLayer) config.switchLayer = nodeData.switchLayer;
      }
      entries.push({ dev: dev, vendor: vendor, dClass: dClass, config: config });
    });
    return { analysis: analysis, entries: entries };
  }

  function _deviceBanner(entry) {
    const dev = entry.dev, config = entry.config, vendor = entry.vendor;
    const out = [];
    out.push('');
    out.push('! ══════════════════════════════════════');
    out.push('!  ' + (config.name || dev.id));
    out.push('!  类型: ' + (DeviceTypeDefs[config.type] ? DeviceTypeDefs[config.type].label : config.type) +
      ' | 厂商: ' + (vendor || '未选') +
      ' | IP: ' + (config.ip || '未填') +
      ' | VLAN: ' + (config.vlan || '未填'));
    if (config.isCore)  out.push('!  角色: 核心交换机');
    if (config.isRoot)  out.push('!  位置: 直连路由器');
    if (config.uplinks && config.uplinks.length > 0)
      out.push('!  上行: ' + config.uplinks.length + ' 条 trunk (→' + config.uplinks.map(function(l){return l.peerName;}).join(', ') + ')');
    if (config.downlinks && config.downlinks.length > 0)
      out.push('!  下行: ' + config.downlinks.length + ' 条 trunk (→' + config.downlinks.map(function(l){return l.peerName;}).join(', ') + ')');
    if (config.endpoints && config.endpoints.length > 0)
      out.push('!  接入终端: ' + config.endpoints.length + ' 台 (' + config.endpoints.map(function(l){return l.peerName;}).join(', ') + ')');
    out.push('! ══════════════════════════════════════');
    out.push('');
    return out;
  }

  function _emptyGraphMsg() {
    return '# 画布中没有设备，请先拖入设备并连线。\n';
  }

  /** 批量生成正向命令 */
  function generateAll(g) {
    if (!g || g.getNodes().length === 0) return _emptyGraphMsg();

    const pack = _collectEntries(g);
    const analysis = pack.analysis;
    const entries = pack.entries;
    const parts = [];
    const now = new Date().toLocaleString('zh-CN');
    const totalEdges = (g.getEdges && g.getEdges().length) || 0;

    parts.push('! ============================================================');
    parts.push('!  批量配置命令 — 生成时间: ' + now);
    parts.push('!  设备总数: ' + analysis.devices.length + ' | 连线总数: ' + totalEdges);
    parts.push('!  分析引擎: 已分类 uplink / downlink / endpoint / peer');
    parts.push('! ============================================================');
    parts.push('');

    entries.forEach(function(entry) {
      _deviceBanner(entry).forEach(function(l) { parts.push(l); });
      if (!entry.vendor) {
        parts.push('# [跳过] 未选择厂商，无法生成命令。');
      } else {
        parts.push(generate(entry.vendor, entry.dClass, entry.config));
      }
    });

    parts.push('');
    parts.push('! ============================================================');
    parts.push('!  批量配置命令结束');
    parts.push('! ============================================================');

    return parts.join('\n');
  }

  /** 批量生成反向回滚命令（与 generateAll 同结构，可单独保存为 rollback.cfg） */
  function generateAllRollback(g) {
    if (!g || g.getNodes().length === 0) return _emptyGraphMsg();

    const pack = _collectEntries(g);
    const analysis = pack.analysis;
    const entries = pack.entries;
    const parts = [];
    const now = new Date().toLocaleString('zh-CN');
    const totalEdges = (g.getEdges && g.getEdges().length) || 0;

    parts.push('! ============================================================');
    parts.push('!  批量回滚命令 — 生成时间: ' + now);
    parts.push('!  设备总数: ' + analysis.devices.length + ' | 连线总数: ' + totalEdges);
    parts.push('!  华为/H3C 使用 undo；思科/锐捷/TP-Link 使用 no');
    parts.push('! ============================================================');
    parts.push('');

    entries.forEach(function(entry) {
      _deviceBanner(entry).forEach(function(l) { parts.push(l); });
      if (!entry.vendor) {
        parts.push('# [跳过] 未选择厂商，无法生成回滚命令。');
      } else {
        parts.push(generateRollback(entry.vendor, entry.dClass, entry.config));
      }
    });

    parts.push('');
    parts.push('! ============================================================');
    parts.push('!  批量回滚命令结束');
    parts.push('! ============================================================');

    return parts.join('\n');
  }

  /** 返回逐设备的正向 + 回滚脚本，供导出 rollback.cfg / remediation.cfg 使用 */
  function generateAllParts(g) {
    if (!g || g.getNodes().length === 0) return [];
    const pack = _collectEntries(g);
    return pack.entries.map(function(entry) {
      return {
        id: entry.dev.id,
        name: entry.config.name || entry.dev.id,
        vendor: entry.vendor,
        deviceClass: entry.dClass,
        forward: entry.vendor ? generate(entry.vendor, entry.dClass, entry.config) : '',
        rollback: entry.vendor ? generateRollback(entry.vendor, entry.dClass, entry.config) : ''
      };
    });
  }

  /** 获取已注册模板列表 (调试用) */
  function listTemplates() {
    return Object.keys(_templates).slice();
  }

  function listRollbackTemplates() {
    return Object.keys(_rbTemplates).slice();
  }

  // 公开 API
  return {
    register:               register,
    registerRollback:       registerRollback,
    generate:               generate,
    generateRollback:       generateRollback,
    generateAll:            generateAll,
    generateAllRollback:    generateAllRollback,
    generateAllParts:       generateAllParts,
    listTemplates:          listTemplates,
    listRollbackTemplates:  listRollbackTemplates,
    _lookup:                _lookup,
    _lookupRollback:        _lookupRollback,
  };
})();
