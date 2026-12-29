const { contextBridge, ipcRenderer, webUtils } = require('electron');

const INVOKE_CHANNELS = [
  'app:version',
  'app:outputDirs',
  'app:openPath',
  'dialog:selectPrivateKey',
  'dialog:saveFile',
  'dialog:selectImportFiles',
  'dialog:selectImportDir',
  'dialog:selectExportDir',
  'dialog:selectFolder',
  'export:writeFiles',
  'cred:save',
  'cred:remove',
  'cred:has',
  'cred:exportAll',
  'cred:importMany',
  'xshell:importLocal',
  'xshell:importFromDir',
  'ssh:connect',
  'telnet:connect',
  'local:spawn',
  'rdp:launch',
  'serial:listPorts',
  'ftp:connect',
  'ftp:list',
  'ftp:download',
  'ftp:delete',
  'net:deployConfig',
  'topology:open',
  'vault:status',
  'vault:setMaster',
  'vault:verifyMaster',
  'vault:encrypt',
  'vault:decrypt',
  'vault:clearMaster',
  'clipboard:readText',
  'clipboard:writeText',
  'sftp:readdir',
  'sftp:upload',
  'sftp:download',
  'sftp:delete',
  'sftp:downloadDir',
  'ui:setSidebarCollapsed'
];

const SEND_CHANNELS = [
  'ssh:write',
  'ssh:resize',
  'ssh:disconnect',
  'local:write',
  'local:resize',
  'local:disconnect',
  'ftp:close',
  'log:write',
  'log:end',
  'ui:setBackground',
  'ui:setTheme'
];

const ON_CHANNELS = [
  'ssh:data',
  'ssh:close',
  'ssh:error',
  'ssh:status',
  'ssh:progress',
  'ssh:forwardLog',
  'sftp:progress'
];

const invoke = (channel, ...args) => {
  if (!INVOKE_CHANNELS.includes(channel)) throw new Error('channel not allowed: ' + channel);
  return ipcRenderer.invoke(channel, ...args);
};
const send = (channel, ...args) => {
  if (!SEND_CHANNELS.includes(channel)) throw new Error('channel not allowed: ' + channel);
  ipcRenderer.send(channel, ...args);
};

contextBridge.exposeInMainWorld('openshell', {
  // 同步通知主进程"当前右键在终端区域"，抑制原生编辑菜单，避免与终端自定义菜单冲突
  setContextGuard: (v) => { try { ipcRenderer.sendSync('ctx:guard', !!v); } catch (_) {} },
  // 2.7 主题切换时同步原生窗口背景色，避免拖动/缩放窗口时闪出错误底色
  setWindowBackground: (color) => send('ui:setBackground', color),
  // 2.11 昼夜主题同步：通知主进程记录当前主题并推送给已打开的拓扑窗口
  setTheme: (theme) => send('ui:setTheme', theme === 'dark' ? 'dark' : 'light'),
  // 2.10 会话栏收起 / 展开时同步收放原生窗口宽度（保持会话主区宽度不变）
  setSidebarCollapsed: (collapsed, width) => invoke('ui:setSidebarCollapsed', { collapsed: !!collapsed, width: Number(width) || 212 }),
  appVersion: () => invoke('app:version'),
  outputDirs: () => invoke('app:outputDirs'),
  openOutputDir: (which) => invoke('app:openPath', which),
  selectPrivateKey: () => invoke('dialog:selectPrivateKey'),
  saveFile: (name) => invoke('dialog:saveFile', name),
  selectImportFiles: () => invoke('dialog:selectImportFiles'),
  selectImportDir: () => invoke('dialog:selectImportDir'),
  selectExportDir: (defaultPath) => invoke('dialog:selectExportDir', defaultPath),
  selectFolder: (suggestedName) => invoke('dialog:selectFolder', suggestedName),
  writeExportFiles: (dir, files) => invoke('export:writeFiles', dir, files),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  readClipboard: () => invoke('clipboard:readText'),
  writeClipboard: (text) => invoke('clipboard:writeText', text),

  saveCredential: (sessionId, password, passphrase) => invoke('cred:save', sessionId, password, passphrase),
  removeCredential: (sessionId) => invoke('cred:remove', sessionId),
  credHas: (id, field) => invoke('cred:has', id, field),
  exportAllCredentials: () => invoke('cred:exportAll'),
  importCredentials: (secrets) => invoke('cred:importMany', secrets),
  importXshellLocal: () => invoke('xshell:importLocal'),
  importXshellFromDir: (dir) => invoke('xshell:importFromDir', dir),

  sshConnect: (tabId, session) => invoke('ssh:connect', tabId, session),
  telnetConnect: (tabId, session) => invoke('telnet:connect', tabId, session),
  localSpawn: (tabId, session, size) => invoke('local:spawn', tabId, session, size),
  rdpLaunch: (session) => invoke('rdp:launch', session),
  listSerialPorts: () => invoke('serial:listPorts'),
  ftpConnect: (tabId, session) => invoke('ftp:connect', tabId, session),
  ftpList: (tabId, dir) => invoke('ftp:list', tabId, dir),
  ftpDownload: (tabId, remotePath, localPath) => invoke('ftp:download', tabId, remotePath, localPath),
  ftpDelete: (tabId, remotePath) => invoke('ftp:delete', tabId, remotePath),
  ftpClose: (tabId) => send('ftp:close', tabId),
  deployConfig: (session, commands) => invoke('net:deployConfig', session, commands),
  openTopology: () => invoke('topology:open'),

  vaultStatus: () => invoke('vault:status'),
  vaultSetMaster: (pw) => invoke('vault:setMaster', pw),
  vaultVerifyMaster: (pw) => invoke('vault:verifyMaster', pw),
  vaultEncrypt: (pw, secrets) => invoke('vault:encrypt', pw, secrets),
  vaultDecrypt: (pw, payload) => invoke('vault:decrypt', pw, payload),
  vaultClearMaster: () => invoke('vault:clearMaster'),

  sshWrite: (tabId, data) => send('ssh:write', tabId, data),
  sshResize: (tabId, cols, rows) => send('ssh:resize', tabId, cols, rows),
  sshDisconnect: (tabId) => send('ssh:disconnect', tabId),
  localWrite: (tabId, data) => send('local:write', tabId, data),
  localResize: (tabId, cols, rows) => send('local:resize', tabId, cols, rows),
  localDisconnect: (tabId) => send('local:disconnect', tabId),
  // 会话日志：主进程统一落盘；串口（Web Serial）数据在渲染层，需主动转发
  logWrite: (tabId, text, meta) => send('log:write', tabId, text, meta),
  logEnd: (tabId) => send('log:end', tabId),

  sftpReaddir: (tabId, dir) => invoke('sftp:readdir', tabId, dir),
  sftpUpload: (tabId, localPath, remotePath) => invoke('sftp:upload', tabId, localPath, remotePath),
  sftpDownload: (tabId, remotePath, localPath) => invoke('sftp:download', tabId, remotePath, localPath),
  sftpDelete: (tabId, remotePath, isDir) => invoke('sftp:delete', tabId, remotePath, isDir),
  sftpDownloadDir: (tabId, remoteDir, localDir) => invoke('sftp:downloadDir', tabId, remoteDir, localDir),

  on: (channel, handler) => {
    if (!ON_CHANNELS.includes(channel)) throw new Error('channel not allowed: ' + channel);
    const listener = (_event, ...args) => handler(...args);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  }
});
