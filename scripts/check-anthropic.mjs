/**
 * Verifies that Ollama is reachable and lists available local models.
 * Run with: node scripts/check-anthropic.mjs
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Manually parse .env so this script has no runtime dependencies
const envPath = path.resolve(__dirname, '../.env');
try {
  const envFile = readFileSync(envPath, 'utf8');
  for (const line of envFile.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const eq = trimmed.indexOf('=');
    if (eq < 0) {
      continue;
    }
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
} catch {
  // .env not found — fall through to system env check
}

const baseUrl = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434';

try {
  const response = await fetch(`${baseUrl}/api/tags`);

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }

  const data = await response.json();
  const models = (data.models ?? []).map((m) => m.name || m.model).filter(Boolean);
  console.log(`Ollama reachable at ${baseUrl}. ${models.length} model(s) available:`);
  if (models.length === 0) {
    console.log('  - none found (run: ollama pull llama3.1:8b)');
  } else {
    console.log(models.slice(0, 20).map((id) => `  - ${id}`).join('\n'));
  }
} catch (error) {
  console.error('Ollama is not reachable:', error instanceof Error ? error.message : error);
  console.error('Start it with: ollama serve');
  process.exitCode = 1;
}
