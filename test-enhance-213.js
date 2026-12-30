'use strict';
/* openshell 2.13 回归测试：对齐不缩放 / 图标中线对齐 / 连线横平竖直 / 导出图片
   - 对齐保持视口：autoLayoutGraph 不再调用 fitView
   - 节点绘制围绕图标中心：模型 x/y 即图标中心，各设备同一中线
   - 正交连线：orthoRoute 折线全为水平/垂直线段，端点落在图标边线中点
   - 导出图片：工具栏按钮、G6 全图导出、PNG 校验与落盘接口
   - 版本与文案：package / main / theme / 页面同步 2.13 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;
const J = path.join(ROOT, 'src/topology/js/');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const passed = [];
function ok(name, fn) {
  fn();
  passed.push(name);
  console.log('PASS: ' + name);
}

const TLay = require('./src/topology/js/layout.js');

/* ---------- 通用几何断言 ---------- */
function assertOrthogonal(points, label) {
  assert(Array.isArray(points) && points.length >= 2, label + ' 至少应有首尾两点');
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const dx = Math.abs(a[0] - b[0]), dy = Math.abs(a[1] - b[1]);
    assert(dx < 0.001 || dy < 0.001, label + ' 第 ' + i + ' 段应为水平或垂直线段: ' + JSON.stringify([a, b]));
  }
}
function assertOnEdgeCenter(pt, box, side, label) {
  const e = 0.001;
  if (side === 'top') assert(Math.abs(pt[0] - box.x) < e && Math.abs(pt[1] - (box.y - box.h / 2)) < e, label + ' 端点应在上边中点');
  else if (side === 'bottom') assert(Math.abs(pt[0] - box.x) < e && Math.abs(pt[1] - (box.y + box.h / 2)) < e, label + ' 端点应在下边中点');
  else if (side === 'left') assert(Math.abs(pt[0] - (box.x - box.w / 2)) < e && Math.abs(pt[1] - box.y) < e, label + ' 端点应在左边中点');
  else if (side === 'right') assert(Math.abs(pt[0] - (box.x + box.w / 2)) < e && Math.abs(pt[1] - box.y) < e, label + ' 端点应在右边中点');
}

/* ============ 1. 正交路由纯函数 ============ */
ok('2.13 正交连线：中心线对齐的上下设备为一条竖直线段，端点落在上下边中点', () => {
  const a = { x: 600, y: 72, w: 88, h: 54 };
  const b = { x: 600, y: 192, w: 96, h: 56 };
  const r = TLay.orthoRoute(a, b);
  assert.strictEqual(r.start, 'bottom');
  assert.strictEqual(r.end, 'top');
  assert.strictEqual(r.points.length, 2, '同中线应保持单段竖直');
  assertOrthogonal(r.points, '竖直连线');
  assertOnEdgeCenter(r.points[0], a, 'bottom', '起点');
  assertOnEdgeCenter(r.points[r.points.length - 1], b, 'top', '终点');
  assert.strictEqual(r.points[0][0], r.points[1][0], '整条线 x 应一致');
});

ok('2.13 正交连线：不同列上下设备走「竖直-水平-竖直」折线，全部横平竖直', () => {
  const a = { x: 600, y: 72, w: 88, h: 54 };
  const b = { x: 312, y: 792, w: 48, h: 32 };
  const r = TLay.orthoRoute(a, b);
  assert.strictEqual(r.start, 'bottom');
  assert.strictEqual(r.end, 'top');
  assert.strictEqual(r.points.length, 4, '跨列应有三段折线');
  assertOrthogonal(r.points, '分层折线');
  assertOnEdgeCenter(r.points[0], a, 'bottom', '起点');
  assertOnEdgeCenter(r.points[r.points.length - 1], b, 'top', '终点');
  assert(Math.abs(r.points[1][1] - r.points[2][1]) < 0.001, '中间水平段 y 应一致');
});

