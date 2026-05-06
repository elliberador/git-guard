"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
exports.deactivate = deactivate;
const vscode = __importStar(require("vscode"));
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const child_process_1 = require("child_process");
const util_1 = require("util");
const execAsync = (0, util_1.promisify)(child_process_1.exec);
// ─── Git helpers ──────────────────────────────────────────────────────────────
async function getGitConfig(key, cwd, scope) {
    const flag = scope === 'global' ? '--global' : scope === 'local' ? '--local' : '';
    try {
        const { stdout } = await execAsync(`git config ${flag} ${key}`.trim(), { cwd });
        return stdout.trim() || null;
    }
    catch {
        return null;
    }
}
async function getGitUser(cwd, scope) {
    if (scope === 'any') {
        return {
            name: await getGitConfig('user.name', cwd),
            email: await getGitConfig('user.email', cwd),
        };
    }
    return {
        name: await getGitConfig('user.name', cwd, scope),
        email: await getGitConfig('user.email', cwd, scope),
    };
}
async function getGitDir(cwd) {
    try {
        const { stdout } = await execAsync('git rev-parse --git-dir', { cwd });
        const rel = stdout.trim();
        return path.isAbsolute(rel) ? rel : path.join(cwd, rel);
    }
    catch {
        return null;
    }
}
// ─── Settings helpers ─────────────────────────────────────────────────────────
function getWorkspacePath() {
    const folders = vscode.workspace.workspaceFolders;
    return folders && folders.length > 0 ? folders[0].uri.fsPath : null;
}
/**
 * Config file candidates, checked in priority order (first match wins for
 * each key).  All paths are relative to the workspace root.
 *
 *  1. .gitguard.json          — editor-agnostic, committable to the repo
 *  2. .cursor/settings.json   — Cursor workspace settings
 *  3. .vscode/settings.json   — VS Code workspace settings
 *  4. vscode.workspace.getConfiguration()  — VS Code extension API (global/user)
 */
