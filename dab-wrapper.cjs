

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

// Load .env into process.env so DAB sees variables like DB_CONN_STRING via @env(...)
// Manual parser — no npm dependency. Only sets vars not already in process.env.
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    // Strip optional surrounding quotes
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key && !(key in process.env)) process.env[key] = value;
  }
}

const configPath = path.join(__dirname, 'dab-config.json');
let clientProtocolVersion = '2025-11-25';

const dab = spawn(
  'dotnet',
  [
    'dab',
    'start',
    '--mcp-stdio',
    '--config', configPath,
    '--LogLevel', 'Error',
  ],
  {
    cwd: __dirname,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: {
      ...process.env,
      ASPNETCORE_URLS: 'http://localhost:5001',
      Logging__LogLevel__Default: 'Error',
    },
  }
);

const clientInput = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

clientInput.on('line', (line) => {
  if (line.trim()) {
    try {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize' && typeof msg.params?.protocolVersion === 'string') {
        clientProtocolVersion = msg.params.protocolVersion;
      }
    } catch {
      // Forward malformed client input unchanged so DAB can respond to it.
    }
  }

  dab.stdin.write(line + '\n');
});

clientInput.on('close', () => dab.stdin.end());

const dabOutput = readline.createInterface({
  input: dab.stdout,
  crlfDelay: Infinity,
});

dabOutput.on('line', (line) => {
  if (!line.trim()) return;

  try {
    const msg = JSON.parse(line);

    if (msg.result?.protocolVersion === '2025-06-18') {
      msg.result.protocolVersion = clientProtocolVersion;
    }

    if (msg.result && msg.result.instructions === null) {
      delete msg.result.instructions;
    }

    process.stdout.write(JSON.stringify(msg) + '\n');
  } catch {
    // DAB/ASP.NET log line on stdout. Drop it to keep stdio MCP clean.
  }
});

dab.stderr.on('data', (data) => process.stderr.write(data));

dab.on('error', (error) => {
  process.stderr.write(`Failed to start DAB via "dotnet dab": ${error.message}\n`);
  process.exit(1);
});

dab.on('exit', (code) => process.exit(code ?? 0));

process.on('SIGTERM', () => dab.kill('SIGTERM'));
process.on('SIGINT', () => dab.kill('SIGINT'));