ok('2.13 正交连线：同层左右设备走水平直线，端点落在左右边中点', () => {
  const a = { x: 456, y: 432, w: 96, h: 52 };
  const b = { x: 744, y: 432, w: 96, h: 52 };
  const r = TLay.orthoRoute(a, b);
  assert.strictEqual(r.start, 'right');
  assert.strictEqual(r.end, 'left');
  assert.strictEqual(r.points.length, 2);
  assertOrthogonal(r.points, '水平连线');
  assertOnEdgeCenter(r.points[0], a, 'right', '起点');
  assertOnEdgeCenter(r.points[r.points.length - 1], b, 'left', '终点');
  assert.strictEqual(r.points[0][1], r.points[1][1], '整条线 y 应一致');
});

ok('2.13 正交连线：上/下反向与重叠/同心场景均保持横平竖直且端点贴图标中线', () => {
  const sizes = [[88, 54], [96, 56], [112, 64], [96, 52], [80, 46], [76, 42], [48, 32], [60, 52], [44, 30], [70, 48]];
  const pts = [
    [600, 72], [600, 192], [312, 792], [816, 432], [456, 432],
    [600, 192], [672, 552], [384, 552], [600, 432], [600, 192]
  ];
  for (let i = 0; i < pts.length; i++) {
    for (let k = 0; k < pts.length; k++) {
      if (i === k) continue;
      const a = { x: pts[i][0], y: pts[i][1], w: sizes[i][0], h: sizes[i][1] };
      const b = { x: pts[k][0], y: pts[k][1], w: sizes[k][0], h: sizes[k][1] };
      const r = TLay.orthoRoute(a, b);
      assertOrthogonal(r.points, '组合 ' + i + '→' + k);
      assertOnEdgeCenter(r.points[0], a, r.start, '组合 ' + i + '→' + k + ' 起点');
      assertOnEdgeCenter(r.points[r.points.length - 1], b, r.end, '组合 ' + i + '→' + k + ' 终点');
    }
  }
  // 同心设备：从右侧绕行，仍全为水平/垂直
  const same = TLay.orthoRoute({ x: 600, y: 300, w: 88, h: 54 }, { x: 600, y: 300, w: 96, h: 56 });
  assertOrthogonal(same.points, '同心');
  assert(same.points.length >= 3, '同心应绕行而不是退化');
  // 反向：下方设备连到上方设备
  const up = TLay.orthoRoute({ x: 600, y: 552, w: 80, h: 46 }, { x: 456, y: 312, w: 112, h: 64 });
  assert.strictEqual(up.start, 'top');
  assert.strictEqual(up.end, 'bottom');
  assertOrthogonal(up.points, '反向');
});

ok('2.13 正交连线：端口标签取折线弧长中点，落在路径上', () => {
  const m1 = TLay.polylineMidpoint([[0, 0], [0, 100]]);
  assert(Math.abs(m1.x) < 0.001 && Math.abs(m1.y - 50) < 0.001, '竖直线中点应为 (0,50)');
  const pts = [[600, 99], [600, 438], [312, 438], [312, 776]];
  const mid = TLay.polylineMidpoint(pts);
  assert(mid.x >= 312 - 0.001 && mid.x <= 600 + 0.001 && mid.y >= 99 - 0.001 && mid.y <= 776 + 0.001, '中点应落在折线范围内');
  // 验证中点在折线上
  let onPath = false;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const cross = (b[0] - a[0]) * (mid.y - a[1]) - (b[1] - a[1]) * (mid.x - a[0]);
    if (Math.abs(cross) < 0.01) {
      const within = mid.x >= Math.min(a[0], b[0]) - 0.01 && mid.x <= Math.max(a[0], b[0]) + 0.01 &&
        mid.y >= Math.min(a[1], b[1]) - 0.01 && mid.y <= Math.max(a[1], b[1]) + 0.01;
      if (within) onPath = true;
    }
  }
  assert(onPath, '标签位置应在折线路径上');
});