const SETTINGS_FILE_CANDIDATES = [
    '.gitguard.json',
    '.cursor/settings.json',
    '.vscode/settings.json',
];
function readFileConfig(root) {
    for (const rel of SETTINGS_FILE_CANDIDATES) {
        const full = path.join(root, rel);
        if (!fs.existsSync(full))
            continue;
        try {
            const raw = JSON.parse(fs.readFileSync(full, 'utf8'));
            return raw;
        }
        catch {
            // malformed JSON — skip
        }
    }
    return {};
}
function pick(value, fallback) {
    return value !== undefined && value !== null ? value : fallback;
}
function getGuardConfig(root) {
    // VS Code extension API (reads user/global settings; may miss per-folder
    // settings in Cursor which uses .cursor/settings.json instead of .vscode/)
    const api = vscode.workspace.getConfiguration('gitUserGuard');
    // File-based config — the first file that exists wins for each key
    const file = root ? readFileConfig(root) : {};
    // Short keys in .gitguard.json take precedence over namespaced keys
    const fileScope = file.enforceScope ?? file['gitUserGuard.enforceScope'];
    const fileBlock = file.blockOnMissing ?? file['gitUserGuard.blockOnMissing'];
    const fileName = file.allowedName ?? file['gitUserGuard.allowedName'];
    const fileEmail = file.allowedEmail ?? file['gitUserGuard.allowedEmail'];
    return {
        enforceScope: (fileScope ?? api.get('enforceScope', 'any')),
        blockOnMissing: pick(fileBlock, api.get('blockOnMissing', true)),
        allowedName: (fileName ?? api.get('allowedName', '')).trim() || null,
        allowedEmail: (fileEmail ?? api.get('allowedEmail', '')).trim() || null,
    };
}
async function validateUser(cwd, cfg) {
    const { name, email } = await getGitUser(cwd, cfg.enforceScope);
    const errors = [];
    const scopeLabel = cfg.enforceScope === 'any' ? '' : ` (${cfg.enforceScope})`;
    if (!name) {
        errors.push(`user.name${scopeLabel} is not set`);
    }
    else if (cfg.allowedName && name !== cfg.allowedName) {
        errors.push(`user.name is "${name}" but must be "${cfg.allowedName}"`);
    }
    if (!email) {
        errors.push(`user.email${scopeLabel} is not set`);
    }
    else if (cfg.allowedEmail && email !== cfg.allowedEmail) {
        errors.push(`user.email is "${email}" but must be "${cfg.allowedEmail}"`);
    }
    return { ok: errors.length === 0, errors };
}
// ─── Git hook installation ────────────────────────────────────────────────────
const HOOK_MARKER = '# git-user-guard';
function buildHookScript(gitDir, repoRoot) {
    // Priority for allowed values (mirrors the extension's own logic):
    //   1. .gitguard.json in repo root  (editor-agnostic, committable)
    //   2. .git/git-user-guard-config   (written by the extension from any editor settings)
    const sidecarFile = path.join(gitDir, 'git-user-guard-config');
    const gitguardFile = path.join(repoRoot, '.gitguard.json');
    return `#!/bin/sh
${HOOK_MARKER}
SIDECAR_FILE="${sidecarFile}"
GITGUARD_FILE="${gitguardFile}"

NAME=$(git config user.name 2>/dev/null)
EMAIL=$(git config user.email 2>/dev/null)
ERRORS=""
ALLOWED_NAME=""
ALLOWED_EMAIL=""

# ── 1. Read .gitguard.json (highest priority) ──────────────────────────────
if [ -f "$GITGUARD_FILE" ] && command -v python3 >/dev/null 2>&1; then
  ALLOWED_NAME=$(python3 -c "
import json,sys
try:
  d=json.load(open('$GITGUARD_FILE'))
  print(d.get('allowedName') or d.get('gitUserGuard.allowedName') or '')
except: pass
" 2>/dev/null)
  ALLOWED_EMAIL=$(python3 -c "
import json,sys
try:
  d=json.load(open('$GITGUARD_FILE'))
  print(d.get('allowedEmail') or d.get('gitUserGuard.allowedEmail') or '')
except: pass
" 2>/dev/null)
fi

# ── 2. Fall back to sidecar config written by the extension ───────────────
if [ -z "$ALLOWED_NAME" ] && [ -z "$ALLOWED_EMAIL" ] && [ -f "$SIDECAR_FILE" ]; then
  ALLOWED_NAME=$(grep '^allowedName=' "$SIDECAR_FILE" 2>/dev/null | cut -d'=' -f2-)
  ALLOWED_EMAIL=$(grep '^allowedEmail=' "$SIDECAR_FILE" 2>/dev/null | cut -d'=' -f2-)
fi

# ── Validate ──────────────────────────────────────────────────────────────
if [ -z "$NAME" ]; then
  ERRORS="$ERRORS\\n  • user.name is not set"
elif [ -n "$ALLOWED_NAME" ] && [ "$NAME" != "$ALLOWED_NAME" ]; then
  ERRORS="$ERRORS\\n  • user.name is \\"$NAME\\" but must be \\"$ALLOWED_NAME\\""
fi

if [ -z "$EMAIL" ]; then
  ERRORS="$ERRORS\\n  • user.email is not set"
elif [ -n "$ALLOWED_EMAIL" ] && [ "$EMAIL" != "$ALLOWED_EMAIL" ]; then
  ERRORS="$ERRORS\\n  • user.email is \\"$EMAIL\\" but must be \\"$ALLOWED_EMAIL\\""
fi

if [ -n "$ERRORS" ]; then
  printf "\\n❌ Git User Guard blocked this operation:\\n%b\\n\\n" "$ERRORS" >&2
  printf "   Fix: open VS Code / Cursor and run \\"Git User Guard: Configure Git User\\"\\n" >&2
  printf "   Or edit .gitguard.json / .vscode/settings.json / .cursor/settings.json\\n\\n" >&2
  exit 1
fi
`;
}
async function installHooks(cwd) {
    const gitDir = await getGitDir(cwd);
    if (!gitDir)
        return;
    const hooksDir = path.join(gitDir, 'hooks');
    if (!fs.existsSync(hooksDir)) {
        fs.mkdirSync(hooksDir, { recursive: true });
    }
    const hookScript = buildHookScript(gitDir, cwd);
    for (const hookName of ['pre-commit', 'pre-push']) {
        const hookPath = path.join(hooksDir, hookName);
        if (fs.existsSync(hookPath)) {
            const existing = fs.readFileSync(hookPath, 'utf8');
            if (existing.includes(HOOK_MARKER)) {
                // Already installed — replace the entire guard block
                const before = existing.split(HOOK_MARKER)[0].replace(/\n$/, '');
                // Re-write: keep existing preamble (if any), replace guard block
                const merged = before.length > 0
                    ? `${before}\n${hookScript.trimStart()}`
                    : hookScript;
                fs.writeFileSync(hookPath, merged, { mode: 0o755 });
            }
            else {
                // Append our guard to the existing hook
                const merged = `${existing.trimEnd()}\n\n${hookScript.trimStart()}`;
                fs.writeFileSync(hookPath, merged, { mode: 0o755 });
            }
        }
        else {
            fs.writeFileSync(hookPath, hookScript, { mode: 0o755 });
        }
    }
}
async function removeHooks(cwd) {
    const gitDir = await getGitDir(cwd);
    if (!gitDir)
        return;
    for (const hookName of ['pre-commit', 'pre-push']) {
        const hookPath = path.join(gitDir, 'hooks', hookName);
        if (!fs.existsSync(hookPath))
            continue;
        const content = fs.readFileSync(hookPath, 'utf8');
        if (!content.includes(HOOK_MARKER))
            continue;
        const lines = content.split('\n');
        const markerIdx = lines.findIndex((l) => l.includes(HOOK_MARKER));
        // Everything before the marker line (minus any trailing blank lines)
        const before = lines.slice(0, markerIdx).join('\n').trimEnd();
        if (!before || before === '#!/bin/sh') {
            // Nothing left worth keeping — delete the hook file entirely
            fs.unlinkSync(hookPath);
        }
        else {
            fs.writeFileSync(hookPath, before + '\n', { mode: 0o755 });
        }
    }
}
// ─── Sidecar config file (read by hooks) ─────────────────────────────────────
async function writeHookConfig(cwd, cfg) {
    const gitDir = await getGitDir(cwd);
    if (!gitDir)
        return;
    const configPath = path.join(gitDir, 'git-user-guard-config');
    const lines = [
        `allowedName=${cfg.allowedName ?? ''}`,
        `allowedEmail=${cfg.allowedEmail ?? ''}`,
        `enforceScope=${cfg.enforceScope}`,
    ];
    fs.writeFileSync(configPath, lines.join('\n') + '\n', 'utf8');
}
// ─── Configure user command ───────────────────────────────────────────────────
async function runConfigureUser() {
    const cwd = getWorkspacePath();
    if (!cwd) {
        vscode.window.showErrorMessage('Git User Guard: No workspace folder open.');
        return;
    }
    const cfg = getGuardConfig(cwd);
    const targetScope = cfg.enforceScope === 'local' ? 'local' : 'global';
    const scopeFlag = `--${targetScope}`;
    const currentName = await getGitConfig('user.name', cwd, targetScope);
    const currentEmail = await getGitConfig('user.email', cwd, targetScope);
    const namePlaceholder = cfg.allowedName ?? currentName ?? '';
    const emailPlaceholder = cfg.allowedEmail ?? currentEmail ?? '';
    const name = await vscode.window.showInputBox({
        title: `Git user.name (${targetScope})`,
        prompt: cfg.allowedName
            ? `Must be: "${cfg.allowedName}"`
            : 'Enter your full name for git commits',
        value: namePlaceholder,
        validateInput: (v) => {
            if (!v.trim())
                return 'Name cannot be empty';
            if (cfg.allowedName && v.trim() !== cfg.allowedName) {
                return `Must match the required value: "${cfg.allowedName}"`;
            }
            return null;
        },
    });
    if (name === undefined)
        return;
    const email = await vscode.window.showInputBox({
        title: `Git user.email (${targetScope})`,
        prompt: cfg.allowedEmail
            ? `Must be: "${cfg.allowedEmail}"`
            : 'Enter your email address for git commits',
        value: emailPlaceholder,
        validateInput: (v) => {
            if (!v.includes('@'))
                return 'Enter a valid email address';
            if (cfg.allowedEmail && v.trim() !== cfg.allowedEmail) {
                return `Must match the required value: "${cfg.allowedEmail}"`;
            }
            return null;
        },
    });
    if (email === undefined)
        return;
    try {
        await execAsync(`git config ${scopeFlag} user.name "${name.replace(/"/g, '\\"')}"`, { cwd });
        await execAsync(`git config ${scopeFlag} user.email "${email.replace(/"/g, '\\"')}"`, { cwd });
        vscode.window.showInformationMessage(`Git User Guard: Set ${targetScope} git user to "${name}" <${email}>.`);
    }
    catch (err) {
        vscode.window.showErrorMessage(`Git User Guard: Failed to set git config — ${err.message}`);
    }
}
// ─── Core guard ───────────────────────────────────────────────────────────────
async function runGuard(cwd, onSuccess) {
    const cfg = getGuardConfig(cwd);
    const { ok, errors } = await validateUser(cwd, cfg);
    if (ok) {
        await onSuccess();
        return;
    }
    const message = `Git User Guard:\n${errors.map((e) => `• ${e}`).join('\n')}`;
    const configureBtn = 'Configure Now';
    const continueBtn = 'Continue Anyway';
    const choices = cfg.blockOnMissing ? [configureBtn] : [configureBtn, continueBtn];
    const choice = await vscode.window.showErrorMessage(message, ...choices);
    if (choice === configureBtn) {
        await runConfigureUser();
        // Re-validate after configuring
        const after = await validateUser(cwd, cfg);
        if (after.ok)
            await onSuccess();
    }
    else if (choice === continueBtn) {
        await onSuccess();
    }
    // dismissed → do nothing
}
// ─── Activation ───────────────────────────────────────────────────────────────
const GIT_COMMANDS_TO_GUARD = [
    'git.commit',
    'git.commitAll',
    'git.commitAllAmend',
    'git.commitAllSigned',
    'git.commitAllSignedAmend',
    'git.commitEmpty',
    'git.commitSigned',
    'git.commitStaged',
    'git.commitStagedAmend',
    'git.commitStagedSigned',
    'git.commitStagedSignedAmend',
    'git.push',
    'git.pushForce',
    'git.pushTags',
    'git.pushTo',
    'git.pushToForce',
    'git.sync',
    'git.syncRebase',
];
async function activate(context) {
    const cwd = getWorkspacePath();
    // Install hooks and write sidecar config on activation
    if (cwd) {
        const cfg = getGuardConfig(cwd);
        await installHooks(cwd);
        await writeHookConfig(cwd, cfg);
    }
    // Re-write sidecar config whenever settings change (VS Code API or watched files)
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(async (e) => {
        if (!e.affectsConfiguration('gitUserGuard'))
            return;
        const root = getWorkspacePath();
        if (!root)
            return;
        await writeHookConfig(root, getGuardConfig(root));
    }));
    // Also watch .gitguard.json and editor settings files for changes
    const fileWatcher = vscode.workspace.createFileSystemWatcher('**/{.gitguard.json,.cursor/settings.json,.vscode/settings.json}');
    const onSettingsFileChange = async () => {
        const root = getWorkspacePath();
        if (!root)
            return;
        await writeHookConfig(root, getGuardConfig(root));
    };
    fileWatcher.onDidChange(onSettingsFileChange);
    fileWatcher.onDidCreate(onSettingsFileChange);
    fileWatcher.onDidDelete(onSettingsFileChange);
    context.subscriptions.push(fileWatcher);
    // ── Commands ──────────────────────────────────────────────────────────────
    context.subscriptions.push(vscode.commands.registerCommand('git-user-guard.configureUser', runConfigureUser));
    context.subscriptions.push(vscode.commands.registerCommand('git-user-guard.checkAndCommit', async () => {
        const root = getWorkspacePath();
        if (!root)
            return;
        await runGuard(root, () => vscode.commands.executeCommand('git.commit'));
    }));
    context.subscriptions.push(vscode.commands.registerCommand('git-user-guard.checkAndPush', async () => {
        const root = getWorkspacePath();
        if (!root)
            return;
        await runGuard(root, () => vscode.commands.executeCommand('git.push'));
    }));
    context.subscriptions.push(vscode.commands.registerCommand('git-user-guard.checkCredentials', async () => {
        const root = getWorkspacePath();
        if (!root) {
            vscode.window.showErrorMessage('Git User Guard: No workspace folder open.');
            return;
        }
        const cfg = getGuardConfig(root);
        // Collect all values in parallel
        const [globalName, globalEmail, localName, localEmail] = await Promise.all([
            getGitConfig('user.name', root, 'global'),
            getGitConfig('user.email', root, 'global'),
            getGitConfig('user.name', root, 'local'),
            getGitConfig('user.email', root, 'local'),
        ]);
        const effectiveName = localName ?? globalName;
        const effectiveEmail = localEmail ?? globalEmail;
        const { ok, errors } = await validateUser(root, cfg);
        // Build a shell command that just prints the report and returns —
        // the terminal stays open so the user can read it.
        const lines = [
            'echo ""',
            'echo "╔══════════════════════════════════════╗"',
            'echo "║       Git User Guard — Status        ║"',
            'echo "╚══════════════════════════════════════╝"',
            'echo ""',
            `echo "  Global  user.name  : ${globalName ?? '(not set)'}"`,
            `echo "  Global  user.email : ${globalEmail ?? '(not set)'}"`,
            `echo "  Local   user.name  : ${localName ?? '(not set)'}"`,
            `echo "  Local   user.email : ${localEmail ?? '(not set)'}"`,
            `echo "  ──────────────────────────────────────"`,
            `echo "  Effective user.name  : ${effectiveName ?? '(not set)'}"`,
            `echo "  Effective user.email : ${effectiveEmail ?? '(not set)'}"`,
            'echo ""',
        ];
        if (cfg.allowedName || cfg.allowedEmail) {
            lines.push('echo "  Required (this repo):"');
            if (cfg.allowedName)
                lines.push(`echo "    user.name  = ${cfg.allowedName}"`);
            if (cfg.allowedEmail)
                lines.push(`echo "    user.email = ${cfg.allowedEmail}"`);
            lines.push('echo ""');
        }
        if (ok) {
            lines.push('echo "  ✅  All checks passed — commits and pushes are allowed."');
        }
        else {
            errors.forEach((err) => lines.push(`echo "  ❌  ${err}"`));
        }
        lines.push('echo ""');
        const terminal = vscode.window.createTerminal({ name: 'Git User Guard', cwd: root });
        terminal.show();
        terminal.sendText(lines.join(' && '));
    }));
    context.subscriptions.push(vscode.commands.registerCommand('git-user-guard.installHooks', async () => {
        const root = getWorkspacePath();
        if (!root) {
            vscode.window.showErrorMessage('Git User Guard: No workspace folder open.');
            return;
        }
        await installHooks(root);
        vscode.window.showInformationMessage('Git User Guard: Hooks installed in .git/hooks/');
    }));
    context.subscriptions.push(vscode.commands.registerCommand('git-user-guard.removeHooks', async () => {
        const root = getWorkspacePath();
        if (!root) {
            vscode.window.showErrorMessage('Git User Guard: No workspace folder open.');
            return;
        }
        await removeHooks(root);
        vscode.window.showInformationMessage('Git User Guard: Hooks removed from .git/hooks/');
    }));
    // ── Warn on window focus ──────────────────────────────────────────────────
    context.subscriptions.push(vscode.window.onDidChangeWindowState(async (state) => {
        if (!state.focused)
            return;
        const root = getWorkspacePath();
        if (!root)
            return;
        const cfg = getGuardConfig(root);
        const { ok, errors } = await validateUser(root, cfg);
        if (!ok) {
            vscode.window.showWarningMessage(`Git User Guard: ${errors[0]}. Commits and pushes will be blocked.`, 'Configure Now').then((choice) => {
                if (choice === 'Configure Now')
                    vscode.commands.executeCommand('git-user-guard.configureUser');
            });
        }
    }));
    // ── Intercept VS Code / Cursor git GUI commands ───────────────────────────
    context.subscriptions.push(
    // @ts-expect-error — onWillExecuteCommand is available since VS Code 1.82
    vscode.commands.onWillExecuteCommand(async (e) => {
        if (!GIT_COMMANDS_TO_GUARD.includes(e.command))
            return;
        const root = getWorkspacePath();
        if (!root)
            return;
        const cfg = getGuardConfig(root);
        const { ok, errors } = await validateUser(root, cfg);
        if (ok)
            return;
        e.cancel();
        const message = `Git User Guard: ${errors.join(' | ')}`;
        const configureBtn = 'Configure Now';
        const continueBtn = 'Continue Anyway';
        const choices = cfg.blockOnMissing ? [configureBtn] : [configureBtn, continueBtn];
        const choice = await vscode.window.showErrorMessage(message, ...choices);
        if (choice === configureBtn) {
            await runConfigureUser();
            const after = await validateUser(root, cfg);
            if (after.ok)
                await vscode.commands.executeCommand(e.command);
        }
        else if (choice === continueBtn) {
            await vscode.commands.executeCommand(e.command);
        }
    }));
}
async function deactivate() {
    // Hooks are intentionally left in place on deactivation so terminal
    // protection persists even when the extension is temporarily disabled.
}
//# sourceMappingURL=extension.js.map