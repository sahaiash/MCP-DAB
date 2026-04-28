# MCPDAB — Azure SQL MCP Server for the Team

DAB-based MCP server that exposes our Azure SQL database to Claude Desktop. Run locally on each team member's laptop.

This works alongside `MCPDB/` (the custom Node MCP server, deployed separately) — together they give Claude both generic SQL access (DAB) and our cross-DB business logic (MCPDB).

---

## Setup for a remote teammate

Estimated time: **~10 minutes** if you already have .NET and Node installed.

### Prerequisites

| Tool | Why | Install |
|---|---|---|
| **.NET 8 SDK** | DAB is a .NET tool | [Download from Microsoft](https://dotnet.microsoft.com/download/dotnet/8.0) |
| **Node.js 22+** | Wrapper script runs in Node | [nodejs.org](https://nodejs.org) or `nvm install 22` |
| **Git** | To clone this repo | [git-scm.com](https://git-scm.com/download/win) |
| **Claude Desktop** | The MCP client | [claude.ai/download](https://claude.ai/download) |

Verify after install:
```powershell
dotnet --version    # 8.x or higher
node --version      # v22.x or higher
git --version
```

### Network access requirements

Before starting, confirm:

1. **Azure SQL firewall** allows your current public IP. Get your IP from `https://api.ipify.org`. Ask the DBA / cloud admin to add it to `db_url` server's firewall rules. If the team uses a VPN, you may already be covered.

2. **You have SQL credentials** for `DB_NAME`. Either:
   - A personal SQL account (preferred — your edits/queries are auditable), or
   - The shared `user_name` user creds (ask your team lead).

If your firewall isn't opened or creds are wrong, DAB will fail at startup with a connection error.

### Step-by-step setup

#### 1. Clone the repo

```powershell
cd C:\Users\<you>\Code        # or wherever you keep projects
git clone <repo-url> MCP
cd MCP\MCPDAB
```

#### 2. Install DAB locally (uses the pinned version from `dotnet-tools.json`)

```powershell
dotnet tool restore
```

This installs DAB 2.0.0-rc into the local `.dotnet/tools` cache. Verify:

```powershell
dotnet dab --version
# Expect: Microsoft.DataApiBuilder 2.0.0-rc+...
```

#### 3. Set up your `.env`

```powershell
Copy-Item .env.example .env
notepad .env
```

Replace `YOUR_USER` and `YOUR_PASSWORD` with your real SQL credentials. Leave `Server`, `Database`, and `TrustServerCertificate` as-is. Save and close.

**Never commit your `.env`** — it's gitignored. If you accidentally `git add` it, immediately rotate the password.

#### 4. Smoke test before wiring up Claude

```powershell
node dab-wrapper.cjs
```

Within a few seconds you should see:
```
[MCP DEBUG] MCP stdio server started.
```

If you see SQL connection errors, your firewall or credentials are wrong — fix that before continuing. Press `Ctrl+C` to stop the test.

#### 5. Configure Claude Desktop

Open `%APPDATA%\Claude\claude_desktop_config.json` (paste that into Win+R, or `notepad %APPDATA%\Claude\claude_desktop_config.json`).

Add the `gds-mcp-dab` block. **Replace the path with where you cloned the repo**:

```json
{
  "mcpServers": {
    "gds-mcp-dab": {
      "command": "node",
      "args": ["C:\\Users\\YOU\\Code\\MCP\\MCPDAB\\dab-wrapper.cjs"]
    }
  }
}
```

If you already have other MCP servers in this file (e.g., `gds-mcp-local` for MCPDB), add `gds-mcp-dab` alongside them inside the same `"mcpServers"` object.

#### 6. Restart Claude Desktop

**Fully quit** (system tray → right-click → Quit, not just close window). Reopen Claude Desktop.

#### 7. Verify in a new chat

Start a new chat and ask:
> *"What entities can you see in the database?"*

Claude should call `describe_entities` and return ~92 entity names (Pickups, Customers, Brokers, etc.). If you see this, you're done.

---

## Daily use

Nothing to start manually. Claude Desktop spawns DAB on demand each session. As long as your `.env` is valid and your firewall rule is in place, it just works.

---

## When things go wrong

### "Server disconnected" in Claude Desktop

Check `%APPDATA%\Claude\logs\mcp-server-gds-mcp-dab.log`:

```powershell
Get-Content "$env:APPDATA\Claude\logs\mcp-server-gds-mcp-dab.log" -Tail 50
```

Common causes:
- **`Cannot connect to server`** → firewall blocking, or DB credentials wrong → recheck Azure SQL firewall + `.env`
- **`Login failed for user`** → wrong username/password in `.env`
- **`The connection-string property is missing`** → `.env` not loading; verify the file exists and the wrapper has it in the same folder
- **`Could not find dab-config.json`** → wrong path in Claude Desktop config; verify the path you set in step 5

### DAB tools don't appear in Claude

- Did you fully quit Claude Desktop before reopening? (Closing the window doesn't kill it.)
- Is the path in `claude_desktop_config.json` correct for your machine? (Common gotcha: copy-paste from someone else's config.)
- Run `dotnet dab --version` from the MCPDAB folder — should print 2.0.0-rc. If it errors, redo step 2.

### "Permission denied" running PowerShell scripts

```powershell
Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
```

---

## Adding new tables (maintenance)

When the SQL schema gains new tables, regenerate the entity list:

```powershell
cd MCPDAB
node add-all-tables.cjs --dry-run     # preview
node add-all-tables.cjs               # apply
```

This script:
- Connects to Azure SQL using your `.env` connection string
- Lists all tables with primary keys
- Adds missing entities to `dab-config.json`
- Removes any entries that no longer match a real table

Commit the updated `dab-config.json` so teammates get the same view.

---

## What this server gives Claude

Three tools (DAB DML tools) over 92 entities:

| Tool | What it does |
|---|---|
| `describe_entities` | List entities + (when descriptions are added) their business meaning |
| `read_records` | Filter, sort, paginate, project columns. Supports OData syntax: `$filter`, `$orderby`, `$first`, `$select`, `$expand` (when relationships are declared) |
| `aggregate_records` | COUNT, SUM, AVG, MIN, MAX with GROUP BY |

All read-only. Writes are deliberately disabled in `dab-config.json` (`create-record`, `update-record`, `delete-record` set to `false`).

---

## Out of scope

- **Cosmos DB queries** → handled by `MCPDB/` (deployed at `db_url`)

---

## Architecture summary

```
Claude Desktop
  ├──── stdio ────► node dab-wrapper.cjs ─► dotnet dab (2.0.0-rc)
  │                  (loads .env)            (reads dab-config.json,
  │                                           expands @env('DB_CONN_STRING'))
  │                                              │
  │                                              ▼
  │                                       Azure SQL
  │
  └──── HTTP+OAuth ────► gds-mcp.azurewebsites.net (MCPDB, separate repo)
                         Cosmos DB + cross-DB business logic
```
