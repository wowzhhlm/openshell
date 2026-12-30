'use strict';
/* openshell 2.13.1 回归测试：拓扑图导出图片修复
   用户反馈：点击「导出图片」只看到画布放大一下，并没有导出图片。
   - 导出改为屏幕外副本图渲染整张拓扑（约 2 倍尺寸）后保存 PNG，不改动主画布缩放/视口
   - 主进程支持 PNG dataURL 解码落盘（保留旧版 capturePage 兼容分支）
   - 导出成功后页面底部提示条显示路径与像素尺寸，可一键「在文件夹中显示」
   - 版本与文案同步 2.13.1 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const passed = [];
function ok(name, fn) {
  fn();
  passed.push(name);
  console.log('PASS: ' + name);
}

function exportFnBody() {
  const g6 = read('src/topology/js/g6-setup.js');
  const s = g6.indexOf('function exportTopologyImage');
  const e = g6.indexOf('G6 Graph 实例', s);
  assert(s > 0 && e > s, '应能定位 exportTopologyImage 函数');
  return g6.slice(s, e);
}

/* ============ 1. 导出不再触碰主画布视口 ============ */
ok('2.13.1 导出修复：不再对主图 fitView / 截屏 / 记录恢复视口', () => {
  const fn = exportFnBody();
  assert(!/(?:^|[^.\w])g\.fitView\s*\(/.test(fn), '导出函数不得调用主图 g.fitView');
  assert(!/getBoundingClientRect/.test(fn), '不再按主画布屏幕区域截图');
  assert(!/rect\s*:/.test(fn), '不再向主进程提交 rect 截屏参数');
  assert(!/savedZoom|savedOrigin|\brestore\s*\(/.test(fn), '不再需要记录/恢复主图缩放与视口');
  assert(!/\.\.\.打开|g\.zoomTo|g\.translate\(/.test(fn), '导出函数不得调用改变主图视口的接口');
});

/* ============ 2. 离屏副本图渲染整图 ============ */
ok('2.13.1 导出修复：用屏幕外副本图渲染整张拓扑并输出 PNG dataURL', () => {
  const fn = exportFnBody();
  assert(/g\.save\(\)/.test(fn) && /g\.get\('group'\)\.getBBox\(\)/.test(fn), '应取主图数据快照与世界包围盒');
  assert(/new G6\.Graph\(/.test(fn), '应创建离屏副本图');
  assert(/left:-30000px/.test(fn) && /overflow:hidden/.test(fn), '副本图容器应放在屏幕外且裁切溢出');
  assert(/document\.body\.appendChild\(host\)/.test(fn), '应挂到 body 以便离屏渲染');
  assert(/fitView: true,\s*fitViewPadding: 0,\s*animate: false/.test(fn), '副本图应按内容包围盒紧贴适配且关闭动画');
  assert(/modes:\s*\{\s*default:\s*\[\]\s*\}/.test(fn), '副本图不需要交互模式');
  assert(/defaultEdge:\s*\{\s*type:\s*'topo-edge'\s*\}/.test(fn), '副本图沿用正交连线类型');
  assert(/toFullDataURL\(/.test(fn), '应调用 G6 整图导出');
  assert(/data:image\/png/.test(fn), '应校验返回值为 PNG dataURL');
  assert(/api\.exportImage\(\{\s*dataUrl:\s*outUrl\s*\}\)/.test(fn), '应把合成后的 PNG dataURL 交给主进程保存');
  assert(/destroy\(\)/.test(fn) && /removeChild\(host\)/.test(fn), '导出完成必须销毁副本图并移除容器');
  assert(/var bgColor = _tpVar\('--bg-canvas', '#f3f4f6'\);/.test(fn) && /backgroundColor: bgColor/.test(fn), '导出背景色跟随当前主题画布色');
  assert(!/drawTopoGrid|topo-grid-canvas|grid-line/.test(fn), '导出背景不得包含画布网格');
});

/* ============ 3. 分辨率与超时保护 ============ */
ok('2.13.1 导出修复：以拓扑包围盒紧凑裁剪（仅 16px 边距）、2 倍清晰度与超时兜底', () => {
  const fn = exportFnBody();
  assert(/var maxSide = 4200;/.test(fn), '应限制导出图最大边长');
  assert(/Math\.min\(2,\s*maxSide \/ Math\.max\(bbox\.width, bbox\.height\)\)/.test(fn), '默认按包围盒 2 倍渲染');
  assert(/scale > 0\.2/.test(fn), '超大拓扑限制最小缩放，避免 0 尺寸');
  assert(/var margin = 16;/.test(fn), '仅保留 16px 紧凑外边距');
  assert(/Math\.ceil\(bbox\.width \* scale\)/.test(fn) && /Math\.ceil\(bbox\.height \* scale\)/.test(fn), '画布尺寸应等于拓扑包围盒×缩放（不再导出整张画布）');
  assert(!/\+ 96/.test(fn), '不得再额外加 96 像素大边距');
  assert(/padding: margin/.test(fn), '整图导出使用紧凑边距');
  assert(/setTimeout\(function \(\) \{ finish\(\{ ok: false, error: '生成图片超时' \}\); \}, 15000\)/.test(fn), '渲染超时应有错误回调');
  assert(/requestAnimationFrame/.test(fn) && /, 220\)/.test(fn), '应等待副本图完成绘制后再导出');
  assert(/if \(timer\) \{ clearTimeout\(timer\); timer = null; \}\s*Promise\.resolve\(api\.exportImage/.test(fn), '进入另存为对话框后应清除生成超时，用户停留多久都不报超时');
});

/* ============ 3.1 4:3 画幅 ============ */
ok('2.13.1 导出画幅：整图按 4:3 比例输出，拓扑内容居中并以主题纯色补边', () => {
  const fn = exportFnBody();
  assert(/new Image\(\)/.test(fn) && /img\.onload/.test(fn) && /img\.onerror/.test(fn), '应加载内容图后合成 4:3 画幅');
  assert(/Math\.ceil\(Math\.max\(iw, ih \* 4 \/ 3\) \/ 4\) \* 4/.test(fn), '画幅宽度按 4:3 取整并保证为 4 的倍数');
  assert(/var FH = FW \* 3 \/ 4;/.test(fn), '画幅高度 = 宽度 × 3/4');
  assert(/if \(FH < ih\) \{ FH = Math\.ceil\(ih \/ 3\) \* 3; FW = FH \* 4 \/ 3; \}/.test(fn), '高瘦拓扑按高度兜底仍保持 4:3');
  assert(/ctx\.fillStyle = bgColor;/.test(fn) && /ctx\.fillRect\(0, 0, FW, FH\);/.test(fn), '画幅先用主题画布色铺底（无网格）');
  assert(/ctx\.drawImage\(img, Math\.round\(\(FW - iw\) \/ 2\), Math\.round\(\(FH - ih\) \/ 2\), iw, ih\);/.test(fn), '拓扑内容在 4:3 画幅中居中绘制');
  assert(/api\.exportImage\(\{ dataUrl: outUrl \}\)/.test(fn), '应把合成后的 4:3 PNG 交给主进程保存');
  assert(!/drawTopoGrid|topo-grid-canvas|grid-line/.test(fn), '补边背景不得包含画布网格');
});

/* ============ 4. 主进程保存：另存为对话框 ============ */
ok('2.13.1 导出修复：主进程解码 PNG 后弹保存对话框自选目录，取消则返回 canceled', () => {
  const main = read('src/main.js');
  const s = main.indexOf("ipcMain.handle('topology:exportImage'");
  const e = main.indexOf("ipcMain.handle('topology:revealExport'", s);
  assert(s > 0 && e > s, '应能定位 topology:exportImage 处理器');
  const h = main.slice(s, e);
  assert(/p\.dataUrl\.indexOf\('data:image\/png;base64,'\) === 0/.test(h), '应识别 PNG base64 dataURL');
  assert(/80 \* 1024 \* 1024/.test(h), '应限制 dataURL 大小');
  assert(/readUInt32BE\(16\)/.test(h) && /readUInt32BE\(20\)/.test(h), '应从 PNG 头读出宽高');
  assert(/0x89, 0x50, 0x4e, 0x47/.test(h), '应校验 PNG 魔数');
  assert(/dialog\.showSaveDialog\(topologyWindow,\s*\{/.test(h), 'dataURL 导出应弹出系统「另存为」对话框让用户自选目录');
  assert(/title: '导出拓扑图'/.test(h) && /filters: \[\{ name: 'PNG 图片', extensions: \['png'\] \}\]/.test(h), '保存对话框应带标题与 PNG 过滤');
  assert(/defaultPath: path\.join\(defDir, '拓扑图_' \+ stamp \+ '\.png'\)/.test(h), '默认文件名应带时间戳（目录可被用户修改）');
  assert(/lastTopologyExportDir \|\| path\.join\(EXPORT_DIR,\s*'拓扑图'\)/.test(h), '默认定位上次导出目录或 导出\\拓扑图');
  assert(/if \(!saveRes \|\| saveRes\.canceled \|\| !saveRes\.filePath\)/.test(h), '应处理用户取消');
  assert(/return \{ ok: false, canceled: true, error: '已取消导出' \}/.test(h), '取消应返回 canceled 而非报错');
  assert(/if \(!\/\\\.png\$\/i\.test\(full\)\) full \+= '\.png'/.test(h), '文件名无扩展名应自动补 .png');
  assert(/lastTopologyExportDir = path\.dirname\(full\)/.test(h) && /lastTopologyExportPath = full/.test(h), '应记住本次导出目录与文件路径');
  assert(/return \{ ok: true, path: full, bytes: png\.length, width: outW, height: outH \}/.test(h), '应返回实际保存路径与像素尺寸');
  assert(/capturePage\(\{\s*x: cx,\s*y: cy,\s*width: cw,\s*height: ch\s*\}\)/.test(h), '应保留旧版 capturePage 兼容分支');
});

/* ============ 5. 在资源管理器中显示导出文件 ============ */
ok('2.13.1 导出反馈：revealExport 仅允许本次导出文件或导出目录内文件', () => {
  const main = read('src/main.js');
  const s = main.indexOf("ipcMain.handle('topology:revealExport'");
  assert(s > 0, '应注册 topology:revealExport');
  const seg = main.slice(s, s + 1600);
  assert(/topologyWindow\.webContents/.test(seg), '应校验调用来源为拓扑窗口');
  assert(/path\.relative\(path\.resolve\(EXPORT_DIR\), full\)/.test(seg), '应识别导出目录');
  assert(/rel\.startsWith\('\.\.'\)/.test(seg) && /path\.isAbsolute\(rel\)/.test(seg), '应拦截目录穿越与绝对路径');
  assert(/const isLast = !!lastTopologyExportPath && path\.resolve\(lastTopologyExportPath\) === full/.test(seg), '应允许自选目录中本次导出的文件');
  assert(/if \(!inExportDir && !isLast\)/.test(seg), '非本次导出且不在导出目录内应拒绝');
  assert(/fs\.existsSync\(full\)/.test(seg) && /shell\.showItemInFolder\(full\)/.test(seg), '文件存在时调用资源管理器定位');
});

/* ============ 6. preload 白名单 ============ */
ok('2.13.1 导出反馈：preload 暴露 revealExport 且保持最小权限', () => {
  const pre = read('src/topology/preload.js');
  assert(pre.includes("exportImage: (payload) => ipcRenderer.invoke('topology:exportImage', payload)"), '应暴露 exportImage');
  assert(pre.includes("revealExport: (filePath) => ipcRenderer.invoke('topology:revealExport', filePath)"), '应暴露 revealExport');
  assert(!/require\('fs'\)|require\('child_process'\)|shell\./.test(pre), 'preload 不得直接访问文件系统或 shell');
});

/* ============ 7. 页面提示条 ============ */
ok('2.13.1 导出反馈：页面底部提示条元素与主题适配样式齐全', () => {
  const html = read('src/topology/index.html');
  const css = read('src/topology/css/theme.css');
  assert(/id="topo-toast"/.test(html) && /class="topo-toast"/.test(html), '页面应有导出提示条');
  assert(/id="topo-toast-text"/.test(html) && /id="topo-toast-reveal"/.test(html) && /id="topo-toast-close"/.test(html), '提示条应含文本、打开文件夹与关闭按钮');
  assert(/<button id="topo-toast-reveal"[^>]*>在文件夹中显示<\/button>/.test(html), '按钮文案应为「在文件夹中显示」');
  assert(/aria-live="polite"/.test(html), '提示条应为无障碍实时区域');
  assert(/\.topo-toast\s*\{/.test(css) && /\.topo-toast\[hidden\]\s*\{\s*display:\s*none;\s*\}/.test(css), '应有提示条样式并支持 hidden 隐藏');
  assert(/var\(--bg-header\)/.test(css) && /var\(--text-primary\)/.test(css) && /var\(--accent\)/.test(css), '提示条颜色应使用主题变量（纸白/石墨自适应）');
});

/* ============ 8. 导出成功提示与失败提示 ============ */
ok('2.13.1 导出反馈：成功后显示路径与像素尺寸并可打开文件夹，失败仍弹窗', () => {
  const app = read('src/topology/js/app.js');
  const s = app.indexOf("bind('btn-export-image'");
  assert(s > 0, '应绑定导出图片按钮');
  const seg = app.slice(s, s + 1700);
  assert(/showTopoToast\('图片已导出' \+ sizeTxt \+ '：' \+ res\.path, res\.path\)/.test(seg), '成功时应显示提示条与保存路径');
  assert(/res\.width \+ '×' \+ res\.height/.test(seg), '提示条应显示图片像素尺寸');
  assert(/else if \(res && res\.canceled\)/.test(seg), '用户取消保存对话框时应静默处理');
  assert(/alert\('导出图片失败：'/.test(seg), '失败时应弹窗给出原因');
  assert(seg.indexOf('showTopoToast') > 0, '应调用提示条函数');
  const t = app.indexOf('function showTopoToast');
  assert(t > 0 && app.slice(t, t + 1200).includes('revealExport(revealPath)'), '提示条按钮应调用 revealExport');
  assert(/box\.hidden = true/.test(app.slice(t, t + 1400)), '提示条应可自动/手动隐藏');
});

/* ============ 9. 关于弹窗说明 ============ */
ok('2.13.1 文案：关于弹窗说明导出改为离屏渲染、不再放大画布', () => {
  const html = read('src/topology/index.html');
  assert(/2\.13\.1 修复/.test(html), '关于弹窗应包含 2.13.1 修复说明');
  assert(/副本图渲染整张拓扑/.test(html) && /不再改动主画布缩放与视口/.test(html), '应说明离屏渲染与不改视口');
  assert(/紧凑裁剪/.test(html) && /不带画布网格/.test(html) && /另存为/.test(html), '应说明紧凑裁剪、无网格与另存为对话框');
  assert(/4:3 画幅/.test(html) && /拓扑居中/.test(html), '应说明整图固定 4:3 画幅且拓扑居中');
  assert(/在文件夹中显示/.test(html), '应说明可一键在文件夹中显示');
  assert(/openshell 2\.13\.1 · 网络拓扑配置工具/.test(html), '页面版本应同步 2.13.1');
});

/* ============ 10. 版本与测试脚本 ============ */
ok('2.13.1 版本：package / main / renderer / theme / 页面同步 2.13.1 且 npm test 含本测试', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.strictEqual(pkg.version, '2.13.1', 'package.json 版本应为 2.13.1');
  assert(/test-enhance-2131\.js/.test(pkg.scripts.test), 'npm test 应包含 2.13.1 测试');
  const main = read('src/main.js');
  assert(/const APP_VERSION = '2\.13\.1';/.test(main), 'APP_VERSION 应为 2.13.1');
  assert(/ipcMain\.handle\('app:version', \(\) => '2\.13\.1'\)/.test(main), 'app:version 应为 2.13.1');
  assert(/title: 'openshell 2\.13\.1 - /.test(main), '主窗口标题应为 2.13.1');
  assert(/title: 'openshell 2\.13\.1 · 网络拓扑配置工具'/.test(main), '拓扑窗口标题应为 2.13.1');
  const js = read('src/renderer.js');
  assert(/let ver = '2\.13\.1';/.test(js) && /openshell 2\.13\.1 · MIT · /.test(js), '渲染层版本应为 2.13.1');
  const index = read('src/index.html');
  assert(index.includes('openshell 2.13.1') && index.includes('OpenShell 2.13.1'), '主窗口页面应同步 2.13.1');
  const theme = read('src/topology/js/theme.js');
  assert(/appVersion = '2\.13\.1';/.test(theme), '拓扑主题脚本版本应为 2.13.1');
});

console.log('\n共 ' + passed.length + ' 项通过');
console.log('ENHANCE_2131_ALL_PASS — 2.13.1 导出图片离屏整图导出 / 提示与文件夹定位回归通过');
