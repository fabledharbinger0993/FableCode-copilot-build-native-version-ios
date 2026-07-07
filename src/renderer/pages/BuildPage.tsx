import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Bug,
  Check,
  Copy,
  FolderOpen,
  Loader2,
  RefreshCw,
  Save,
  Search,
  Send,
  Sparkles
} from 'lucide-react';
import { AGENT_PROFILES } from '../../shared/agents';
import { getPlatformApi } from '../../platform';
import type { ChatMessage, DebugReport, FableApi, WorkspaceFile } from '../../shared/types';
import { useAppContext } from '../context/AppContext';

const quickPrompts = [
  'Review this file for bugs and regression risk.',
  'Propose the smallest safe refactor.',
  'Generate a focused test plan for this file.',
  'Explain what to debug first and why.'
];

const platformApi = getPlatformApi();

function fableApi(): FableApi {
  return platformApi;
}

function buildModelPrompt(userPrompt: string, selectedFile: string, fileContent: string): string {
  const fileContext = selectedFile && fileContent
    ? `Active file: ${selectedFile}\n\n\n\`\`\`\n${fileContent.slice(0, 18000)}\n\`\`\``
    : 'No file is selected.';

  return [
    'USER REQUEST:',
    userPrompt,
    '',
    'EDITOR CONTEXT:',
    fileContext
  ].join('\n');
}

function formatConversationForClipboard(messages: ChatMessage[]): string {
  return messages.map((message) => `${message.role.toUpperCase()}:\n${message.content}`).join('\n\n---\n\n');
}

function formatDebugLine(line?: number): string {
  return line ? `line ${line}` : 'line unknown';
}