/* ============ 2. 节点围绕图标中心绘制（运行时加载 g6-setup.js） ============ */
function loadG6Setup() {
  const nodeDefs = {}, edgeDefs = {};
  const sb = {
    console, setTimeout, clearTimeout,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    document: { getElementById: () => null, querySelectorAll: () => [], addEventListener: () => {} },
    window: {},
    G6: {
      registerNode(name, def) { nodeDefs[name] = def; },
      registerEdge(name, def) { edgeDefs[name] = def; },
      Arrow: { triangle: () => ({}) }
    }
  };
  sb.window = sb;
  sb.globalThis = sb;
  sb.window.localStorage = sb.localStorage;
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(J + 'data.js', 'utf8'), sb, { filename: 'data.js' });
  vm.runInContext(fs.readFileSync(J + 'layout.js', 'utf8'), sb, { filename: 'layout.js' });
  vm.runInContext(fs.readFileSync(J + 'g6-setup.js', 'utf8'), sb, { filename: 'g6-setup.js' });
  return { sb, nodeDefs, edgeDefs };
}
function makeGroup() {
  const children = [];
  return {
    children,
    getChildren() { return children; },
    addShape(type, cfg) {
      const attrs = Object.assign({}, (cfg && cfg.attrs) || {});
      const sh = {
        type, name: cfg && cfg.name, attrs,
        attr(k, v) {
          if (k === undefined) return this.attrs;
          if (typeof k === 'string' && v === undefined) return this.attrs[k];
          if (typeof k === 'object' && k) { Object.assign(this.attrs, k); return this; }
          this.attrs[k] = v; return this;
        },
        get(name) { return name === 'name' ? this.name : this.attrs[name]; }
      };
      children.push(sh);
      return sh;
    },
    find(fn) { return children.find(fn) || null; }
  };
}

ok('2.13 图标中线对齐：10 类设备绘制时把图形整体平移，使图标中心落在模型 x/y', () => {
  const { sb, nodeDefs } = loadG6Setup();
  const types = ['router', 'firewall', 'core_switch', 'agg_switch', 'acc_switch', 'dumb_switch', 'pc', 'server', 'camera', 'nvr'];
  const sizes = { router: [88, 54], firewall: [96, 56], core_switch: [112, 64], agg_switch: [96, 52], acc_switch: [80, 46], dumb_switch: [76, 42], pc: [48, 32], server: [60, 52], camera: [44, 30], nvr: [70, 48] };
  types.forEach((t) => {
    assert(nodeDefs[t] && typeof nodeDefs[t].draw === 'function', '应注册节点 ' + t);
    const src = nodeDefs[t].draw.toString();
    assert(/_centerNodeShapes\(group,\s*w,\s*h\)/.test(src), t + ' 绘制结束前应调用 _centerNodeShapes');
    const group = makeGroup();
    const key = nodeDefs[t].draw({ label: 'N-' + t, data: { type: t, vendor: 'huawei', vlan: '10' } }, group);
    const [w, h] = sizes[t];
    assert(Math.abs(key.attrs.x + w / 2) < 0.001, t + ' 机箱左边界应为 -w/2，实际 ' + key.attrs.x);
    if (t === 'camera') {
      // 摄像头半球顶在机箱上方，主机箱从 y=6 开始（平移后 -h/2+6）
      assert(Math.abs(key.attrs.y + h / 2 - 6) < 0.001, 'camera 机箱纵向偏移应为 -h/2+6，实际 ' + key.attrs.y);
    } else {
      assert(Math.abs(key.attrs.y + h / 2) < 0.001, t + ' 机箱应以原点为中心（y=-h/2），实际 ' + key.attrs.y);
    }
    assert.strictEqual(key.attrs.width, w);
    assert.strictEqual(key.attrs.height, t === 'camera' ? h - 6 : h);
    const label = group.children.find((s) => s.name === 'label-text');
    assert(label && Math.abs(label.attrs.x) < 0.001, t + ' 设备名称应以图标中心线 (x=0) 居中');
    const vendor = group.children.find((s) => s.name === 'vendor-text');
    if (vendor) assert(Math.abs(vendor.attrs.x) < 0.001, t + ' 厂商标签应居中');
    const vlan = group.children.find((s) => s.name === 'vlan-text');
    if (vlan) assert(Math.abs(vlan.attrs.x) < 0.001, t + ' VLAN 标签应居中');
    // 机箱左/右边界应对称
    assert(Math.abs(key.attrs.x + (key.attrs.x + key.attrs.width)) < 0.001, t + ' 左右边界应关于中心线对称');
  });
  // 值检查：router 的 88x54 平移后为 -44,-27
  const g = makeGroup();
  const k = nodeDefs.router.draw({ label: 'R1', data: { vendor: 'huawei' } }, g);
  assert.strictEqual(k.attrs.x, -44); assert.strictEqual(k.attrs.y, -27);
  // PC 支架多边形点也应随中心平移
  const pcg = makeGroup();
  nodeDefs.pc.draw({ label: 'PC1', data: {} }, pcg);
  const stand = pcg.children.find((s) => s.name === 'stand');
  assert(stand && stand.attrs.points.every((p) => p[0] >= -24 - 0.001 && p[0] <= 24 + 0.001), 'PC 支架多边形应随图标中心平移');
});

