# FableCode

FableCode is now intentionally scoped to one product: a lean Electron code editor with an Ollama-powered coding copilot.

## Scope

- Electron desktop shell
- Workspace folder picker + file browser
- In-app code editing and save
- Ollama model selection and chat copilot
- Local debug scan + optional model review for the active file

The previous multi-mode surfaces (hub, blocks, school, preview) are no longer part of the primary app flow.

## Requirements

- Node.js 20+
- Ollama running locally (`http://127.0.0.1:11434` by default)
- At least one local model (example: `qwen2.5-coder:14b` or `llama3.1:8b`)

## Setup

```bash
npm install
npm run check:ollama
npm run dev
```

## Build

```bash
npm run build
npm run start
```

## Optional Environment

Use `.env` only if you need non-default values:

```bash
OLLAMA_BASE_URL=http://127.0.0.1:11434
FABLECODE_DEFAULT_MODEL=qwen2.5-coder:14b
```
