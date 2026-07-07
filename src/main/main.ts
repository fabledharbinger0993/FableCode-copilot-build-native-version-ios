import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import dotenv from 'dotenv';
import type { AgentProfile, AnthropicModel, ChatMessage, DebugFinding, DebugReport, WorkspaceFile } from '../shared/types';

dotenv.config({ path: path.join(app.getAppPath(), '.env') });

const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL?.trim() || 'http://127.0.0.1:11434';
const DEFAULT_MODEL = process.env.FABLECODE_DEFAULT_MODEL?.trim() || 'llama3.1:8b';
const MAX_FILES = 800;
const MAX_READ_BYTES = 1024 * 1024;

const ignoredDirectories = new Set([
  '.git',
  '.next',
  '.turbo',
  '.vite',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out',
  'target'
]);

const textExtensions = new Set([
  '.c', '.cc', '.cpp', '.cs', '.css', '.go', '.h', '.hpp', '.html', '.java', '.js', '.json', '.jsx',
  '.kt', '.md', '.mjs', '.py', '.rb', '.rs', '.scss', '.sh', '.sql', '.swift', '.toml', '.ts', '.tsx',
  '.txt', '.vue', '.xml', '.yaml', '.yml'
]);

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1560,
    height: 980,
    minWidth: 1120,
    minHeight: 720,
    title: 'FableCode',
    backgroundColor: '#0c0f14',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    void mainWindow.loadURL(devServerUrl);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
    return;
  }

  void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
}

void (async () => {
  await app.whenReady();
  registerHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
})();

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

function registerHandlers(): void {
  ipcMain.handle('ai:listModels', async (): Promise<AnthropicModel[]> => listModels());
  ipcMain.handle('ai:chat', async (_event: IpcMainInvokeEvent, payload: { model: string; messages: ChatMessage[]; temperature?: number }) => {
    return postAiChat(payload.model, payload.messages, payload.temperature);
  });

  // Backward-compat channels for older renderer code.
  ipcMain.handle('anthropic:listModels', async (): Promise<AnthropicModel[]> => listModels());
  ipcMain.handle('anthropic:chat', async (_event: IpcMainInvokeEvent, payload: { model: string; messages: ChatMessage[]; temperature?: number }) => {
    return postAiChat(payload.model, payload.messages, payload.temperature);
  });

  ipcMain.handle('workspace:pick', async (): Promise<string | null> => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: 'Select a coding workspace'
    });

    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('workspace:listFiles', async (_event: IpcMainInvokeEvent, workspacePath: string): Promise<WorkspaceFile[]> => {
    return listWorkspaceFiles(workspacePath);
  });

  ipcMain.handle('workspace:readFile', async (_event: IpcMainInvokeEvent, payload: { workspacePath: string; relativePath: string }): Promise<string> => {
    const target = resolveWorkspaceTarget(payload.workspacePath, payload.relativePath);
    const stat = await fs.stat(target);
    if (stat.size > MAX_READ_BYTES) {
      throw new Error('File is too large to open in the editor.');
    }
    return fs.readFile(target, 'utf8');
  });

  ipcMain.handle('workspace:writeFile', async (_event: IpcMainInvokeEvent, payload: {
    workspacePath: string;
    relativePath: string;
    content: string;
  }): Promise<boolean> => {
    const target = resolveWorkspaceTarget(payload.workspacePath, payload.relativePath);
    await fs.writeFile(target, payload.content, 'utf8');
    return true;
  });

  ipcMain.handle('debug:analyze', async (_event: IpcMainInvokeEvent, payload: {
    model?: string;
    agent: AgentProfile;
    filePath: string;
    content: string;
    focus: string;
  }): Promise<DebugReport> => {
    const findings = runLocalDebugScan(payload.filePath, payload.content);
    const report: DebugReport = {
      summary: findings.length === 0
        ? 'No high-signal local findings were detected. Ask the agent for a deeper review.'
        : `${findings.length} local finding${findings.length === 1 ? '' : 's'} detected.`,
      findings
    };

    if (!payload.model?.trim()) {
      return report;
    }

    const reviewPrompt = [
      'You are a senior code-review assistant.',
      'Prioritize bugs, risky behavior, regressions, and missing tests.',
      'Keep output concise and actionable.',
      `Focus: ${payload.focus || 'general code review'}`,
      `File: ${payload.filePath}`,
      'Code:',
      '```',
      payload.content.slice(0, 20000),
      '```'
    ].join('\n');

    try {
      report.agentReview = await postAiChat(payload.model, [
        { role: 'system', content: payload.agent.systemPrompt },
        { role: 'user', content: reviewPrompt }
      ], payload.agent.temperature);
    } catch (error) {
      report.agentReview = `Model review unavailable: ${error instanceof Error ? error.message : 'unknown error'}`;
    }

    return report;
  });
}

function resolveWorkspaceTarget(workspacePath: string, relativePath: string): string {
  const root = path.resolve(workspacePath);
  const target = path.resolve(root, relativePath);
  if (!target.startsWith(root + path.sep) && target !== root) {
    throw new Error('Refusing to access files outside the selected workspace.');
  }
  return target;
}