/* ============ 3. 正交连线注册与自动对齐不缩放 ============ */
ok('2.13 连线注册：draw/update 使用正交折线，端点取设备图标中心线与边线中点', () => {
  const { sb, edgeDefs, nodeDefs } = loadG6Setup();
  assert(edgeDefs['topo-edge'] && typeof edgeDefs['topo-edge'].draw === 'function' && typeof edgeDefs['topo-edge'].update === 'function', 'topo-edge 应提供 draw 与 update');
  const nodes = {
    R1: { id: 'R1', type: 'router', x: 600, y: 72, data: { type: 'router' } },
    FW1: { id: 'FW1', type: 'firewall', x: 600, y: 192, data: { type: 'firewall' } },
    PC1: { id: 'PC1', type: 'pc', x: 312, y: 792, data: { type: 'pc' } }
  };
  sb.__nodes = nodes;
  vm.runInContext('graph = { findById: function (id) { var m = __nodes[id]; return m ? { getModel: function () { return m; } } : null; } };', sb);
  const group = makeGroup();
  const cfg = { source: 'R1', target: 'FW1', label: 'G0/0/1 → G0/0/0', data: { linkType: 'copper' } };
  const key = edgeDefs['topo-edge'].draw(cfg, group);
  assert(key && key.type === 'path', '连线主体应为 path');
  const path = key.attrs.path;
  assert(path[0][0] === 'M' && path.every((c) => c[0] === 'M' || c[0] === 'L'), '连线路径应为 M/L 折线');
  assert.strictEqual(path.length, 2, '同中线设备应直连');
  assert.strictEqual(path[0][1], 600); assert.strictEqual(path[1][1], 600);
  assert.strictEqual(path[0][2], 72 + 27, '起点应在路由器底边中点 y=99');
  assert.strictEqual(path[1][2], 192 - 28, '终点应在防火墙顶边中点 y=164');
  const lbl = group.children.find((s) => s.name === 'port-label');
  assert(lbl && lbl.attrs.text === cfg.label, '端口标签应显示');
  assert(Math.abs(lbl.attrs.x - 600) < 0.001 && Math.abs(lbl.attrs.y - 131.5) < 0.001, '标签应位于线段中点');
  // update 后目标换列：应重算为正交折线
  nodes.FW1.x = 312;
  sb.__nodes = nodes;
  const fakeItem = { getContainer: () => group, getKeyShape: () => key };
  edgeDefs['topo-edge'].update({ source: 'R1', target: 'FW1', label: 'G0/0/1 → G0/0/0', data: { linkType: 'fiber' } }, fakeItem);
  assert.strictEqual(key.attrs.path.length, 4, '跨列后应为四段折线');
  assertOrthogonal(key.attrs.path.map((c) => [c[1], c[2]]), '更新后的连线');
  assert(key.attrs.stroke === '#F59E0B', '光纤样式应同步更新');
  assert(group.children.some((s) => s.name === 'port-label'), '更新后标签仍在');
});

