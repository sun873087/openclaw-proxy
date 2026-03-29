const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("cowork", {
  getStatus: () => ipcRenderer.invoke("get-status"),
  openFolder: () => ipcRenderer.invoke("open-folder"),
  setProjectPath: (path) => ipcRenderer.invoke("set-project-path", path),
  readDirectory: (path) => ipcRenderer.invoke("read-directory", path),
  readFile: (path) => ipcRenderer.invoke("read-file", path),

  // Conversation management
  createConversation: (model) => ipcRenderer.invoke("create-conversation", model),
  listConversations: () => ipcRenderer.invoke("list-conversations"),
  loadConversation: (id) => ipcRenderer.invoke("load-conversation", id),
  deleteConversation: (id) => ipcRenderer.invoke("delete-conversation", id),

  sendMessage: (convId, text) => ipcRenderer.invoke("send-message", { convId, text }),
  stopGeneration: (convId) => ipcRenderer.invoke("stop-generation", convId),
  onStreamEvent: (callback) => {
    const handler = (_, event) => callback(event);
    ipcRenderer.on("stream-event", handler);
    return () => ipcRenderer.removeListener("stream-event", handler);
  },
});