async function listModels(): Promise<AnthropicModel[]> {
  try {
    const response = await fetch(`${OLLAMA_BASE_URL}/api/tags`);
    if (!response.ok) {
      throw new Error(`Ollama model list failed with HTTP ${response.status}`);
    }

    const payload = await response.json() as {
      models?: Array<{ name?: string; model?: string }>;
    };

    const models = (payload.models ?? [])
      .map((item) => {
        const id = item.name || item.model || '';
        return { id, name: id };
      })
      .filter((item) => item.id.length > 0);

    if (models.length === 0) {
      return [{ id: DEFAULT_MODEL, name: DEFAULT_MODEL }];
    }

    return models;
  } catch {
    return [{ id: DEFAULT_MODEL, name: DEFAULT_MODEL }];
  }
}

async function postAiChat(model: string, messages: ChatMessage[], temperature = 0.2): Promise<string> {
  const selectedModel = model?.trim() || DEFAULT_MODEL;

  const response = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: selectedModel,
      stream: false,
      options: { temperature },
      messages: messages.map((message) => ({
        role: message.role,
        content: message.content
      }))
    })
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Ollama chat failed (${response.status}): ${body}`);
  }

  const payload = await response.json() as {
    message?: { content?: string };
    response?: string;
  };

  return payload.message?.content || payload.response || '';
}

async function listWorkspaceFiles(workspacePath: string): Promise<WorkspaceFile[]> {
  const root = path.resolve(workspacePath);
  const files: WorkspaceFile[] = [];
  await walk(root, root, files);
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

async function walk(root: string, current: string, files: WorkspaceFile[]): Promise<void> {
  if (files.length >= MAX_FILES) {
    return;
  }

  const entries = await fs.readdir(current, { withFileTypes: true });
  for (const entry of entries) {
    if (files.length >= MAX_FILES) {
      return;
    }

    const fullPath = path.join(current, entry.name);
    if (entry.isDirectory()) {
      if (!ignoredDirectories.has(entry.name)) {
        await walk(root, fullPath, files);
      }
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    const extension = path.extname(entry.name).toLowerCase();
    if (!textExtensions.has(extension)) {
      continue;
    }

    const stat = await fs.stat(fullPath);
    if (stat.size > MAX_READ_BYTES) {
      continue;
    }

    files.push({
      path: path.relative(root, fullPath).split(path.sep).join('/'),
      size: stat.size,
      extension
    });
  }
}

function runLocalDebugScan(filePath: string, content: string): DebugFinding[] {
  const findings: DebugFinding[] = [];
  const lines = content.split(/\r?\n/);
  const extension = path.extname(filePath).toLowerCase();

  addRegexFinding(findings, lines, /\beval\s*\(/, {
    severity: 'error',
    category: 'security',
    title: 'Dynamic code execution',
    detail: 'Avoid eval-style execution unless the input is fully trusted and sandboxed.'
  });

  addRegexFinding(findings, lines, /innerHTML\s*=/, {
    severity: 'warning',
    category: 'security',
    title: 'Direct HTML injection',
    detail: 'Prefer safe DOM APIs or sanitization before assigning HTML strings.'
  });

  addRegexFinding(findings, lines, /(api[_-]?key|secret|token|password)\s*[:=]\s*['"][^'"]{8,}['"]/i, {
    severity: 'error',
    category: 'security',
    title: 'Possible hard-coded credential',
    detail: 'Move secrets to environment variables or a secret manager before committing.'
  });

  addRegexFinding(findings, lines, /catch\s*\([^)]*\)\s*{\s*}/, {
    severity: 'warning',
    category: 'correctness',
    title: 'Empty catch block',
    detail: 'Handle the error, rethrow it, or record why ignoring it is intentional.'
  });

  if (lines.length > 350) {
    findings.push({
      severity: 'warning',
      category: 'maintainability',
      title: 'Large file',
      detail: 'This file is large enough to make review harder. Consider splitting responsibilities.',
      line: 1
    });
  }

  if ((extension === '.ts' || extension === '.tsx' || extension === '.js' || extension === '.jsx') && /setInterval\s*\(/.test(content) && !/clearInterval\s*\(/.test(content)) {
    findings.push({
      severity: 'warning',
      category: 'performance',
      title: 'Interval without cleanup',
      detail: 'Pair intervals with cleanup to avoid leaking work after unmount or shutdown.',
      line: firstMatchLine(lines, /setInterval\s*\(/)
    });
  }

  return findings;
}

function addRegexFinding(
  findings: DebugFinding[],
  lines: string[],
  pattern: RegExp,
  finding: Omit<DebugFinding, 'line'>
): void {
  const line = firstMatchLine(lines, pattern);
  if (line) {
    findings.push({ ...finding, line });
  }
}

function firstMatchLine(lines: string[], pattern: RegExp): number | undefined {
  const index = lines.findIndex((line) => pattern.test(line));
  return index >= 0 ? index + 1 : undefined;
}
