import { contextBridge, ipcRenderer } from 'electron';
import type {
  AgentProfile,
  AnthropicModel,
  ChatMessage,
  DebugReport,
  WorkspaceFile
} from '../shared/types';

const api = {
  listModels: (): Promise<AnthropicModel[]> => ipcRenderer.invoke('ai:listModels'),
  chat: (payload: { model: string; messages: ChatMessage[]; temperature?: number }): Promise<string> =>
    ipcRenderer.invoke('ai:chat', payload),
  pickWorkspace: (): Promise<string | null> => ipcRenderer.invoke('workspace:pick'),
  listWorkspaceFiles: (workspacePath: string): Promise<WorkspaceFile[]> =>
    ipcRenderer.invoke('workspace:listFiles', workspacePath),
  readWorkspaceFile: (workspacePath: string, relativePath: string): Promise<string> =>
    ipcRenderer.invoke('workspace:readFile', { workspacePath, relativePath }),
  writeWorkspaceFile: (workspacePath: string, relativePath: string, content: string): Promise<boolean> =>
    ipcRenderer.invoke('workspace:writeFile', { workspacePath, relativePath, content }),
  debugAnalyze: (payload: {
    model?: string;
    agent: AgentProfile;
    filePath: string;
    content: string;
    focus: string;
    toolchainContext?: string;
  }): Promise<DebugReport> => ipcRenderer.invoke('debug:analyze', payload)
};

contextBridge.exposeInMainWorld('fable', api);
