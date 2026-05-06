# Git User Guard

A VS Code / Cursor extension that blocks **commit** and **push** operations — from the GUI _and_ the terminal — unless `git user.name` and `git user.email` are configured and match the values required for that repo.

---

## Features

- Intercepts all git commit and push commands from the Source Control panel and Command Palette
- Installs `pre-commit` and `pre-push` **git hooks** so terminal `git commit` / `git push` are blocked too
- Per-repo **allowed user** — lock each workspace to a specific name + email
- Reads config from `.gitguard.json`, `.cursor/settings.json`, `.vscode/settings.json`, or the VS Code API — works in any editor
- Shows an error with a **Configure Now** button; the input prompt pre-fills the required values
- Warns on window focus if your git user is missing or wrong
- Configurable scope: enforce global, local (repo-level), or either
- Optional "Continue Anyway" escape hatch (disabled by default)

---

## Installation

### Option A — Install from a `.vsix` file (VS Code & Cursor)

1. **Build the `.vsix` package** (requires Node.js ≥ 18):

   ```bash
   cd vscode-git-user-guard
   npm install
   npm install -g @vscode/vsce   # install the packager once
   npm run compile               # always compile before packaging
   vsce package --no-dependencies
   ```

   This produces `git-user-guard-0.1.0.vsix`.

2. **Install in VS Code:**
   - Open the Command Palette (`Cmd+Shift+P` / `Ctrl+Shift+P`)
   - Run **Extensions: Install from VSIX…** → select the `.vsix` file
   - Run **Developer: Reload Window**

3. **Install in Cursor:**
   - Open the Command Palette (`Cmd+Shift+P` / `Ctrl+Shift+P`)
   - Run **Extensions: Install from VSIX…** → select the `.vsix` file
   - Run **Developer: Reload Window**

   > Cursor is fully compatible with VS Code extensions — the install path is identical.

> **Tip:** If you don't see the commands after installing, always do **Uninstall → Install → Reload Window** in that order. Installing over an existing version without reloading can leave stale state.

---

### Option B — Run from source (development / sideload)

1. Clone or copy this folder.
2. Install dependencies and compile:

   ```bash
   npm install
   npm run compile
   # or watch mode:
   npm run watch
   ```

3. Open the folder in VS Code or Cursor and press **F5** to launch an Extension Development Host.

---

## Configuration

The extension reads config from multiple locations so it works in any editor. **First match wins** for each key:

| Priority | File | Notes |
|---|---|---|
| 1 | `.gitguard.json` (repo root) | Editor-agnostic, committable to the repo |
| 2 | `.cursor/settings.json` | Cursor workspace settings |
| 3 | `.vscode/settings.json` | VS Code workspace settings |
| 4 | VS Code extension API | User / global settings fallback |

### All settings

| Key | Type | Default | Description |
|---|---|---|---|
| `enforceScope` | `"global"` \| `"local"` \| `"any"` | `"any"` | Which git config scope must have the user set. `"any"` accepts either. |
| `blockOnMissing` | `boolean` | `true` | Block entirely when user is missing/wrong. `false` shows a "Continue Anyway" option. |
| `allowedName` | `string` | `""` | Required `user.name` for this repo. Empty = any name accepted. |
| `allowedEmail` | `string` | `""` | Required `user.email` for this repo. Empty = any email accepted. |

In `.gitguard.json` use the short keys above. In `.vscode/settings.json` and `.cursor/settings.json` prefix them with `gitUserGuard.` (e.g. `"gitUserGuard.allowedName"`).

---

### `.gitguard.json` — recommended for per-repo rules

Create `.gitguard.json` in your project root. Works in VS Code, Cursor, and the terminal regardless of which editor opens the repo. Can be committed so the rules apply to the whole team.

```json
{
  "allowedName": "Your Name",
  "allowedEmail": "you@example.com",
  "enforceScope": "local",
  "blockOnMissing": true
}
```

### `.cursor/settings.json` or `.vscode/settings.json`

```json
{
  "gitUserGuard.allowedName": "Your Name",
  "gitUserGuard.allowedEmail": "you@example.com",
  "gitUserGuard.enforceScope": "local",
  "gitUserGuard.blockOnMissing": true
}
```

### Just require that _something_ is set (no specific value)

```json
{
  "enforceScope": "any",
  "blockOnMissing": true
}
```

---

## Terminal protection (git hooks)

On activation the extension automatically installs `pre-commit` and `pre-push` hooks in `.git/hooks/`. These run every time `git commit` or `git push` is called from the terminal or any tool that calls git directly.

The hooks check allowed values in this order:
1. `.gitguard.json` in the repo root (via `python3`, available on all platforms)
2. `.git/git-user-guard-config` — a sidecar file the extension writes and keeps in sync

**Existing hooks are safe** — the extension appends to them rather than replacing them.

Manage hooks manually from the Command Palette:

- **Git User Guard: Install Terminal Hooks** — (re-)install hooks in the current repo
- **Git User Guard: Remove Terminal Hooks** — strip the guard block from `.git/hooks/`

> Hooks live inside `.git/` and are never committed to the repository. Each developer who opens the workspace in VS Code / Cursor gets them installed automatically on first activation.

---

## Commands

| Command | Description |
|---|---|
| `Git User Guard: Check Git Credentials` | Opens a terminal panel and prints global, local, and effective git user — plus a pass/fail against any required values |
| `Git User Guard: Configure Git User` | Input prompt to set `user.name` and `user.email` (pre-fills required values if configured) |
| `Git User Guard: Install Terminal Hooks` | Install `pre-commit` / `pre-push` hooks for terminal git |
| `Git User Guard: Remove Terminal Hooks` | Remove the guard block from existing hooks |
| `Git: Commit (with user check)` | Guarded commit shortcut |
| `Git: Push (with user check)` | Guarded push shortcut |

---

## How It Works

**GUI / Command Palette:** The extension hooks into VS Code's `onWillExecuteCommand` event and intercepts built-in git commands before they run:

- `git.commit`, `git.commitAll`, `git.commitStaged` (and all signed / amend variants)
- `git.push`, `git.pushForce`, `git.pushTags`, `git.pushTo`
- `git.sync`, `git.syncRebase`

**Terminal:** Shell hooks in `.git/hooks/pre-commit` and `.git/hooks/pre-push` read `git config user.name` / `user.email`, compare them against the configured allowed values, and exit with a non-zero code (blocking the operation) if validation fails.

**Config resolution:** Both paths use the same priority chain — `.gitguard.json` → `.cursor/settings.json` → `.vscode/settings.json` → VS Code API — so GUI and terminal always enforce the same rules.

---

## Uninstall

1. Open the **Extensions** panel (`Cmd+Shift+X` / `Ctrl+Shift+X`), find **Git User Guard**, gear → **Uninstall**.
2. Clean up hooks: run **Git User Guard: Remove Terminal Hooks** from the Command Palette in each repo, or manually delete the guard block (between `# git-user-guard` markers) from `.git/hooks/pre-commit` and `.git/hooks/pre-push`.
