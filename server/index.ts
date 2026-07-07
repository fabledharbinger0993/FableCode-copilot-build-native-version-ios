import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import dotenv from 'dotenv';
import path from 'node:path';
import fs from 'node:fs/promises';
import type { AgentProfile, AnthropicModel, ChatMessage, DebugFinding, WorkspaceFile } from '../src/shared/types';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const PORT = Number(process.env.PORT ?? 3333);
const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL?.trim() || 'http://127.0.0.1:11434';
const DEFAULT_MODEL = process.env.FABLECODE_DEFAULT_MODEL?.trim() || 'llama3.1:8b';
const MAX_FILES = 800;
const MAX_READ_BYTES = 1024 * 1024;

const textExtensions = new Set([
  '.c', '.cc', '.cpp', '.cs', '.css', '.go', '.h', '.hpp', '.html', '.java', '.js', '.json', '.jsx',
  '.kt', '.md', '.mjs', '.py', '.rb', '.rs', '.scss', '.sh', '.sql', '.swift', '.toml', '.ts', '.tsx',
  '.txt', '.vue', '.xml', '.yaml', '.yml'
]);

const ignoredDirectories = new Set([
  '.git', '.next', '.turbo', '.vite', 'build', 'coverage', 'dist', 'node_modules', 'out', 'target'
]);

const app = express();
app.use(cors());
app.use(express.json({ limit: '4mb' }));

const filesystemLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 80,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many file-system requests, please slow down.' }
});

app.get('/ai/models', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const models = await listModels();
    res.json(models);
  } catch (error) {
    next(error);
  }
});

app.post('/ai/chat', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { model, messages, temperature } = req.body as {
      model: string;
      messages: ChatMessage[];
      temperature?: number;
    };

    if (!Array.isArray(messages)) {
      res.status(400).json({ error: 'messages must be an array' });
      return;
    }

    const result = await postAiChat(model, messages, temperature);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

// Backward-compatible aliases.
app.get('/anthropic/models', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await listModels());
  } catch (error) {
    next(error);
  }
});

app.post('/anthropic/chat', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { model, messages, temperature } = req.body as {
      model: string;
      messages: ChatMessage[];
      temperature?: number;
    };
    const result = await postAiChat(model, messages, temperature);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.post('/debug/analyze', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const payload = req.body as {
      model?: string;
      agent: AgentProfile;
      filePath: string;
      content: string;
      focus: string;
    };

    if (!payload.model?.trim()) {
      res.json('');
      return;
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

    const agentReview = await postAiChat(payload.model, [
      { role: 'system', content: payload.agent.systemPrompt },
      { role: 'user', content: reviewPrompt }
    ], payload.agent.temperature);

    res.json(agentReview);
  } catch (error) {
    next(error);
  }
});

app.get('/health', async (_req: Request, res: Response) => {
  const models = await listModels().catch(() => []);
  res.json({
    status: 'ok',
    ollamaBaseUrl: OLLAMA_BASE_URL,
    models: models.map((item) => item.id)
  });
});

app.post('/workspace/files', filesystemLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { workspacePath } = req.body as { workspacePath: string };
    if (!workspacePath || !path.isAbsolute(workspacePath)) {
      res.status(400).json({ error: 'workspacePath must be an absolute path.' });
      return;
    }

    const files = await listWorkspaceFiles(workspacePath);
    res.json(files);
  } catch (error) {
    next(error);
  }
});

app.post('/workspace/read', filesystemLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { workspacePath, relativePath } = req.body as { workspacePath: string; relativePath: string };
    if (!workspacePath || !relativePath || !path.isAbsolute(workspacePath)) {
      res.status(400).json({ error: 'workspacePath and relativePath are required.' });
      return;
    }

    const target = resolveWorkspaceTarget(workspacePath, relativePath);
    const stat = await fs.stat(target);
    if (stat.size > MAX_READ_BYTES) {
      res.status(413).json({ error: 'File is too large to open.' });
      return;
    }

    const content = await fs.readFile(target, 'utf8');
    res.json(content);
  } catch (error) {
    next(error);
  }
});

app.post('/workspace/write', filesystemLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { workspacePath, relativePath, content } = req.body as {
      workspacePath: string;
      relativePath: string;
      content: string;
    };

    if (!workspacePath || !relativePath || !path.isAbsolute(workspacePath)) {
      res.status(400).json({ error: 'workspacePath and relativePath are required.' });
      return;
    }

    const target = resolveWorkspaceTarget(workspacePath, relativePath);
    await fs.writeFile(target, content ?? '', 'utf8');
    res.json(true);
  } catch (error) {
    next(error);
  }
});

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const message = error instanceof Error ? error.message : 'Internal server error';
  console.error('[server]', message);
  res.status(500).json({ error: message });
});

app.listen(PORT, () => {
  console.log(`FableCode backend listening on http://localhost:${PORT}`);
  console.log(`Ollama base URL: ${OLLAMA_BASE_URL}`);
});

function resolveWorkspaceTarget(workspacePath: string, relativePath: string): string {
  const root = path.resolve(workspacePath);
  const target = path.resolve(root, relativePath);
  if (!target.startsWith(root + path.sep) && target !== root) {
    throw new Error('Refusing to access files outside the selected workspace.');
  }
  return target;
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

async function listModels(): Promise<AnthropicModel[]> {
  const response = await fetch(`${OLLAMA_BASE_URL}/api/tags`);
  if (!response.ok) {
    return [{ id: DEFAULT_MODEL, name: DEFAULT_MODEL }];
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

  return models.length > 0 ? models : [{ id: DEFAULT_MODEL, name: DEFAULT_MODEL }];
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
      messages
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

export function runServerDebugScan(filePath: string, content: string): DebugFinding[] {
  const findings: DebugFinding[] = [];
  const lines = content.split(/\r?\n/);
  const extension = path.extname(filePath).toLowerCase();

  if (!textExtensions.has(extension)) {
    return findings;
  }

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
