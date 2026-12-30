# 第三方组件与合规说明（拓扑模块 · 2.13.1）

本文件记录 `src/topology/` 内所有第三方代码的来源、许可证状态与本项目的处置措施。
`openshell 2.11` 起，拓扑模块**不再包含任何来源或授权不明的第三方代码**，整体可随本项目以 MIT 许可证分发。
`openshell 2.12` 新增的 24px 网格画布、网格吸附与分层自动对齐（`js/layout.js`、`js/g6-setup.js` 中网格/对齐部分）、防火墙与傻瓜交换机节点绘制、模板与分析规则均为本项目自研代码；`openshell 2.13` 新增的图标中心化节点绘制、正交连线路由（`layout.js` 的 `orthoRoute`）与整图 PNG 导出同样为本项目自研；`openshell 2.13.1` 把导出改为屏幕外副本图 + G6 `toFullDataURL` 渲染、按拓扑包围盒紧凑裁剪并合成 4:3 画幅（2D Canvas 居中补纯色底），主进程通过系统「另存为」对话框自选目录解码 PNG dataURL 落盘，并新增 `topology:revealExport` 定位导出文件，未引入新的第三方依赖。

---

## 1. 组件清单

| 组件 | 版本 / 来源 | 用途 | 许可证 | 状态 |
| --- | --- | --- | --- | --- |
| AntV G6 | 4.8.24，`vendor/g6.min.js`（本地化，原 npm `@antv/g6@4.8.24`） | 拓扑画布绘制 | MIT | 可分发；保留文件内版权头 |
| Electron / xterm.js / ssh2 | 见根目录 README 开源组件表 | 宿主 / 终端 / SSH | MIT | 可分发 |
| node-pty | 1.1.0，npm 官方包（`node-pty`） | 本地终端 ConPTY（UTF-8 中文 / 逐字回显 / 信号处理） | MIT | 可分发；预编译原生模块随包解包 |
| 拓扑配置引擎、模板、分析器、智能面板、主题、网格与自动对齐、导入导出等 | `src/topology/js/*`（含 `layout.js`、`templates/registry.js`、`analyzer.js`、`engine.js`、`smart-config.js`、`smart-panel.js`、`config-diff.js`、`model.js`、`convert.js`、`live-compare.js`、`deploy-profile.js`、`theme.js`、`g6-setup.js`） | 拓扑分析、CLI 配置渲染、体检、规划、差异、导入导出、现网比对、24px 网格吸附、七层自动对齐、图标中线对齐、正交连线与 PNG 导出 | MIT（随本项目） | **本项目自研** |

---

## 2. 历史沿革与处置结果（已完成清理）

早期版本（≤ 2.10）的拓扑窗口曾借用开源仓库 `bobhe2016/net-topo-cmd-generator-web` 的模板与页面骨架。该仓库 README 写有「MIT」字样，但：

- GitHub API 返回 `license: null`；
- 仓库根目录没有 `LICENSE` / `COPYING` 文件；
- 原仓库未附作者联系方式或书面授权文件。

按开源社区惯例，只有 README 口头声明而没有 LICENSE 文件时，不能当然认定代码已按 MIT 授权。

**`2.11` 已彻底移除该来源的全部内容：**

1. **删除上游代码**：移除 `src/topology/js/templates/` 下上游提供的 10 个模板文件（`cisco / h3c / huawei / ruijie / tplink` × `router / switch`），目录只保留本项目自研的 `registry.js`。
2. **自研替换**：`analyzer.js`（拓扑结构与地址/VLAN 汇总）、`engine.js`（声明式多厂商配置渲染器，含正向与反向回滚）、`templates/registry.js`（模板注册中心）全部为本项目独立重写，不复制上游实现。
3. **清除变现与混淆内容**：更早版本已移除上游 `app.js` 内嵌的混淆 boot loader（`atob` + XOR，用于注入第三方收款二维码）与打赏区块；现拓扑页面内无任何第三方收款信息与不可审计代码。
4. **本地化**：G6 使用 `vendor/g6.min.js`，无 CDN、无外部网络请求；严格 CSP 仅加载本地资源。
5. **文档更新**：根目录 `README.md`、关于弹窗与本文件同步改写，不再将上游项目列为内置组件。

## 3. 当前结论

- 拓扑模块当前仅包含：**AntV G6（MIT）** + **openshell 自研代码（MIT）**。
- 根目录内不再存在来源不明或授权待确认的代码，`openshell` 整体可按 **MIT** 许可证分发。

## 4. 已明确排除的候选项目（不得引入）

| 项目 | 排除原因 |
| --- | --- |
| NetSim Studio / 其镜像（faawrqweqw 等） | 原仓库与作者 404，镜像无 LICENSE，代码来源不明；且需 Vite + Express + ssh2 + ws 后端 |
| itsbrunodev/nwiz | GPL-3.0（与本项目 MIT 分发冲突）、Tauri 非 Web 无法内嵌、仅支持 Cisco |
| NetBox / Batfish / netmiko / NAPALM / Nornir / containerlab / GNS3 | 需 Python/Java 后端或服务，赛道不符；仅可作为未来**独立可选服务**对接，不得复制代码进本仓库（2.11 仅对 Batfish 做本机 Docker 环境探测，默认关闭、不内嵌、不联网上传） |
| diagrams.net (drawio) | 仅绘图，无 CLI 生成能力；若未来引入需按 Apache-2.0 单独处理 NOTICE |

---

## 5. 混淆 boot loader 处置记录（可复核）

- 位置：早期上游 `app.js` 内嵌行（`(function(){var k="NetTopo2026";var d=atob("…")…})();`）。
- 解码方式：base64 解码后逐字节与密钥 `NetTopo2026` 做 XOR，结果拼为 `data:image/jpeg;base64,…`。
- 行为：把该 JPEG 设置为 `donate-qr` / `about-qr` 图片，并为打赏区块绑定 hover 弹层。
- 判定：不是远程加载器、不发起网络请求，但属于**不可审计的混淆代码 + 第三方收款内容**。
- 处置：**整行删除**，同时删除对应 DOM 区块；`window.__topoTool`、`bootstrap()` 等原有逻辑不受影响；2.11 重写 `app.js` 后已彻底不存在。

---

## 6. 维护约定

- 新增第三方代码前，先在本文件登记来源、许可证文件是否存在、许可证全文路径。
- 不接受「仅 README 声明许可证」的组件进入可分发路径；如确需引入，须先取得书面授权或完成自研替换。
- 每次重新打包免安装版前，复核本文件与 `报告\拓扑引擎评估与升级方案.md` 的结论是否仍然有效。

> 说明：以上为工程记录与一般性说明，不构成法律意见。