ok('2.13 对齐不缩放：autoLayoutGraph 保持当前缩放/视口，不再调用 fitView', () => {
  const g6 = read('src/topology/js/g6-setup.js');
  const start = g6.indexOf('function autoLayoutGraph');
  const end = g6.indexOf('function exportTopologyImage');
  assert(start > 0 && end > start, '应能定位 autoLayoutGraph 函数');
  const body = g6.slice(start, end);
  assert(!/(?:\.|\bg\.)(?:fitView|zoomTo|zoom)\s*\(/.test(body), '自动对齐函数内不得再调用 fitView / zoomTo 等改变视口的接口');
  assert(/保持当前缩放与视口/.test(body), '应注明保持当前缩放与视口');
  assert(/g\.updateItem\(item,\s*\{\s*x:\s*p\.x,\s*y:\s*p\.y\s*\}\)/.test(body), '仍应更新节点坐标');
});

/* ============ 4. 导出图片 ============ */
ok('2.13 导出图片：工具栏按钮 / 页面提示条 / PNG 落盘链路齐全（2.13.1 起改为离屏整图导出）', () => {
  const html = read('src/topology/index.html');
  const g6 = read('src/topology/js/g6-setup.js');
  const app = read('src/topology/js/app.js');
  const preload = read('src/topology/preload.js');
  const main = read('src/main.js');
  assert(/id="btn-export-image"/.test(html) && /<span>导出图片<\/span>/.test(html), '工具栏应有导出图片按钮');
  const fnStart = g6.indexOf('function exportTopologyImage');
  const fnEnd = g6.indexOf('G6 Graph 实例');
  assert(fnStart > 0 && fnEnd > fnStart, '应定义 exportTopologyImage');
  const fnBody = g6.slice(fnStart, fnEnd);
  assert(/g\.save\(\)/.test(fnBody) && /new G6\.Graph\(/.test(fnBody) && /toFullDataURL\(/.test(fnBody) && /api\.exportImage\(/.test(fnBody), '应通过离屏副本图渲染整图并交给主进程保存');
  assert(/left:-30000px/.test(fnBody) && /fitViewPadding: 0/.test(fnBody), '副本图应放在屏幕外并按拓扑包围盒紧凑适配');
  assert(!/g\.fitView\(|getBoundingClientRect|savedZoom|savedOrigin/.test(fnBody), '导出过程不得再改动主画布缩放/视口');
  assert(app.includes('exportImage: function') && app.includes('btn-export-image') && app.includes('exportTopologyImage(graph'), 'app 应绑定按钮并暴露 exportImage');
  assert(preload.includes("exportImage: (payload) => ipcRenderer.invoke('topology:exportImage', payload)"), 'preload 应暴露 exportImage 白名单 IPC');
  assert(main.includes("ipcMain.handle('topology:exportImage'"), '主进程应注册 topology:exportImage');
  assert(main.includes("data:image/png;base64,"), '主进程应支持 PNG dataURL 解码保存');
  assert(main.includes('sender.capturePage({ x: cx, y: cy, width: cw, height: ch })'), '主进程应保留旧版 capturePage 兼容分支');
  assert(/\.toPNG\(\)/.test(main), '主进程应输出 PNG');
  assert(/0x89, 0x50, 0x4e, 0x47/.test(main), '主进程应校验 PNG 魔数');
  assert(/path\.join\(EXPORT_DIR,\s*'拓扑图'\)/.test(main) && /fsp\.writeFile\(full,\s*png\)/.test(main), 'PNG 应写入 导出\\拓扑图 目录');
});

/* ============ 5. 版本与文案 ============ */
ok('2.13 版本与文案：package / main / theme / 页面同步 2.13，关于弹窗说明新能力', () => {
  const pkg = require('./package.json');
  assert.strictEqual(pkg.version, '2.13.1', 'package.json 版本应为 2.13.1');
  assert(/test-enhance-213\.js/.test(pkg.scripts.test), 'npm test 应包含 2.13 测试');
  const main = read('src/main.js');
  assert(/ipcMain\.handle\('app:version', \(\) => '2\.13\.1'\)/.test(main), 'app:version 应为 2.13');
  assert(/title: 'openshell 2\.13\.1 · 网络拓扑配置工具'/.test(main), '拓扑窗口标题应为 2.13');
  const theme = read('src/topology/js/theme.js');
  assert(/appVersion = '2\.13\.1'/.test(theme), '拓扑主题脚本版本应为 2.13.1');
  const html = read('src/topology/index.html');
  assert(html.includes('openshell 2.13'), '拓扑页面应同步 2.13');
  assert(/2\.13 新增/.test(html) && /导出图片/.test(html) && /横平竖直/.test(html) && /中间线/.test(html) && /缩放/.test(html), '关于弹窗应说明 2.13 新能力');
});

console.log('\n共 ' + passed.length + ' 项通过');
console.log('ENHANCE_213_ALL_PASS — 2.13 对齐不缩放 / 中线对齐 / 正交连线 / 导出图片回归通过');