export function BuildPage() {
  const { agentId, setAgentId, model, setModel, models, setModels } = useAppContext();

  const [workspacePath, setWorkspacePath] = useState('');
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [fileFilter, setFileFilter] = useState('');
  const [selectedFile, setSelectedFile] = useState('');
  const [fileContent, setFileContent] = useState('');
  const [originalContent, setOriginalContent] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [prompt, setPrompt] = useState('');
  const [debugReport, setDebugReport] = useState<DebugReport | null>(null);
  const [status, setStatus] = useState('Open a workspace to start coding.');
  const [busy, setBusy] = useState<null | 'models' | 'workspace' | 'file' | 'chat' | 'save' | 'debug'>(null);
  const [copiedKey, setCopiedKey] = useState('');

  const chatInFlightRef = useRef(false);
  const isDirty = fileContent !== originalContent;

  const agent = useMemo(
    () => AGENT_PROFILES.find((profile) => profile.id === agentId) ?? AGENT_PROFILES[0],
    [agentId]
  );

  const filteredFiles = useMemo(() => {
    const query = fileFilter.trim().toLowerCase();
    if (!query) {
      return files;
    }
    return files.filter((file) => file.path.toLowerCase().includes(query));
  }, [fileFilter, files]);

  useEffect(() => {
    void refreshModels();
  }, []);

  async function refreshModels() {
    setBusy('models');
    try {
      const nextModels = await fableApi().listModels();
      setModels(nextModels);
      if (nextModels.length > 0) {
        setModel(model || nextModels[0].id);
      }
      setStatus(nextModels.length > 0 ? 'Ollama models loaded.' : 'No local models found. Pull one with ollama pull.');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Unable to list local models.');
    } finally {
      setBusy(null);
    }
  }

  async function openWorkspace() {
    setBusy('workspace');
    try {
      const selected = await fableApi().pickWorkspace();
      if (!selected) {
        return;
      }

      const nextFiles = await fableApi().listWorkspaceFiles(selected);
      setWorkspacePath(selected);
      setFiles(nextFiles);
      setFileFilter('');
      setSelectedFile('');
      setFileContent('');
      setOriginalContent('');
      setDebugReport(null);
      setStatus(`Loaded ${nextFiles.length} file${nextFiles.length === 1 ? '' : 's'} from workspace.`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Unable to open workspace.');
    } finally {
      setBusy(null);
    }
  }

  async function openFile(filePath: string) {
    if (!workspacePath) {
      return;
    }

    setBusy('file');
    try {
      const content = await fableApi().readWorkspaceFile(workspacePath, filePath);
      setSelectedFile(filePath);
      setFileContent(content);
      setOriginalContent(content);
      setDebugReport(null);
      setStatus(`Opened ${filePath}`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Unable to open file.');
    } finally {
      setBusy(null);
    }
  }

  async function saveFile() {
    if (!workspacePath || !selectedFile) {
      return;
    }

    setBusy('save');
    try {
      const saved = await fableApi().writeWorkspaceFile(workspacePath, selectedFile, fileContent);
      if (!saved) {
        throw new Error('Write was rejected by the platform API.');
      }
      setOriginalContent(fileContent);
      setStatus(`Saved ${selectedFile}`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Unable to save file.');
    } finally {
      setBusy(null);
    }
  }

  async function sendPrompt(text = prompt) {
    if (chatInFlightRef.current || busy === 'chat') {
      return;
    }

    const trimmed = text.trim();
    if (!trimmed) {
      return;
    }

    if (!model.trim()) {
      setStatus('Choose an Ollama model first.');
      return;
    }

    chatInFlightRef.current = true;
    setBusy('chat');

    const userMessage: ChatMessage = { role: 'user', content: trimmed };
    const nextMessages = [...messages, userMessage];
    setMessages(nextMessages);
    setPrompt('');

    try {
      const response = await fableApi().chat({
        model: model.trim(),
        temperature: agent.temperature,
        messages: [
          { role: 'system', content: agent.systemPrompt },
          ...messages.slice(-10),
          { role: 'user', content: buildModelPrompt(trimmed, selectedFile, fileContent) }
        ]
      });

      setMessages([...nextMessages, { role: 'assistant', content: response || 'Model returned an empty response.' }]);
      setStatus(`${agent.name} completed the turn.`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Model request failed.');
    } finally {
      setBusy(null);
      chatInFlightRef.current = false;
    }
  }

  async function runDebugScan() {
    if (!selectedFile) {
      setStatus('Select a file before running debug analysis.');
      return;
    }

    setBusy('debug');
    try {
      const report = await fableApi().debugAnalyze({
        model: model.trim(),
        agent,
        filePath: selectedFile,
        content: fileContent,
        focus: 'bugs, security, regressions, runtime risks, and missing tests'
      });
      setDebugReport(report);
      setStatus('Debug analysis complete.');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Debug analysis failed.');
    } finally {
      setBusy(null);
    }
  }

  async function copyText(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      globalThis.setTimeout(() => {
        setCopiedKey((current) => (current === key ? '' : current));
      }, 1200);
    } catch {
      setStatus('Clipboard access failed.');
    }
  }

  return (
    <main className="editor-root">
      <header className="editor-topbar">
        <div className="editor-brand">
          <Sparkles size={16} />
          <h1>FableCode Editor</h1>
        </div>
        <div className="editor-top-actions">
          <button className="editor-btn" onClick={openWorkspace} disabled={busy === 'workspace'}>
            {busy === 'workspace' ? <Loader2 className="spin" size={14} /> : <FolderOpen size={14} />}
            <span>Open Workspace</span>
          </button>
          <button className="editor-btn" onClick={refreshModels} disabled={busy === 'models'}>
            {busy === 'models' ? <Loader2 className="spin" size={14} /> : <RefreshCw size={14} />}
            <span>Models</span>
          </button>
          <select
            className="editor-select"
            value={model}
            onChange={(event) => setModel(event.target.value)}
            aria-label="Ollama model"
          >
            {models.map((item) => (
              <option key={item.id} value={item.id}>{item.name}</option>
            ))}
          </select>
        </div>
      </header>

      <div className="editor-layout">
        <aside className="editor-files-panel" aria-label="Workspace files">
          <div className="editor-panel-heading">
            <h2>Workspace</h2>
            <span title={workspacePath}>{workspacePath || 'No folder selected'}</span>
          </div>

          <label className="editor-search" htmlFor="file-filter">
            <Search size={14} />
            <input
              id="file-filter"
              value={fileFilter}
              onChange={(event) => setFileFilter(event.target.value)}
              placeholder="Filter files"
            />
          </label>

          <div className="editor-files-list">
            {filteredFiles.map((file) => (
              <button
                key={file.path}
                className={`editor-file-item${file.path === selectedFile ? ' is-active' : ''}`}
                onClick={() => void openFile(file.path)}
                title={file.path}
              >
                <span>{file.path}</span>
                <small>{Math.ceil(file.size / 1024)} KB</small>
              </button>
            ))}
          </div>
        </aside>

        <section className="editor-main-panel" aria-label="Code editor">
          <div className="editor-panel-heading">
            <h2>{selectedFile || 'Editor'}</h2>
            <div className="editor-main-actions">
              {isDirty ? <span className="editor-dirty-dot" title="Unsaved changes" /> : null}
              <button className="editor-btn" onClick={saveFile} disabled={!selectedFile || !isDirty || busy === 'save'}>
                {busy === 'save' ? <Loader2 className="spin" size={14} /> : <Save size={14} />}
                <span>Save</span>
              </button>
              <button className="editor-btn" onClick={runDebugScan} disabled={!selectedFile || busy === 'debug'}>
                {busy === 'debug' ? <Loader2 className="spin" size={14} /> : <Bug size={14} />}
                <span>Debug</span>
              </button>
            </div>
          </div>

          <textarea
            className="editor-code"
            value={fileContent}
            onChange={(event) => setFileContent(event.target.value)}
            placeholder="Open a workspace and select a file to start editing."
            spellCheck={false}
          />

          <div className="editor-status" aria-live="polite">{status}</div>

          {debugReport ? (
            <div className="editor-debug">
              <h3>Debug Findings</h3>
              <p>{debugReport.summary}</p>
              <div className="editor-debug-list">
                {debugReport.findings.map((finding) => (
                  <article key={`${finding.title}-${finding.line ?? 0}`} className={`editor-debug-item severity-${finding.severity}`}>
                    <strong>{finding.title}</strong>
                    <small>{finding.category} · {formatDebugLine(finding.line)}</small>
                    <p>{finding.detail}</p>
                  </article>
                ))}
              </div>
              {debugReport.agentReview ? (
                <div className="editor-debug-review">
                  <h4>Agent Review</h4>
                  <p>{debugReport.agentReview}</p>
                </div>
              ) : null}
            </div>
          ) : null}
        </section>

        <aside className="editor-chat-panel" aria-label="Assistant chat">
          <div className="editor-panel-heading">
            <h2>{agent.name}</h2>
            <Bot size={16} color={agent.color} />
          </div>

          <div className="editor-agent-list" aria-label="Agent profiles">
            {AGENT_PROFILES.map((profile) => (
              <button
                key={profile.id}
                className={`editor-agent-btn${profile.id === agent.id ? ' is-active' : ''}`}
                onClick={() => setAgentId(profile.id)}
                style={{ borderColor: profile.id === agent.id ? profile.color : undefined }}
              >
                <span>{profile.name}</span>
                <small>{profile.tagline}</small>
              </button>
            ))}
          </div>

          <div className="editor-quick-prompts">
            {quickPrompts.map((item) => (
              <button key={item} onClick={() => void sendPrompt(item)} disabled={busy === 'chat'}>
                {item}
              </button>
            ))}
          </div>

          <div className="editor-conversation" aria-live="polite">
            {messages.length === 0 ? (
              <p className="editor-empty">Ask the assistant to plan, refactor, debug, or generate tests for the open file.</p>
            ) : messages.map((message, index) => {
              const key = `${message.role}-${index}`;
              return (
                <article key={key} className={`editor-message ${message.role}`}>
                  <div className="editor-message-head">
                    <strong>{message.role === 'assistant' ? agent.name : 'You'}</strong>
                    <button
                      className="editor-icon-btn"
                      onClick={() => void copyText(message.content, key)}
                      title="Copy message"
                    >
                      {copiedKey === key ? <Check size={13} /> : <Copy size={13} />}
                    </button>
                  </div>
                  <p>{message.content}</p>
                </article>
              );
            })}
          </div>

          <form className="editor-composer" onSubmit={(event) => { event.preventDefault(); void sendPrompt(); }}>
            <textarea
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void sendPrompt();
                }
              }}
              placeholder="Ask for code changes, debugging, tests, or implementation strategy..."
              rows={3}
            />
            <div className="editor-composer-actions">
              <button
                type="button"
                className="editor-btn"
                onClick={() => void copyText(formatConversationForClipboard(messages), 'conversation')}
                disabled={messages.length === 0}
              >
                {copiedKey === 'conversation' ? <Check size={14} /> : <Copy size={14} />}
                <span>Copy</span>
              </button>
              <button type="submit" className="editor-btn primary" disabled={busy === 'chat'}>
                {busy === 'chat' ? <Loader2 className="spin" size={14} /> : <Send size={14} />}
                <span>Send</span>
              </button>
            </div>
          </form>
        </aside>
      </div>
    </main>
  );
}
