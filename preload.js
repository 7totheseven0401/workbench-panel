const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('panel', {
  config: {
    get: () => ipcRenderer.invoke('config:get'),
    set: (patch) => ipcRenderer.invoke('config:set', patch),
  },
  codex: {
    start: () => ipcRenderer.invoke('codex:start'),
    request: (method, params) => ipcRenderer.invoke('codex:request', { method, params }),
    respond: (id, result, error) => ipcRenderer.send('codex:respond', { id, result, error }),
    onEvent: (cb) => ipcRenderer.on('codex:event', (_e, evt) => cb(evt)),
  },
  claude: {
    send: (text, model) => ipcRenderer.invoke('claude:send', { text, model }),
    interrupt: () => ipcRenderer.send('claude:interrupt'),
    newSession: () => ipcRenderer.send('claude:new'),
    listSessions: () => ipcRenderer.invoke('claude:listSessions'),
    openSession: (id) => ipcRenderer.invoke('claude:openSession', { id }),
    onEvent: (cb) => ipcRenderer.on('claude:event', (_e, msg) => cb(msg)),
    onApproval: (cb) => ipcRenderer.on('claude:approval', (_e, msg) => cb(msg)),
    respondApproval: (id, allow) => ipcRenderer.send('claude:approval:respond', { id, allow }),
  },
  kimi: {
    send: (text, model) => ipcRenderer.invoke('kimi:send', { text, model }),
    interrupt: () => ipcRenderer.send('kimi:interrupt'),
    newSession: () => ipcRenderer.send('kimi:new'),
    onEvent: (cb) => ipcRenderer.on('kimi:event', (_e, msg) => cb(msg)),
  },
  mcp: {
    call: (tool, args) => ipcRenderer.invoke('mcp:call', { tool, args }),
  },
  export: {
    word: (markdown, hint) => ipcRenderer.invoke('export:word', { markdown, hint }),
    open: (file, reveal) => ipcRenderer.invoke('export:open', { file, reveal }),
  },
  win: {
    focus: () => ipcRenderer.send('win:focus'),
  },
});
