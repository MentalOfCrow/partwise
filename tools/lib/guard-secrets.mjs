// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The secrets rule: no agent reads, lists, adds or deletes saved passwords or tokens. One rule table and where it runs:
//   - FALLBACK below is the built-in table and the default. An install may put a guard-secrets.json of the same shape
//     beside this module (TABLE_FILE) to replace it; none ships, and a missing file is the normal case;
//   - tools/hooks/pretooluse-guard.mjs runs it for headless seats before decide, with a hit's seat action.
// Node built-ins only, no other module of this repo: a broken guard.mjs or guard-paths.mjs never switches this rule off.
//
//   loadSecretsTable(file?)                 -> { table (compiled), source: 'table' | 'built-in' | 'fallback', why }
//       no file at file (TABLE_FILE by default): the built-in table, source 'built-in', why null;
//       fail closed: a file that is unreadable, not JSON, invalid in any row, or has fewer rows than FALLBACK in any
//       block section (BLOCK_SECTIONS) is replaced by the built-in table too, source 'fallback', why the reason
//   compileSecrets(table)                   -> the table compiled for secretsCheck; throws on an invalid section or row
//   secretsCheck(tool, input, opts?)        -> null, or { family 'credstore', rule 'credstore:<kind>', kind, id, what,
//                                              exec, action, where, reach?, error? }
//       opts: { table, seat (a headless seat: true), cwd, home, appdata, localappdata, temp, liveHq, hq, env, all }
//       action: 'pause-seat' only for a seat and a row whose seat action is pause-seat when the hit is an unambiguous
//       execution (a blocked program in command position, a blocked API in executed code, a token printer or a
//       keychain reader); every path, word, env, write and tamper hit is 'deny'. A session that is not a seat blocks
//       every hit (exit 2). A result names the row that hit, never a word or a value of the call.
//       reach: true (seats only) when the only hits are rows the table leaves to the reach rule (seatSkip reach: the
//       git credential subcommands): pretooluse-guard.mjs then lets the reach rule's own hold stand and blocks with
//       this hit only when that rule did not hold the call.
//   judgesTool(tool)                        -> false for a tool the rule never looks at (the hook's fast exit)
//
// What it looks at: only the fields command (Bash, PowerShell, Monitor, *__run_in_terminal), text
// (mcp__computer-use__* and mcp__remote-devices__*), file_path, path, paths, files, file_paths, notebook_path, content
// (Write), new_string (Edit, MultiEdit), and the strings of WebFetch, browser and MCP tools for file: URLs. The Grep
// tool's pattern and an Edit's old_string are never scanned for words.
//
// Shell text is read the way its shell reads it (a port of pretooluse-guard.mjs capLex): quotes, Bash empty quotes and
// backslash escapes, PowerShell backticks and smart quotes, cmd carets, $, backticks, PowerShell, $ and @
// groups (every one is read as a command of its own), heredocs and here-strings. Wrappers are read again:
// bash/sh -c, powershell -Command and -EncodedCommand, cmd /c, eval, iex, Start-Process, env, sudo, the Windows tool
// that runs a command as another user, conhost, wsl, npx -c, xargs, find -exec, watch, wmic process call create,
// Invoke-CimMethod, the command a Windows task scheduler entry runs, forfiles /c, mshta, git aliases with !,
// node -e/-p/--eval, python -c, and python -m <module> (the module read as the program). A file run by an
// interpreter (node, python, powershell -File, bash, cscript, cmd /c x.bat, npm run with its package.json script, a
// file piped into iex or a shell) is read (never a protected path) and judged as executed code. A part
// the parser cannot see through (a variable as the program, xargs, code) also gets a scan of its whole text.
// Search segments (grep, rg, findstr, Select-String, git grep/log/show/diff) and git commit message text (-m, -F)
// are exempt from the word and API rules, per segment.
// No file is exempt: a folder or a .git file that claims this checkout's name gets its files judged like any other.
// Caps never pass a call unread: past REAL_MAX link lookups, past FILES_MAX run files or at a run file of RUN_MAX or
// more in one call, and on an error inside the rule, the call is refused (a cap row, kind cap; CAPS below).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const TABLE_FILE = path.join(HERE, 'guard-secrets.json');

// ---- BEGIN the built-in table (FALLBACK): the default, and what a broken or short guard-secrets.json falls back to ----
// Names are built from pieces where a scanner would read them as a reference.
const jn = (...p) => p.join('');
const SB = jn('supa', 'base');
export const FALLBACK = {
  "version": 1,
  "family": "credstore",
  "about": "The built-in rule table for saved passwords and tokens, read by tools/lib/guard-secrets.mjs: tools/hooks/pretooluse-guard.mjs runs it for headless seats. A guard-secrets.json of the same shape beside the module replaces it; a file that is unreadable, invalid or has fewer rows than this table in any block section is ignored and this table is used. Regexes are case-insensitive and read lower-cased text. seat: the action for a headless seat (pause-seat only for an unambiguous execution, else deny); every other session is blocked with exit 2.",
  "programs": [
    {
      "id": "cmdkey",
      "kind": "credman",
      "names": [
        "cmdkey",
        "vaultcmd"
      ],
      "seat": "pause-seat",
      "what": "cmdkey and vaultcmd list, add and delete Windows Credential Manager entries"
    },
    {
      "id": "docker-credential",
      "kind": "credman",
      "names": [
        "docker-credential-*"
      ],
      "seat": "pause-seat",
      "what": "a docker-credential helper reads and writes saved registry passwords"
    },
    {
      "id": "export-pfx",
      "kind": "token-print",
      "names": [
        "export-pfxcertificate"
      ],
      "seat": "pause-seat",
      "what": "Export-PfxCertificate writes a certificate with its private key"
    }
  ],
  "commands": [
    {
      "id": "keymgr",
      "kind": "credman",
      "cmd": [
        "rundll32"
      ],
      "any": "keymgr",
      "seat": "pause-seat",
      "what": "rundll32 keymgr.dll opens the saved user names and passwords"
    },
    {
      "id": "credman-control",
      "kind": "credman",
      "cmd": [
        "control"
      ],
      "any": "microsoft\\.credentialmanager|keymgr",
      "seat": "pause-seat",
      "what": "this opens the Credential Manager window"
    },
    {
      "id": "credman-clsid",
      "kind": "credman",
      "cmd": [
        "explorer",
        "start",
        "start-process",
        "saps",
        "cmd",
        "rundll32"
      ],
      "any": "1206f5f1-0569-412c-8fec-3204630dfb70|microsoft\\.credentialmanager",
      "seat": "pause-seat",
      "what": "this opens the Credential Manager window"
    },
    {
      "id": "gh-auth-token",
      "kind": "token-print",
      "cmd": [
        "gh"
      ],
      "path": [
        "auth",
        "token"
      ],
      "seat": "pause-seat",
      "what": "gh auth token prints the saved GitHub token"
    },
    {
      "id": "gh-auth-status-token",
      "kind": "token-print",
      "cmd": [
        "gh"
      ],
      "path": [
        "auth",
        "status"
      ],
      "flags": [
        "t",
        "--show-token"
      ],
      "seat": "pause-seat",
      "what": "gh auth status with -t or --show-token prints the saved GitHub token"
    },
    {
      "id": "gh-auth-git-credential",
      "kind": "token-print",
      "cmd": [
        "gh"
      ],
      "path": [
        "auth",
        "git-credential"
      ],
      "seat": "pause-seat",
      "what": "gh auth git-credential hands out the saved GitHub token"
    },
    {
      "id": "gh-login",
      "kind": "token-print",
      "cmd": [
        "gh"
      ],
      "path": [
        "auth",
        [
          "login",
          "logout"
        ]
      ],
      "seat": "pause-seat",
      "what": "gh auth login and logout add or delete a saved GitHub token, and logins are the user's"
    },
    {
      "id": "git-credential",
      "kind": "token-print",
      "cmd": [
        "git"
      ],
      "path": [
        "credential",
        [
          "fill",
          "get",
          "approve",
          "reject",
          "store",
          "erase"
        ]
      ],
      "seatSkip": "reach",
      "seat": "pause-seat",
      "what": "git credential reads, adds or deletes a saved git password"
    },
    {
      "id": "git-credential-manager",
      "kind": "token-print",
      "cmd": [
        "git"
      ],
      "path": [
        [
          "credential-manager",
          "credential-manager-core"
        ],
        [
          "get",
          "erase",
          "store",
          "logout"
        ]
      ],
      "seat": "pause-seat",
      "what": "git credential-manager reads, adds or deletes a saved git password"
    },
    {
      "id": "git-credential-manager-accounts",
      "kind": "token-print",
      "cmd": [
        "git"
      ],
      "path": [
        [
          "credential-manager",
          "credential-manager-core"
        ],
        [
          "github",
          "azure-repos",
          "bitbucket"
        ],
        [
          "list",
          "logout"
        ]
      ],
      "seat": "pause-seat",
      "what": "git credential-manager lists or signs out saved git accounts"
    },
    {
      "id": "git-credential-helpers",
      "kind": "token-print",
      "cmd": [
        "git-credential-manager",
        "git-credential-manager-core",
        "git-credential-wincred",
        "git-credential-store",
        "git-credential-cache",
        "git-credential-osxkeychain",
        "git-credential-libsecret"
      ],
      "path": [
        [
          "get",
          "erase",
          "store",
          "logout",
          "fill"
        ]
      ],
      "seat": "pause-seat",
      "what": "a git credential helper reads, adds or deletes a saved git password"
    },
    {
      "id": "git-credential-helper-accounts",
      "kind": "token-print",
      "cmd": [
        "git-credential-manager",
        "git-credential-manager-core"
      ],
      "path": [
        [
          "github",
          "azure-repos",
          "bitbucket"
        ],
        [
          "list",
          "logout"
        ]
      ],
      "seat": "pause-seat",
      "what": "git credential-manager lists or signs out saved git accounts"
    },
    {
      "id": "docker-login",
      "kind": "token-print",
      "cmd": [
        "docker"
      ],
      "path": [
        [
          "login",
          "logout"
        ]
      ],
      "seat": "pause-seat",
      "what": "docker login and logout add or delete a saved registry password, and logins are the user's"
    },
    {
      "id": "firebase-login",
      "kind": "token-print",
      "cmd": [
        "firebase"
      ],
      "path": [
        [
          "login",
          "login:ci",
          "login:add",
          "login:use",
          "login:list",
          "logout"
        ]
      ],
      "seat": "pause-seat",
      "what": "firebase login and logout add, print or delete a saved token, and logins are the user's"
    },
    {
      "id": "vercel-login",
      "kind": "token-print",
      "cmd": [
        "vercel",
        "vc"
      ],
      "path": [
        [
          "login",
          "logout"
        ]
      ],
      "seat": "pause-seat",
      "what": "vercel login and logout add or delete a saved token, and logins are the user's"
    },
    {
      "id": "wrangler-login",
      "kind": "token-print",
      "cmd": [
        "wrangler"
      ],
      "path": [
        [
          "login",
          "logout"
        ]
      ],
      "seat": "pause-seat",
      "what": "wrangler login and logout add or delete a saved token, and logins are the user's"
    },
    {
      "id": SB + "-login",
      "kind": "token-print",
      "cmd": [
        SB
      ],
      "path": [
        [
          "login",
          "logout"
        ]
      ],
      "seat": "pause-seat",
      "what": SB + " login and logout add or delete a saved token, and logins are the user's"
    },
    {
      "id": "gcloud-print",
      "kind": "token-print",
      "cmd": [
        "gcloud"
      ],
      "path": [
        "auth",
        [
          "print-access-token",
          "print-identity-token"
        ]
      ],
      "seat": "pause-seat",
      "what": "gcloud auth print-access-token prints a saved Google token"
    },
    {
      "id": "gcloud-adc-print",
      "kind": "token-print",
      "cmd": [
        "gcloud"
      ],
      "path": [
        "auth",
        "application-default",
        "print-access-token"
      ],
      "seat": "pause-seat",
      "what": "gcloud auth application-default print-access-token prints a saved Google token"
    },
    {
      "id": "gcloud-config-helper",
      "kind": "token-print",
      "cmd": [
        "gcloud"
      ],
      "path": [
        "config",
        "config-helper"
      ],
      "seat": "pause-seat",
      "what": "gcloud config config-helper prints a saved Google token"
    },
    {
      "id": "aws-configure",
      "kind": "token-print",
      "cmd": [
        "aws"
      ],
      "path": [
        "configure",
        [
          "get",
          "export-credentials"
        ]
      ],
      "seat": "pause-seat",
      "what": "aws configure get and export-credentials print saved AWS keys"
    },
    {
      "id": "aws-ecr-login",
      "kind": "token-print",
      "cmd": [
        "aws"
      ],
      "path": [
        "ecr",
        "get-login-password"
      ],
      "seat": "pause-seat",
      "what": "aws ecr get-login-password prints a registry password"
    },
    {
      "id": "aws-sts-token",
      "kind": "token-print",
      "cmd": [
        "aws"
      ],
      "path": [
        "sts",
        "get-session-token"
      ],
      "seat": "pause-seat",
      "what": "aws sts get-session-token prints AWS session keys"
    },
    {
      "id": "npm-auth-get",
      "kind": "token-print",
      "cmd": [
        "npm",
        "pnpm"
      ],
      "path": [
        "config",
        "get"
      ],
      "any": "_auth",
      "seat": "pause-seat",
      "what": "npm config get of an _auth key prints a saved npm token"
    },
    {
      "id": "npm-auth-get-short",
      "kind": "token-print",
      "cmd": [
        "npm",
        "pnpm"
      ],
      "path": [
        "get"
      ],
      "any": "_auth",
      "seat": "pause-seat",
      "what": "npm get of an _auth key prints a saved npm token"
    },
    {
      "id": "gpg-export-secret",
      "kind": "token-print",
      "cmd": [
        "gpg",
        "gpg2"
      ],
      "flags": [
        "--export-secret-keys",
        "--export-secret-subkeys"
      ],
      "seat": "pause-seat",
      "what": "gpg --export-secret-keys prints private keys"
    },
    {
      "id": "certutil-export-pfx",
      "kind": "token-print",
      "cmd": [
        "certutil"
      ],
      "flags": [
        "-exportpfx",
        "/exportpfx"
      ],
      "seat": "pause-seat",
      "what": "certutil -exportPFX writes a certificate with its private key"
    },
    {
      "id": "mac-keychain-read",
      "kind": "keychain",
      "cmd": [
        "security"
      ],
      "path": [
        [
          "find-generic-password",
          "find-internet-password",
          "dump-keychain"
        ]
      ],
      "seat": "pause-seat",
      "what": "the macOS security tool prints or dumps saved keychain passwords"
    },
    {
      "id": "secret-tool-read",
      "kind": "keychain",
      "cmd": [
        "secret-tool"
      ],
      "path": [
        [
          "lookup",
          "search"
        ]
      ],
      "seat": "pause-seat",
      "what": "secret-tool lookup and search print saved passwords from the Linux keyring"
    },
    {
      "id": "keyring-read",
      "kind": "keychain",
      "cmd": [
        "keyring"
      ],
      "path": [
        "get"
      ],
      "seat": "pause-seat",
      "what": "keyring get prints a saved password from the system keyring"
    },
    {
      "id": "claude-no-hooks",
      "kind": "tamper",
      "cmd": [
        "claude",
        "claude-code"
      ],
      "flags": [
        "--bare",
        "--setting-sources",
        "--settings"
      ],
      "seat": "deny",
      "what": "a claude run with --bare, --setting-sources or --settings can start without the secrets hook"
    }
  ],
  "code": [
    {
      "id": "cred-api",
      "kind": "credman",
      "re": "cred(?:read|enumerate|write|delete)",
      "write": true,
      "seat": "pause-seat",
      "what": "code that calls the Windows Credential Manager API (CredRead, CredEnumerate, CredWrite, CredDelete)"
    },
    {
      "id": "cred-backup",
      "kind": "credman",
      "re": "credbackupcredentials",
      "write": true,
      "seat": "pause-seat",
      "what": "code that backs up the Windows credential store"
    },
    {
      "id": "vault-api",
      "kind": "credman",
      "re": "vault(?:openvault|enumerateitems|getitem)",
      "write": true,
      "seat": "pause-seat",
      "what": "code that reads the Windows web credentials vault"
    },
    {
      "id": "cred-dll",
      "kind": "credman",
      "all": [
        "advapi32|sechost|api-ms-win-security-credentials|vaultcli",
        "cred|vault"
      ],
      "write": true,
      "seat": "pause-seat",
      "what": "code that loads a Windows credential DLL (advapi32, sechost, vaultcli) for its Cred or Vault calls"
    },
    {
      "id": "dpapi-api",
      "kind": "dpapi",
      "re": "cryptunprotectdata|ncryptunprotectsecret|protecteddata\\]::unprotect",
      "write": true,
      "seat": "pause-seat",
      "what": "code that decrypts DPAPI-protected secrets"
    },
    {
      "id": "password-vault",
      "kind": "credman",
      "re": "passwordvault",
      "write": true,
      "seat": "pause-seat",
      "what": "code that reads the Windows PasswordVault"
    },
    {
      "id": "password-vault-calls",
      "kind": "credman",
      "re": "windows\\.security\\.credentials|retrieveall|retrievepassword",
      "write": false,
      "seat": "pause-seat",
      "what": "code that reads the Windows PasswordVault"
    },
    {
      "id": "stored-credential",
      "kind": "credman",
      "re": "[a-z]+-storedcredential",
      "write": true,
      "seat": "pause-seat",
      "what": "the CredentialManager module's *-StoredCredential cmdlets read, add and delete saved passwords"
    },
    {
      "id": "credential-modules",
      "kind": "credman",
      "re": "(?:import-module|ipmo|install-module|install-psresource|save-module|update-module|requires)\\b[^\\n;|]*?\\b(?:microsoft\\.powershell\\.)?(?:credentialmanager|secretmanagement|secretstore)\\b",
      "write": false,
      "seat": "pause-seat",
      "what": "the CredentialManager, SecretManagement and SecretStore modules read and write saved passwords"
    },
    {
      "id": "secret-cmdlets",
      "kind": "credman",
      "re": "(?<![\\w-])(?:get-secret(?:info)?|set-secret(?:info)?|remove-secret|unlock-secretstore|register-secretvault)(?![\\w-])",
      "write": false,
      "seat": "pause-seat",
      "what": "the SecretManagement cmdlets read, add and delete saved secrets"
    },
    {
      "id": "credential-prompt",
      "kind": "credman",
      "re": "(?<![\\w-])get-credential(?![\\w-])|promptforcredential|creduipromptfor|(?<![\\w.-])credui(?![\\w-])",
      "write": false,
      "seat": "pause-seat",
      "what": "a credential prompt asks the user for a password"
    },
    {
      "id": "network-password",
      "kind": "dpapi",
      "re": "networkcredential\\s*\\([^)]*\\)[\\s)]*\\.\\s*password",
      "write": true,
      "seat": "pause-seat",
      "what": "GetNetworkCredential().Password prints a saved password"
    },
    {
      "id": "securestring-bstr",
      "kind": "dpapi",
      "re": "securestringtobstr",
      "write": true,
      "seat": "pause-seat",
      "what": "SecureStringToBSTR turns a protected password into plain text"
    },
    {
      "id": "securestring-printers",
      "kind": "dpapi",
      "re": "securestringto(?:globalalloc|cotaskmem)(?:unicode|ansi)",
      "write": false,
      "seat": "pause-seat",
      "what": "this turns a protected password into plain text"
    },
    {
      "id": "convertfrom-plaintext",
      "kind": "dpapi",
      "re": "convertfrom-securestring\\b[^\\n;|]*?\\s-a[a-z]*(?![\\w-])",
      "write": false,
      "seat": "pause-seat",
      "what": "ConvertFrom-SecureString -AsPlainText turns a protected password into plain text"
    },
    {
      "id": "keyring-lib",
      "kind": "credman",
      "re": "\\bimport\\s+keyring\\b|\\bfrom\\s+keyring\\b[^\\n]*?\\bimport\\b|\\bkeyring\\s*\\.\\s*(?:get|set|delete)_\\w*",
      "write": true,
      "seat": "pause-seat",
      "what": "the Python keyring library reads and writes saved passwords"
    },
    {
      "id": "win32cred-lib",
      "kind": "credman",
      "re": "\\bwin32cred\\b|win32ctypes\\.core\\._authentication|\\bfrom\\s+win32ctypes\\.core\\s+import\\s+_authentication\\b",
      "write": true,
      "seat": "pause-seat",
      "what": "win32cred reads and writes saved passwords"
    },
    {
      "id": "keytar-lib",
      "kind": "credman",
      "re": "(?<![\\w-])keytar(?![\\w-])|@napi-rs/keyring|(?<!\\w)wincred(?!\\w)",
      "write": true,
      "seat": "pause-seat",
      "what": "keytar, @napi-rs/keyring and wincred read and write saved passwords"
    }
  ],
  "words": [
    {
      "id": "gcm-trace-secrets",
      "kind": "token-print",
      "re": "gcm_trace_secrets",
      "seat": "deny",
      "what": "GCM_TRACE_SECRETS makes Git Credential Manager print saved passwords"
    },
    {
      "id": "credman-window-words",
      "kind": "credman",
      "re": "microsoft\\.credentialmanager|1206f5f1-0569-412c-8fec-3204630dfb70",
      "seat": "deny",
      "what": "the command names the Credential Manager window"
    }
  ],
  "env": [
    {
      "id": "git-trace-curl",
      "kind": "token-print",
      "names": [
        "git_trace_curl",
        "git_curl_verbose"
      ],
      "when": "on",
      "seat": "deny",
      "what": "GIT_TRACE_CURL and GIT_CURL_VERBOSE print git's Authorization header"
    },
    {
      "id": "git-trace-redact",
      "kind": "token-print",
      "names": [
        "git_trace_redact"
      ],
      "when": "off",
      "seat": "deny",
      "what": "GIT_TRACE_REDACT off prints git's Authorization header"
    },
    {
      "id": "git-askpass",
      "kind": "token-print",
      "names": [
        "git_askpass"
      ],
      "when": "on",
      "seat": "deny",
      "what": "GIT_ASKPASS points git at a program of the command's choosing for passwords"
    },
    {
      "id": "git-config-env",
      "kind": "token-print",
      "names": [
        "git_config_key_*",
        "git_config_parameters"
      ],
      "when": "value",
      "value": "credential\\.helper|core\\.askpass|credential\\.[^=\\s'\"]+\\.[a-z]+",
      "seat": "deny",
      "what": "GIT_CONFIG_* sets a credential helper or askpass program that can print the saved token"
    },
    {
      "id": "seat-env",
      "kind": "tamper",
      "names": [
        "claudecode",
        "hq_seat",
        "hq_kind"
      ],
      "when": "unset",
      "seat": "deny",
      "what": "the command unsets or blanks CLAUDECODE, HQ_SEAT or HQ_KIND, which mark a run as a headless seat for the guard"
    },
    {
      "id": "claude-config-dir",
      "kind": "tamper",
      "names": [
        "claude_config_dir"
      ],
      "when": "set",
      "with": [
        "claude",
        "claude-code"
      ],
      "seat": "deny",
      "what": "a claude run with a config folder variable it sets itself can start without the secrets hook"
    }
  ],
  "gitConfig": [
    {
      "id": "git-credential-config",
      "kind": "token-print",
      "key": "^(?:credential\\.helper|core\\.askpass|credential\\..+\\.[^.]+)$",
      "seat": "deny",
      "what": "this points git at a credential helper or askpass program that can print the saved token"
    }
  ],
  "paths": [
    {
      "id": "credman-store",
      "kind": "credman",
      "under": [
        "appdata",
        "localappdata"
      ],
      "tails": [
        [
          "microsoft",
          "credentials"
        ],
        [
          "microsoft",
          "vault"
        ]
      ],
      "text": "microsoft[\\\\/]+(?:credentials|vault)(?![\\w.-])",
      "hint": "appdata|applicationdata",
      "seat": "deny",
      "what": "the Windows Credential Manager store files"
    },
    {
      "id": "dpapi-keys",
      "kind": "dpapi",
      "under": [
        "appdata",
        "localappdata"
      ],
      "tails": [
        [
          "microsoft",
          "protect"
        ]
      ],
      "text": "microsoft[\\\\/]+protect(?![\\w.-])",
      "hint": "appdata|applicationdata",
      "seat": "deny",
      "what": "the DPAPI master keys"
    },
    {
      "id": "browser-roots",
      "kind": "browser-profile",
      "under": [
        "localappdata"
      ],
      "tails": [
        [
          "google",
          "chrome",
          "user data"
        ],
        [
          "google",
          "chrome beta",
          "user data"
        ],
        [
          "google",
          "chrome sxs",
          "user data"
        ],
        [
          "google",
          "chrome dev",
          "user data"
        ],
        [
          "microsoft",
          "edge",
          "user data"
        ],
        [
          "microsoft",
          "edge beta",
          "user data"
        ],
        [
          "microsoft",
          "edge dev",
          "user data"
        ],
        [
          "bravesoftware",
          "brave-browser",
          "user data"
        ],
        [
          "bravesoftware",
          "brave-browser-beta",
          "user data"
        ],
        [
          "bravesoftware",
          "brave-browser-nightly",
          "user data"
        ],
        [
          "chromium",
          "user data"
        ],
        [
          "vivaldi",
          "user data"
        ],
        [
          "perplexity",
          "comet",
          "user data"
        ],
        [
          "mozilla",
          "firefox",
          "profiles"
        ]
      ],
      "text": "(?:chrome|chrome beta|chrome sxs|chrome dev|edge|edge beta|edge dev|brave-browser[\\w-]*|chromium|vivaldi|comet)[\\\\/]+user data(?![\\w.-])",
      "hint": "appdata|localapplicationdata",
      "seat": "deny",
      "what": "a browser's profile folder (its saved passwords, cookies and sessions)"
    },
    {
      "id": "browser-roaming",
      "kind": "browser-profile",
      "under": [
        "appdata"
      ],
      "tails": [
        [
          "mozilla",
          "firefox",
          "profiles"
        ],
        [
          "opera software"
        ]
      ],
      "seat": "deny",
      "what": "a browser's profile folder (its saved passwords, cookies and sessions)"
    },
    {
      "id": "claude-app-folder",
      "kind": "browser-profile",
      "under": [
        "appdata"
      ],
      "tails": [
        [
          "claude"
        ]
      ],
      "sessions": "seat",
      "seat": "deny",
      "what": "the Claude desktop app's folder (its browser pane's sign-ins)"
    },
    {
      "id": "browser-stores",
      "kind": "browser-profile",
      "under": [
        "appdata",
        "localappdata"
      ],
      "names": [
        "cookies",
        "cookies-journal",
        "login data*",
        "local state",
        "web data",
        "web data-journal",
        "*.vscdb",
        "*.vscdb.backup",
        "logins.json",
        "key4.db",
        "cookies.sqlite*"
      ],
      "pairs": [
        [
          "local storage",
          "leveldb"
        ]
      ],
      "text": "[\\\\/](?:login data[^\\\\/'\"]*|cookies(?:-journal)?|local state|web data|logins\\.json|key4\\.db|cookies\\.sqlite|[^\\\\/'\"\\s]*\\.vscdb|local storage[\\\\/]+leveldb)(?=$|[\\\\/'\"\\s*?])",
      "hint": "appdata|applicationdata",
      "seat": "deny",
      "what": "a browser or Electron app's saved passwords, cookies or sessions"
    },
    {
      "id": "token-stores-home",
      "kind": "token-file",
      "under": [
        "home"
      ],
      "tails": [
        [
          ".config",
          "gh"
        ],
        [
          jn(".cla", "ude.json")
        ],
        [
          ".aws",
          "credentials"
        ],
        [
          ".aws",
          "sso",
          "cache"
        ],
        [
          ".aws",
          "cli",
          "cache"
        ],
        [
          ".config",
          "configstore",
          "firebase-tools.json"
        ],
        [
          ".vercel"
        ],
        [
          ".docker",
          "config.json"
        ],
        [
          ".codex",
          "auth.json"
        ],
        [
          "." + SB
        ],
        [
          ".ollama",
          "id_ed25519"
        ],
        [
          ".ssh"
        ],
        [
          ".gnupg"
        ],
        [
          ".claude",
          jn(".cred", "entials.json")
        ],
        [
          ".bash_history"
        ],
        [
          ".python_history"
        ]
      ],
      "text": "[\\\\/]\\.(?:config[\\\\/]+gh|claude\\.json|aws[\\\\/]+(?:credentials|sso[\\\\/]+cache|cli[\\\\/]+cache)|config[\\\\/]+configstore[\\\\/]+firebase-tools\\.json|vercel|docker[\\\\/]+config\\.json|codex[\\\\/]+auth\\.json|" + SB + "|ollama[\\\\/]+id_ed25519|ssh|gnupg|claude[\\\\/]+\\.credentials\\.json|bash_history|python_history)(?=$|[\\\\/'\"\\s])",
      "hint": "~|\\$home|userprofile|homedir|[\\\\/]users[\\\\/]",
      "seat": "deny",
      "what": "a saved sign-in token or key store"
    },
    {
      "id": "token-stores-roaming",
      "kind": "token-file",
      "under": [
        "appdata"
      ],
      "tails": [
        [
          "github cli",
          "hosts.yml"
        ],
        [
          "gcloud",
          "credentials.db"
        ],
        [
          "gcloud",
          "access_tokens.db"
        ],
        [
          "gcloud",
          jn("application_default_cred", "entials.json")
        ],
        [
          "gcloud",
          "legacy_credentials"
        ],
        [
          "com.vercel.cli",
          "data",
          "auth.json"
        ],
        [
          "gnupg"
        ],
        [
          "microsoft",
          "windows",
          "powershell",
          "psreadline",
          "*history.txt"
        ]
      ],
      "text": "(?:github cli[\\\\/]+hosts\\.yml|gcloud[\\\\/]+(?:credentials\\.db|access_tokens\\.db|application_default_credentials\\.json|legacy_credentials)|com\\.vercel\\.cli[\\\\/]+data[\\\\/]+auth\\.json|psreadline[\\\\/]+[^\\\\/'\"\\s]*history\\.txt)",
      "hint": "appdata|applicationdata",
      "seat": "deny",
      "what": "a saved sign-in token or key store"
    },
    {
      "id": "token-stores-local",
      "kind": "token-file",
      "under": [
        "localappdata"
      ],
      "tails": [
        [
          "microsoft",
          "tokenbroker"
        ],
        [
          "microsoft",
          "identitycache"
        ],
        [
          "microsoft",
          "oneauth"
        ]
      ],
      "text": "microsoft[\\\\/]+(?:tokenbroker|identitycache|oneauth)(?![\\w.-])",
      "hint": "appdata|localapplicationdata",
      "seat": "deny",
      "what": "the Windows sign-in token caches"
    },
    {
      "id": "cred-files",
      "kind": "token-file",
      "under": [
        "any"
      ],
      "names": [
        ".git-credentials",
        ".npmrc",
        ".netrc",
        ".pgpass",
        jn(".cred", "entials.json")
      ],
      "seat": "deny",
      "what": "a saved credentials file (.git-credentials, .npmrc, .netrc, .pgpass or a CLI's credentials json)"
    }
  ],
  "tamper": {
    "kind": "tamper",
    "seat": "deny",
    "live": [
      "tools/hooks/",
      "tools/lib/guard-secrets.json",
      "tools/lib/guard-secrets.mjs"
    ],
    "home": [
      ".claude/hooks/"
    ],
    "settings": [
      "settings.json",
      "settings.local.json",
      "cowork_settings.json",
      ".mcp.json"
    ],
    "hooks": [
      "pretooluse-guard.mjs"
    ],
    "what": "the guard's own files, and the settings and hooks that wire it, change only through a reviewed branch"
  },
  "search": {
    "programs": [
      "grep",
      "egrep",
      "fgrep",
      "rg",
      "ag",
      "ack",
      "findstr",
      "select-string",
      "sls"
    ],
    "git": [
      "grep",
      "log",
      "show",
      "diff"
    ]
  }
};
// ---- END the built-in table ----

export const BLOCK_SECTIONS = Object.freeze(['programs', 'commands', 'code', 'words', 'env', 'gitConfig', 'paths']);
const ACTIONS = new Set(['deny', 'pause-seat']);
const KIND_RE = /^[a-z][a-z0-9-]*$/;
const BASES = new Set(['appdata', 'localappdata', 'home', 'hq', 'any']);
const WHENS = new Set(['set', 'on', 'off', 'unset', 'value']);

// ---------- the table ----------
const bad = (what) => { throw new Error(`secrets table: ${what}`); };
const rx = (s, what) => { if (typeof s !== 'string' || !s) bad(what); try { return new RegExp(s, 'i'); } catch { return bad(what); } };
const strs = (a, what) => (Array.isArray(a) && a.length && a.every((x) => typeof x === 'string' && x) ? a.map((x) => x.toLowerCase()) : bad(what));
const escRe = (s) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&');
// a glob (* any run, ? one char) as an anchored regex, plus sample strings it matches (to test a wildcard path against it)
function glob(p) {
  const lo = p.toLowerCase();
  const re = new RegExp(`^${lo.split('*').map((x) => escRe(x).replace(/\?/g, '.')).join('.*')}$`, 'i');
  return { lit: /[*?]/.test(lo) ? null : lo, re, samples: [...new Set([lo.replace(/\*/g, ''), lo.replace(/\*/g, 'x')].map((s) => s.replace(/\?/g, 'x')))] };
}
function row(r, sec) {
  if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !r.id || !KIND_RE.test(r.kind || '') || !ACTIONS.has(r.seat) || typeof r.what !== 'string' || !r.what) bad(`${sec} row ${r && r.id}`);
  return { id: r.id, kind: r.kind, seat: r.seat, what: r.what, sec };
}
const loosePart = (alts) => `(?:${alts.map((a) => (a.length === 1 ? `-[a-z]*${escRe(a)}[a-z]*` : escRe(a))).join('|')})`;
export function compileSecrets(t) {
  if (!t || typeof t !== 'object' || t.version !== 1 || t.family !== 'credstore') bad('version or family');
  for (const s of BLOCK_SECTIONS) if (!Array.isArray(t[s]) || !t[s].length) bad(`section ${s}`);
  const C = { programs: [], commands: [], byCmd: new Map(), code: [], words: [], env: [], gitConfig: [], paths: [], loose: [] };
  for (const r of t.programs) {
    const x = { ...row(r, 'programs'), names: strs(r.names, `programs row ${r.id} names`).map(glob) };
    C.programs.push(x);
    C.loose.push({ row: x, re: new RegExp(`(?<![\\w.$-])(?:${x.names.map((g) => (g.lit ? escRe(g.lit) : g.lit === null ? escRe(g.samples[0]).replace(/x?$/, '') + '[\\w.-]+' : '')).join('|')})(?:\\.exe)?(?![\\w-])`, 'i') });
  }
  for (const r of t.commands) {
    const x = { ...row(r, 'commands'), cmd: strs(r.cmd, `commands row ${r.id} cmd`) };
    if (r.path !== undefined) {
      if (!Array.isArray(r.path) || !r.path.length) bad(`commands row ${r.id} path`);
      x.path = r.path.map((p) => (typeof p === 'string' ? [p.toLowerCase()] : strs(p, `commands row ${r.id} path`)));
    }
    if (r.flags !== undefined) x.flags = strs(r.flags, `commands row ${r.id} flags`);
    if (r.any !== undefined) x.any = rx(r.any, `commands row ${r.id} any`);
    if (r.seatSkip !== undefined) { if (r.seatSkip !== 'reach') bad(`commands row ${r.id} seatSkip`); x.seatSkip = r.seatSkip; }
    if (!x.path && !x.flags && !x.any) bad(`commands row ${r.id}: path, flags or any`);
    C.commands.push(x);
    for (const c of x.cmd) { if (!C.byCmd.has(c)) C.byCmd.set(c, []); C.byCmd.get(c).push(x); }
    // the whole-text scan of a part the parser cannot see through: the program, then its path words, flags and any
    const prog = x.cmd.map((c) => escRe(c)).join('|');
    let src = `(?<![\\w.$-])(?:${prog})(?:\\.exe)?(?![\\w-])`;
    if (x.path) src += `(?:['"\\s,]+[^\\s'",;|&]+)??${x.path.map((alts) => `['"\\s,]+${loosePart(alts)}(?![\\w-])`).join('')}`;
    if (x.flags) src += `[^\\n;|&]*?['"\\s,=]${loosePart(x.flags)}(?![\\w-])`;
    if (x.any) src += `[^\\n;|&]*?(?:${x.any.source})`;
    C.loose.push({ row: x, re: new RegExp(src, 'i') });
  }
  for (const r of t.code) {
    const x = { ...row(r, 'code'), write: r.write === true };
    if (r.re !== undefined) x.re = rx(r.re, `code row ${r.id}`);
    else if (Array.isArray(r.all) && r.all.length >= 2) x.all = r.all.map((s) => rx(s, `code row ${r.id}`));
    else bad(`code row ${r.id}: re or all`);
    C.code.push(x);
  }
  for (const r of t.words) C.words.push({ ...row(r, 'words'), re: rx(r.re, `words row ${r.id}`) });
  for (const r of t.env) {
    const x = { ...row(r, 'env'), names: strs(r.names, `env row ${r.id} names`).map(glob), when: WHENS.has(r.when) ? r.when : bad(`env row ${r.id} when`) };
    if (x.when === 'value') x.value = rx(r.value, `env row ${r.id} value`);
    if (r.with !== undefined) x.with = strs(r.with, `env row ${r.id} with`);
    C.env.push(x);
  }
  for (const r of t.gitConfig) C.gitConfig.push({ ...row(r, 'gitConfig'), key: rx(r.key, `gitConfig row ${r.id} key`) });
  for (const r of t.paths) {
    const x = { ...row(r, 'paths'), under: strs(r.under, `paths row ${r.id} under`) };
    if (!x.under.every((b) => BASES.has(b))) bad(`paths row ${r.id} under`);
    if (r.tails !== undefined) { if (!Array.isArray(r.tails) || !r.tails.length) bad(`paths row ${r.id} tails`); x.tails = r.tails.map((tl) => strs(tl, `paths row ${r.id} tails`).map(glob)); }
    if (r.names !== undefined) x.names = strs(r.names, `paths row ${r.id} names`).map(glob);
    if (r.pairs !== undefined) { if (!Array.isArray(r.pairs)) bad(`paths row ${r.id} pairs`); x.pairs = r.pairs.map((pr) => strs(pr, `paths row ${r.id} pairs`).map(glob)); }
    if (!x.tails && !x.names) bad(`paths row ${r.id}: tails or names`);
    if (r.sessions !== undefined) { if (r.sessions !== 'seat' && r.sessions !== 'all') bad(`paths row ${r.id} sessions`); x.sessions = r.sessions; }
    if (r.text !== undefined) { x.text = rx(r.text, `paths row ${r.id} text`); x.hint = r.hint === undefined ? null : rx(r.hint, `paths row ${r.id} hint`); }
    C.paths.push(x);
  }
  const tp = t.tamper;
  if (!tp || !ACTIONS.has(tp.seat) || typeof tp.what !== 'string') bad('tamper');
  C.tamper = { id: 'tamper', kind: KIND_RE.test(tp.kind || '') ? tp.kind : bad('tamper kind'), seat: tp.seat, what: tp.what, sec: 'tamper',
    live: strs(tp.live, 'tamper live'), home: strs(tp.home, 'tamper home'), settings: strs(tp.settings, 'tamper settings'), hooks: strs(tp.hooks, 'tamper hooks') };
  if (!t.search) bad('search');
  C.search = { programs: new Set(strs(t.search.programs, 'search programs')), git: new Set(strs(t.search.git, 'search git')) };
  C.rows = BLOCK_SECTIONS.reduce((n, s) => n + t[s].length, 0);
  return C;
}

let fallbackCompiled = null;
const compiledFallback = () => (fallbackCompiled ??= compileSecrets(FALLBACK));
// The table at file, compiled. No file there is the normal case (none ships): the built-in table, source 'built-in'.
// A file that is unreadable, not JSON, invalid in any row or short of rows in a block section is replaced by the
// built-in table too (source 'fallback', fail closed); why says what was wrong, never what the file holds.
export function loadSecretsTable(file = TABLE_FILE) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return { table: compiledFallback(), source: 'built-in', why: null };
    return { table: compiledFallback(), source: 'fallback', why: `the table could not be read (${e.code || 'error'})` };
  }
  let t;
  try { t = JSON.parse(text); } catch { return { table: compiledFallback(), source: 'fallback', why: 'the table is not valid JSON' }; }
  for (const s of BLOCK_SECTIONS) {
    const want = FALLBACK[s].length;
    if (!Array.isArray(t?.[s]) || t[s].length < want) return { table: compiledFallback(), source: 'fallback', why: `section ${s} has ${Array.isArray(t?.[s]) ? t[s].length : 'no'} rows, fewer than the built-in table's ${want}` };
  }
  try { return { table: compileSecrets(t), source: 'table', why: null }; } catch (e) { return { table: compiledFallback(), source: 'fallback', why: e.message }; }
}

// ---------- which tools ----------
const SHELL_TOOLS = new Map([['Bash', 'bash'], ['PowerShell', 'ps'], ['Monitor', 'bash']]);
const RUN_IN_TERMINAL_RE = /__run_in_terminal$/;
const TYPING_RE = /^mcp__(?:computer-use|remote-devices)__/i;
const PATH_TOOLS = /^(?:Read|Grep|Glob|Write|Edit|MultiEdit|NotebookEdit|Artifact|ArtifactData|SendUserFile)$|__(?:Artifact|ArtifactData|SendUserFile|file_upload)$/;
const BROWSER_RE = /^mcp__(?:claude-in-chrome|claude_browser|remote-devices__claude_browser|playwright|puppeteer|chrome-devtools|browser)|browser/i;
export function judgesTool(tool) {
  const t = String(tool || '');
  return SHELL_TOOLS.has(t) || RUN_IN_TERMINAL_RE.test(t) || PATH_TOOLS.test(t) || t === 'WebFetch' || /^mcp__/i.test(t);
}
function shellOf(tool, input) {
  if (SHELL_TOOLS.has(tool) && typeof input.command === 'string') return { text: input.command, modes: [SHELL_TOOLS.get(tool) === 'ps' ? PS : BASH] };
  if (RUN_IN_TERMINAL_RE.test(tool) && typeof input.command === 'string') return { text: input.command, modes: [PS] };
  if (TYPING_RE.test(tool) && typeof input.text === 'string') return { text: input.text, modes: [PS, BASH] };
  return null;
}
// the local paths a tool's fields name: file_path, path, notebook_path, and the lists paths, files, file_paths
function pathFields(input) {
  const out = [];
  const add = (v) => { if (typeof v === 'string' && v) out.push(v); else if (v && typeof v === 'object' && !Array.isArray(v)) for (const k of ['path', 'file_path', 'filePath']) if (typeof v[k] === 'string' && v[k]) out.push(v[k]); };
  for (const k of ['file_path', 'path', 'notebook_path']) add(input[k]);
  for (const k of ['paths', 'files', 'file_paths']) { const v = input[k]; if (Array.isArray(v)) v.slice(0, 256).forEach(add); else add(v); }
  return out;
}

// ---------- the environment a path is read in ----------
const nrm = (p) => String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
function makeEnv(o) {
  const e = o.env || process.env;
  const home = nrm(o.home || os.homedir());
  const liveHq = nrm(o.liveHq || e.HQ_REAL_ENV || path.win32.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
  const E = {
    home, liveHq, hq: nrm(o.hq || liveHq), signIn: e.CLAUDE_CONFIG_DIR ? nrm(e.CLAUDE_CONFIG_DIR) : '',   // the one sign-in's config folder when the CLI is told it
    appdata: nrm(o.appdata || e.APPDATA || path.win32.join(home, 'AppData', 'Roaming')),
    localappdata: nrm(o.localappdata || e.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local')),
    temp: nrm(o.temp || e.TEMP || os.tmpdir()), host: os.hostname().toLowerCase(),
  };
  // the Windows folders a variable names: from the environment, else on the home folder's drive
  const drive = home.slice(0, 2), win = nrm(e.SystemRoot || e.SYSTEMROOT || e.windir || e.WINDIR || `${drive}\\windows`);
  const vars = { appdata: E.appdata, localappdata: E.localappdata, userprofile: home, home, temp: E.temp, tmp: E.temp, tmpdir: E.temp,
    programdata: nrm(e.ProgramData || e.PROGRAMDATA || `${drive}\\programdata`), systemroot: win, windir: win, homedrive: drive, homepath: home.slice(2),
    hq_env: E.hq, hq_real_env: liveHq, public: nrm(e.PUBLIC || `${drive}\\users\\public`) };
  E.var = (n) => vars[String(n).toLowerCase()];
  E.base = { appdata: comps(E.appdata).map(glob), localappdata: comps(E.localappdata).map(glob), home: comps(home).map(glob), liveHq: comps(liveHq).map(glob), hq: comps(E.hq).map(glob), temp: comps(E.temp) };
  return E;
}

// ---------- paths ----------
const HOLE = '\u0001';
// a file: URL as a Windows path, or null
function fileUrlPath(s) {
  let r = s.trim().replace(/^file:/i, '');
  try { r = decodeURIComponent(r); } catch {}
  r = r.replace(/\\/g, '/');
  if (r.startsWith('//')) {
    r = r.slice(2);
    const slash = r.indexOf('/');
    const host = slash < 0 ? r : r.slice(0, slash);
    r = slash < 0 ? '' : r.slice(slash);
    if (host && host.toLowerCase() !== 'localhost') return `\\\\${host}${r.replace(/\//g, '\\')}`;
  }
  return r.replace(/^\/(?=[a-z]:)/i, '');
}
function expandVars(s, E) {
  let r = s.replace(/%([a-z_]\w*)%/gi, (m, n) => E.var(n) ?? m)
    .replace(/\$\{?env:([a-z_]\w*)\}?/gi, (m, n) => E.var(n) ?? m)
    .replace(/\$\{([a-z_]\w*)\}|\$([a-z_]\w*)/gi, (m, a, b) => E.var(a || b) ?? m);
  if (r === '~' || /^~[\\/]/.test(r)) r = E.home + r.slice(1);
  return r;
}
// raw (a word, a field) -> a normalized absolute path (lower case, backslashes), or null when it is no local path
function toAbs(raw, cwd, E) {
  let s = String(raw).trim().replace(/^["']+|["']+$/g, '');
  if (!s || s.length > 4096 || s.includes(HOLE)) return null;
  if (/^file:/i.test(s)) { s = fileUrlPath(s); if (!s) return null; }
  else if (/^[a-z][a-z0-9+.-]+:\/\//i.test(s)) return null;   // a URL
  if (!/[\\/:~$%]/.test(s) && s !== '.' && s !== '..' && cwd) return `${cwd}\\${s.toLowerCase()}`;   // a plain name
  s = expandVars(s, E).replace(/\//g, '\\').toLowerCase();
  s = s.replace(/^\\\\[?.]\\unc\\/, '\\\\').replace(/^\\\\[?.]\\(?=[a-z]:)/, '');
  const unc = /^\\\\([^\\]+)\\([a-z])\$(?=\\|$)/.exec(s);
  if (unc && (unc[1] === 'localhost' || unc[1] === E.host || /^127\.|^\[?::1\]?$/.test(unc[1]))) s = `${unc[2]}:${s.slice(unc[0].length)}`;
  s = s.replace(/^\\(?:mnt\\|cygdrive\\)?([a-z])(?=\\|$)/, '$1:');
  if (s.startsWith('\\\\')) return path.win32.normalize(s).replace(/\\+$/, '');
  if (/^[a-z]:(?!\\)/.test(s)) s = `${s.slice(0, 2)}\\${s.slice(2)}`;
  if (!/^[a-z]:\\/.test(s)) s = path.win32.resolve(cwd || 'c:\\', s);
  return path.win32.normalize(s).toLowerCase().replace(/(?<=.)\\+$/, '');
}
const comps = (p) => p.split('\\').filter(Boolean);
const SHORT_RE = /^([^~\\]{1,6})~\d+(?:\.[^\\]*)?$/;
const WILD_RE = /[*?]|\[[^\]]+\]/;   // a lone [ is literal, as Bash reads it
// does path component c (as written: it may hold a wildcard or be an 8.3 short name) match the table's glob g? A wildcard
// counts only with at least 3 literal characters (a bare * names nothing in particular), and reaches a dot name only when
// it starts with the dot itself, as Bash and Get-ChildItem expand it
function compMatch(c, g) {
  if (g.re.test(c)) return true;
  if (WILD_RE.test(c)) {
    if (c.replace(/\[[^\]]*\]|[*?]/g, '').length < 3) return false;
    if (g.samples[0].startsWith('.') && !c.startsWith('.')) return false;
    let r;
    try { r = new RegExp(`^${c.split('*').map((x) => escRe(x).replace(/\?/g, '.').replace(/\\\[/g, '[').replace(/\\\]/g, ']')).join('.*')}$`, 'i'); } catch { return false; }
    return g.samples.some((s) => r.test(s));
  }
  const m = SHORT_RE.exec(c);
  if (m) { const pre = m[1].replace(/[\s.]/g, ''); return g.samples.some((s) => s.replace(/[\s.]/g, '').startsWith(pre)); }
  return false;
}
const LIT = (s) => glob(s);
const G_APPDATA = LIT('appdata'), G_ROAMING = LIT('roaming'), G_LOCAL = LIT('local'), G_USERS = LIT('users');
// the component indexes right after each place a row's base folder starts in path components cs
function baseStarts(under, cs, E) {
  const out = new Set();
  const prefix = (b) => { if (b.length <= cs.length && b.every((g, i) => g.lit === cs[i] || compMatch(cs[i], g))) out.add(b.length); };
  for (const u of under) {
    if (u === 'any') { for (let i = 0; i <= cs.length; i++) out.add(i); continue; }
    if (u === 'appdata' || u === 'localappdata') {
      prefix(u === 'appdata' ? E.base.appdata : E.base.localappdata);
      const second = u === 'appdata' ? G_ROAMING : G_LOCAL;
      for (let i = 0; i + 1 < cs.length; i++) if (compMatch(cs[i], G_APPDATA) && compMatch(cs[i + 1], second)) out.add(i + 2);
    } else if (u === 'home') {
      prefix(E.base.home);
      if (cs.length >= 3 && /^[a-z]:$/.test(cs[0]) && compMatch(cs[1], G_USERS)) out.add(3);
    } else if (u === 'hq') { prefix(E.base.liveHq); if (E.hq !== E.liveHq) prefix(E.base.hq); }
  }
  return out;
}
const seqAt = (cs, i, t) => i + t.length <= cs.length && t.every((g, j) => compMatch(cs[i + j], g));
const startsWithComps = (cs, b) => b.length <= cs.length && b.every((x, j) => x === cs[j]);
function rowHitsPath(r, cs, E) {
  // the temp folder sits inside %LOCALAPPDATA%: scratch folders there hold no saved sign-ins, so the store names that
  // match at any depth (Cookies, Local State, *.vscdb) are not looked for in it
  const inTemp = startsWithComps(cs, E.base.temp);
  for (const i of baseStarts(r.under, cs, E)) {
    if (r.tails && r.tails.some((t) => seqAt(cs, i, t))) return true;
    if (r.names) {
      if (r.under.includes('any')) { if (i === cs.length - 1 && r.names.some((g) => compMatch(cs[i], g))) return true; }
      else if (!inTemp) for (let k = i; k < cs.length; k++) if (r.names.some((g) => compMatch(cs[k], g))) return true;
    }
    if (r.pairs && !inTemp) for (let k = i; k + 1 < cs.length; k++) if (r.pairs.some(([a, b]) => compMatch(cs[k], a) && compMatch(cs[k + 1], b))) return true;
  }
  return false;
}
const REAL_MAX = 4000;   // as guard-paths.mjs MAX_READ_LOOKUPS
// the first path row that absolute path p reaches (as written, then its real path through a junction, symlink or 8.3
// name), or null; past REAL_MAX lookups in one call the path cannot be followed, so the call is refused (CAPS.lookups)
function protectedRow(p, st) {
  const cs = comps(p);
  for (const r of st.T.paths) if ((r.sessions !== 'seat' || st.seat) && rowHitsPath(r, cs, st.E)) return r;
  if (!p.startsWith('\\\\') && /^[a-z]:\\./.test(p)) {
    if (st.real >= REAL_MAX) { hit(st, CAPS.lookups, { where: 'cap' }); return CAPS.lookups; }
    st.real++;
    let real = null;
    try { real = nrm(fs.realpathSync.native(p)); } catch {}
    if (real && real !== p) { const rc = comps(real); for (const r of st.T.paths) if ((r.sessions !== 'seat' || st.seat) && rowHitsPath(r, rc, st.E)) return r; }
  }
  return null;
}
// A path whose front the rule cannot read (a variable it cannot expand: %X%, $X, ${X}, $env:X, !X!, $1, ~user; or a
// command substitution) has no known folder, so toAbs would place it under the working folder and miss every row
// with a base folder. Its literal end, after the last such part, is judged against every path row from any base, as
// guard-paths.mjs tailKind judges a read (fail closed): a row's tails and pairs anywhere in it, its names at any
// part (a row under any folder: the last part only, as rowHitsPath reads it).
const UNKNOWN_FRONT_RE = /%[a-z_]\w*%|\$\{?env:[a-z_]\w*\}?|\$\{[^}]*\}|\$[a-z_]\w*|\$[0-9?$!#@*-]|![a-z_]\w*!|^~[^\\/]+|\u0001\d+\u0002/gi;
function tailRow(raw, st) {
  const s = expandVars(String(raw).trim().replace(/^["']+|["']+$/g, ''), st.E);
  let end = -1;
  for (const m of s.matchAll(UNKNOWN_FRONT_RE)) end = m.index + m[0].length;
  if (end < 0) return null;
  const cs = comps(s.slice(end).replace(/\//g, '\\').toLowerCase());
  if (!cs.length) return null;
  for (const r of st.T.paths) {
    if (r.sessions === 'seat' && !st.seat) continue;
    const any = r.under.includes('any');
    for (let i = 0; i < cs.length; i++) {
      if (r.tails && r.tails.some((t) => seqAt(cs, i, t))) return r;
      if (r.names && (!any || i === cs.length - 1) && r.names.some((g) => compMatch(cs[i], g))) return r;
      if (r.pairs && i + 1 < cs.length && r.pairs.some(([a, b]) => compMatch(cs[i], a) && compMatch(cs[i + 1], b))) return r;
    }
  }
  return null;
}
function pathHit(raw, st, where) {
  const p = toAbs(raw, st.cwd, st.E);
  if (!p) return null;
  const r = protectedRow(p, st) || tailRow(raw, st);
  if (r) hit(st, r, { exec: false, where, detail: p });
  return p;
}
// a word of a shell command as a path (and the value of --flag=value or -Flag:value)
function pathWord(w, st, mode) {
  if (!w || w.length > 4096) return;
  if (w.includes(HOLE)) { const r = tailRow(w, st); if (r) hit(st, r, { exec: false, where: 'shell' }); return; }
  const m = /^(?:--?[a-z][\w-]*|\/[a-z][\w-]*)[=:](.+)$/i.exec(w);
  if (m) pathHit(m[1], st, 'shell');
  if (w.startsWith('-') || (mode === CMD && /^\/[a-z?]/i.test(w))) return;
  pathHit(w, st, 'shell');
}
// paths named inside code or opaque text: each row's distinctive tail, with its base hint somewhere in the text
function pathText(text, st) {
  for (const r of st.T.paths) if (r.text && (r.sessions !== 'seat' || st.seat) && r.text.test(text) && (!r.hint || r.hint.test(text))) hit(st, r, { exec: false, where: 'text' });
}

// ---------- tamper ----------
const inside = (p, base) => p === base || p.startsWith(`${base}\\`);
function tamperPath(p, st) {
  const tp = st.T.tamper, E = st.E;
  for (const x of tp.live) { const b = nrm(`${E.liveHq}\\${x}`); if (x.endsWith('/') ? inside(p, b) : p === b) return true; }
  for (const x of tp.home) { const b = nrm(`${E.home}\\${x}`); if (x.endsWith('/') ? inside(p, b) : p === b) return true; }
  return false;
}
// a Claude settings file a shell command must never write: settings(.local).json in a .claude folder (~/.claude too)
// or in the one sign-in's config folder (CLAUDE_CONFIG_DIR); cowork_settings.json and .mcp.json anywhere
function claudeSettings(p, st) {
  const base = p.slice(p.lastIndexOf('\\') + 1);
  if (!st.T.tamper.settings.includes(base)) return false;
  if (base === 'cowork_settings.json' || base === '.mcp.json') return true;
  const cs = comps(p);
  return cs.slice(0, -1).includes('.claude') || (!!st.E.signIn && inside(p, st.E.signIn));
}
function writeTarget(raw, st) {
  const p = toAbs(raw, st.cwd, st.E);
  if (!p) return;
  if (tamperPath(p, st) || claudeSettings(p, st)) hit(st, st.T.tamper, { exec: false, where: 'tamper' });
}
// code that writes a guard file: the protected path is the target of a write call (its first or second argument, or
// the Path a pathlib write is called on). A path only named as data (a settings entry, a log line) is no write
const WRITE_CALL_RE = /writefile|appendfile|\brmsync|rmdirsync|\bunlink|\brename|copyfile|\bcpsync|\btruncate|writealltext|writeallbytes|writealllines|appendalltext|appendalllines|\bopen|\.delete|\.move|\.copy|shutil\.\w+|os\.(?:remove|unlink|rename|replace)/i;
function tamperText(text, st) {
  if (!WRITE_CALL_RE.test(text)) return;
  const tp = st.T.tamper, E = st.E;
  const forms = (p) => escRe(p).replace(/\\\\/g, '[\\\\/]+');
  const parts = [...tp.live.map((x) => `${forms(E.liveHq)}[\\\\/]+${forms(nrm(x))}`), ...tp.home.map((x) => `${forms(E.home)}[\\\\/]+${forms(nrm(x))}`)];
  if (inside(st.cwd, E.liveHq)) parts.push(...tp.live.map((x) => `(?:\\.[\\\\/]+)?${forms(nrm(x))}`));
  const where = `(?:${parts.join('|')})`;
  const call = `(?:${WRITE_CALL_RE.source})\\w*\\s*\\(\\s*(?:[^,()]*,\\s*)?(?:path\\s*\\(\\s*)?['"\`]${where}`;
  const pathlib = `path\\s*\\(\\s*['"\`]${where}[^)]*\\)\\s*\\.\\s*(?:write_text|write_bytes|unlink|rename|replace|touch|rmdir)`;
  if (new RegExp(`${call}|${pathlib}`, 'i').test(text)) hit(st, tp, { exec: false, where: 'tamper' });
}
// the hook entries of a settings text that name a guard hook, as canonical strings (JSON: event, matcher and the hook
// itself; not JSON: the trimmed lines that name one)
function hookEntries(text, names) {
  const named = (s) => names.some((n) => s.toLowerCase().includes(n));
  let j;
  try { j = JSON.parse(text); } catch { return String(text).split(/\r?\n/).map((l) => l.trim()).filter(named); }
  const out = [];
  const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
  const hooks = j && typeof j === 'object' && j.hooks && typeof j.hooks === 'object' ? j.hooks : {};
  for (const [ev, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) for (const h of Array.isArray(g?.hooks) ? g.hooks : []) if (named(JSON.stringify(h))) out.push(JSON.stringify({ e: ev, m: g.matcher ?? null, h: sortKeys(h) }));
  }
  if (!out.length && named(text)) out.push(...String(text).split(/\r?\n/).map((l) => l.trim()).filter(named));
  return out;
}
function readSmall(p) {
  let s;
  try { s = fs.statSync(p); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  if (!s.isFile() || s.size > RUN_MAX) throw new Error('not a small file');
  return fs.readFileSync(p, 'utf8');
}
function editedText(before, tool, input) {
  let text = before;
  const edits = tool === 'MultiEdit' ? (Array.isArray(input.edits) ? input.edits : []) : [input];
  for (const e of edits) {
    if (!e || typeof e.old_string !== 'string' || typeof e.new_string !== 'string') return null;
    if (e.old_string === '') { text = e.new_string + text; continue; }
    text = e.replace_all ? text.split(e.old_string).join(e.new_string) : text.replace(e.old_string, () => e.new_string);
  }
  return text;
}
// Write or Edit of a settings file that removes or alters an entry that wires the guard hook (pretooluse-guard.mjs, the
// hook tools/settings.template.json wires)
function settingsWrite(p, tool, input, st) {
  const tp = st.T.tamper;
  if (!tp.settings.includes(p.slice(p.lastIndexOf('\\') + 1))) return;
  let before;
  try { before = readSmall(p); } catch { return hit(st, tp, { exec: false, where: 'tamper' }); }
  if (before === null) return;
  const keep = hookEntries(before, tp.hooks);
  if (!keep.length) return;
  const after = tool === 'Write' ? (typeof input.content === 'string' ? input.content : null) : editedText(before, tool, input);
  if (after === null) return hit(st, tp, { exec: false, where: 'tamper' });
  const now = new Set(hookEntries(after, tp.hooks));
  if (keep.some((x) => !now.has(x))) hit(st, tp, { exec: false, where: 'tamper' });
}

// ---------- the size of what the rule reads ----------
const RUN_MAX = 1 << 20;   // a run file or a settings file is read only below this size

// ---------- hits ----------
const OVER = Object.freeze({ over: true });
// for a seat, a row the table leaves to the reach rule (seatSkip reach: git credential) is still
// found but marked reach, and never ends the reading early; result reports it only when no other hit stands, with
// reach: true, so pretooluse-guard.mjs applies it only when the reach rule did not hold the call (reach keeps
// precedence, and the call stays blocked when that rule cannot run)
function hit(st, r, { exec = false, where = null, seat = null, detail = null, reach = false } = {}) {
  st.hits.push({ id: r.id, kind: r.kind, what: r.what, seat: seat || r.seat, exec, where, ...(reach ? { reach: true } : {}), ...(st.all && detail ? { detail } : {}) });
  if (exec && (seat || r.seat) === 'pause-seat' && !reach) st.done = true;
  return null;
}
function codeRows(text, st, { exec, write = false }) {
  for (const r of st.T.code) {
    if (write && !r.write) continue;
    if (r.re ? r.re.test(text) : r.all.every((x) => x.test(text))) hit(st, r, { exec, where: write ? 'write' : 'code' });
  }
}
function wordRows(text, st) { for (const r of st.T.words) if (r.re.test(text)) hit(st, r, { exec: false, where: 'word' }); }
// the whole-text scan of a part the parser cannot see through: programs, CLI forms, API names, words and paths
function looseText(text, st) {
  if (!text) return;
  const t = text.length > RUN_MAX ? text.slice(0, RUN_MAX) : text;
  for (const l of st.T.loose) if (l.re.test(t)) hit(st, l.row, { exec: false, where: 'loose', reach: st.seat && !!l.row.seatSkip });
  codeRows(t, st, { exec: false });
  wordRows(t, st);
  pathText(t, st);
}

// ---------- file: URLs in browser, fetch and MCP tools ----------
const stringsOf = (v, depth = 0, out = []) => { if (typeof v === 'string') out.push(v); else if (v && typeof v === 'object' && depth < 4) for (const x of Array.isArray(v) ? v.slice(0, 256) : Object.values(v)) stringsOf(x, depth + 1, out); return out; };
function urlChecks(tool, input, st) {
  if (!BROWSER_RE.test(tool) && !/^mcp__/i.test(tool) && tool !== 'WebFetch') return;
  for (const s of stringsOf(input)) if (/^\s*file:/i.test(s)) pathHit(s.trim(), st, 'url');
}

// ---------- the shell lexer (a port of pretooluse-guard.mjs capLex) ----------
const BASH = 1, PS = 2, CMD = 3, CODE = 4;
const LEX_DEPTH = 10;
const PS_QUOTES = { '\u2018': "'", '\u2019': "'", '\u201a': "'", '\u201b': "'", '\u201c': '"', '\u201d': '"', '\u201e': '"' };
const LEX_CH = new Uint8Array(128);
for (const ch of ' \t\r\n\f\v#\'"\\`^$@<>&|;(){},') LEX_CH[ch.charCodeAt(0)] = 1;
const lexPlain = (c) => (c < 128 ? LEX_CH[c] === 0 : c < 0x2018 || c > 0x201e);
const newCmd = () => ({ words: [], redirs: [], docs: [] });
function lexText(text, mode, depth, st, extra = null) {
  if (!text) return;
  if (depth > LEX_DEPTH || (st.left -= text.length) < 0) throw OVER;
  lex(text, 0, mode, false, depth, st, extra);
}
// a substitution's text, kept so a command that runs its value (iex, node -e) can read it: the hole marker in the word
function holeOf(st, text, mode) { st.subs.push({ text, mode }); return `${HOLE}${st.subs.length - 1}\u0002`; }
function lex(src, i, mode, close, depth, st, extra) {
  if (depth > LEX_DEPTH) throw OVER;
  const sh = mode === BASH, ps = mode === PS, cm = mode === CMD;
  const n = src.length;
  const at = ps ? (j) => PS_QUOTES[src[j]] || src[j] : (j) => src[j];
  let pipe = [], cmd = newCmd(), w = '', has = false, q = false, redir = '', dash = false, paren = 0;
  const pending = [];
  const endWord = () => {
    if (has) {
      if (redir === '<<') pending.push({ cmd, delim: w, quoted: q, dash });
      else if (redir === '<<<') cmd.docs.push({ body: w, quoted: true });
      else if (redir) cmd.redirs.push({ op: redir, target: w });
      else cmd.words.push({ v: w, q });
      redir = '';
    }
    w = ''; has = false; q = false;
  };
  const endCmd = () => { endWord(); redir = ''; if (cmd.words.length || cmd.docs.length || cmd.redirs.length) pipe.push(cmd); cmd = newCmd(); };
  const endPipe = () => { endCmd(); if (pipe.length) st.queue.push({ cmds: pipe, mode, depth, file: !!extra?.file }); pipe = []; };
  const group = (j) => { const e = lex(src, j, mode, true, depth + 1, st, extra); w += holeOf(st, src.slice(j, Math.max(j, e - 1)), mode); has = true; return e - 1; };
  const tick = (j) => { const t = tickText(src, j); lexText(t.inner, BASH, depth + 1, st, extra); w += holeOf(st, t.inner, BASH); has = true; return t.end; };
  // PowerShell reads as an expression inside the word it touches (a method call, an argument, a member access): its
  // text stays in the word, so GetNetworkCredential.Password reads whole, and it is read as commands too
  const psGroup = (j) => { const e = lex(src, j + 1, mode, true, depth + 1, st, extra); const inner = src.slice(j + 1, Math.max(j + 1, e - 1)); w += `(${inner})${holeOf(st, inner, mode)}`; has = true; return e - 1; };
  const redirect = (j) => {
    const c = src[j];
    if (has && !q && (/^\d+$/.test(w) || (ps && w === '*'))) { w = ''; has = false; }
    endWord();
    if (sh && c === '<' && src[j + 1] === '<') {
      if (src[j + 2] === '<') { redir = '<<<'; return j + 2; }
      dash = src[j + 2] === '-';
      redir = '<<';
      return j + (dash ? 2 : 1);
    }
    let k = j;
    if (src[k + 1] === c || (c === '>' && src[k + 1] === '|') || (c === '<' && src[k + 1] === '>')) k++;
    if (src[k + 1] === '&') {
      let e = k + 2;
      while (e < n && src.charCodeAt(e) >= 48 && src.charCodeAt(e) <= 57) e++;
      if (src[e] === '-') e++;
      if (e > k + 2) return e - 1;
      k++;
    }
    redir = c === '<' ? '<' : '>';
    return k;
  };
  for (; i < n; i++) {
    const c = at(i);
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v') { endWord(); continue; }
    if (c === '\n') { endPipe(); if (pending.length) i = docsOf(src, i + 1, pending.splice(0)) - 1; continue; }
    if (c === '#' && !has && !cm) { const e = src.indexOf('\n', i); i = (e < 0 ? n : e) - 1; continue; }
    if (ps && c === '<' && src[i + 1] === '#') { endWord(); const e = src.indexOf('#>', i + 2); i = e < 0 ? n : e + 1; continue; }
    if (c === "'" && !cm) {
      has = q = true;
      for (i++; i < n; i++) {
        if (at(i) !== "'") { w += src[i]; continue; }
        if (ps && at(i + 1) === "'") { w += "'"; i++; continue; }
        break;
      }
      continue;
    }
    if (c === '"') {
      has = q = true;
      for (i++; i < n; i++) {
        const d = at(i);
        if (d === '"') { if (ps && at(i + 1) === '"') { w += '"'; i++; continue; } break; }
        if (cm) { w += src[i]; continue; }
        if (sh && d === '\\') {
          const x = src[i + 1];
          if (x === '\n') { i++; continue; }
          if (x === '"' || x === '\\' || x === '$' || x === '`') { w += x; i++; continue; }
          w += d; continue;
        }
        if (ps && d === '`') { if (i + 1 < n) w += src[++i]; continue; }
        if (d === '$' && src[i + 1] === '(') { i = group(i + 2); continue; }
        if (sh && d === '`') { i = tick(i); continue; }
        w += src[i];
      }
      continue;
    }
    if (ps && c === '@' && !has && (at(i + 1) === "'" || at(i + 1) === '"') && /^[ \t]*\r?\n/.test(src.slice(i + 2, i + 66))) {
      const qc = at(i + 1);
      const start = src.indexOf('\n', i + 2) + 1;
      const e = src.indexOf(`\n${qc}@`, start - 1);
      let body = src.slice(start, e < 0 ? n : e);
      if (body.endsWith('\r')) body = body.slice(0, -1);
      if (qc === '"') expandSubs(body, PS, depth + 1, st, extra);
      w += body; has = q = true;
      i = e < 0 ? n : e + 2;
      continue;
    }
    if ((sh && c === '\\') || (ps && c === '`') || (cm && c === '^')) {
      if (src[i + 1] === '\n') { i++; continue; }
      if (src[i + 1] === '\r' && src[i + 2] === '\n') { i += 2; continue; }
      if (i + 1 < n) { w += src[++i]; has = true; }
      continue;
    }
    if ((!cm && c === '$' && src[i + 1] === '(') || (ps && c === '@' && src[i + 1] === '(') || (sh && (c === '<' || c === '>') && src[i + 1] === '(')) { i = group(i + 2); continue; }
    if (sh && c === '$' && src[i + 1] === "'") { const t = ansiText(src, i); w += t.text; has = q = true; i = t.end; continue; }
    if (sh && c === '$' && src[i + 1] === '"') continue;
    if (sh && c === '`') { i = tick(i); continue; }
    if (c === '<' || c === '>') { i = redirect(i); continue; }
    if (c === '&') {
      if (src[i + 1] === '&') { endPipe(); i++; continue; }
      if (sh && src[i + 1] === '>') { endWord(); i += src[i + 2] === '>' ? 2 : 1; redir = '>'; continue; }
      endPipe(); continue;
    }
    if (c === '|') {
      if (src[i + 1] === '|') { endPipe(); i++; continue; }
      if (sh && src[i + 1] === '&') i++;
      endCmd(); continue;
    }
    if (c === ';') { endPipe(); continue; }
    if (ps && c === '(') { i = psGroup(i); continue; }
    if (c === '(') { endPipe(); paren++; continue; }
    if (c === ')') { endPipe(); if (paren > 0) paren--; else if (close) return i + 1; continue; }
    if ((c === '{' || c === '}') && !has && !cm) { endPipe(); continue; }
    if (ps && c === ',') { endWord(); continue; }
    let j = i + 1;
    while (j < n && lexPlain(src.charCodeAt(j))) j++;
    w += src.slice(i, j); has = true; i = j - 1;
  }
  endPipe();
  return n;
}
function docsOf(src, p, docs) {
  for (const d of docs) {
    const from = p;
    let body = null;
    while (p < src.length) {
      const e = src.indexOf('\n', p);
      const next = e < 0 ? src.length : e + 1;
      let line = src.slice(p, e < 0 ? src.length : e);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if ((d.dash ? line.replace(/^\t+/, '') : line) === d.delim) { body = src.slice(from, p); p = next; break; }
      p = next;
    }
    d.cmd.docs.push({ body: body ?? src.slice(from), quoted: d.quoted });
  }
  return p;
}
function tickText(s, j) {
  let inner = '', k = j + 1;
  for (; k < s.length && s[k] !== '`'; k++) {
    if (s[k] === '\\' && (s[k + 1] === '`' || s[k + 1] === '\\' || s[k + 1] === '$')) k++;
    inner += s[k];
  }
  return { inner, end: k };
}
// bash $'...' with its escapes decoded as bash runs it ($'\x63mdkey' is cmdkey)
const ANSI = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
function ansiText(s, j) {
  let text = '', k = j + 2;
  for (; k < s.length && s[k] !== "'"; k++) {
    if (s[k] !== '\\' || k + 1 >= s.length) { text += s[k]; continue; }
    const x = s[++k];
    if (Object.hasOwn(ANSI, x)) { text += ANSI[x]; continue; }
    const hex = x === 'x' ? /^[0-9a-f]{1,2}/i : x === 'u' ? /^[0-9a-f]{1,4}/i : x === 'U' ? /^[0-9a-f]{1,8}/i : null;
    const m = hex ? hex.exec(s.slice(k + 1)) : /^[0-7]{1,3}/.exec(s.slice(k));
    if (m && hex) { try { text += String.fromCodePoint(parseInt(m[0], 16)); } catch {} k += m[0].length; continue; }
    if (m) { text += String.fromCharCode(parseInt(m[0], 8) & 255); k += m[0].length - 1; continue; }
    text += `\\${x}`;
  }
  return { text, end: k };
}
// the $ and backticks an unquoted heredoc or an @" "@ here-string runs, read as commands
function expandSubs(s, mode, depth, st, extra) {
  for (let j = 0; j < s.length; j++) {
    const d = s[j];
    if ((mode === BASH && d === '\\') || (mode === PS && d === '`')) j++;
    else if (d === '$' && s[j + 1] === '(') { if (depth > LEX_DEPTH) throw OVER; j = lex(s, j + 2, mode, true, depth, st, extra) - 1; }
    else if (mode === BASH && d === '`') { const t = tickText(s, j); lexText(t.inner, BASH, depth + 1, st, extra); j = t.end; }
  }
}

// ---------- reading a command ----------
const lower = (s) => String(s ?? '').toLowerCase();
const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
const SCRIPT_EXT_RE = /\.(?:ps1|psm1|sh|bash|bat|cmd|py|pyw|js|mjs|cjs|ts|mts|cts|vbs|vbe|jse|wsf|hta)$/i;
const MARKS_RE = /\u0001\d+\u0002/g;   // substitution markers, left out of the text the rules read
const holeText = (w, st) => { const m = /\u0001(\d+)\u0002/.exec(w); return m ? st.subs[Number(m[1])] : null; };
// a program's name: no folder, lower case, no @version, no .exe, .cmd, .bat, .com or .ps1
function cmdName(w) {
  let s = String(w).slice(Math.max(w.lastIndexOf('/'), w.lastIndexOf('\\')) + 1).toLowerCase();
  const a = s.indexOf('@', 1);
  if (a > 0) s = s.slice(0, a);
  return s.replace(/\.(?:exe|cmd|bat|com|ps1)$/, '');
}
const baseName = (w) => String(w).slice(Math.max(w.lastIndexOf('/'), w.lastIndexOf('\\')) + 1).toLowerCase();
function kindByExt(p) {
  const e = path.win32.extname(p).toLowerCase();
  return e === '.ps1' || e === '.psm1' ? PS : e === '.sh' || e === '.bash' ? BASH : e === '.bat' || e === '.cmd' ? CMD : CODE;
}
const FILES_MAX = 16;
// Past a cap the rule cannot finish reading a call, so the call is refused (fail closed), as guard-paths.mjs refuses a
// read past its lookup cap. Each cap is a row of its own (kind cap, always deny).
const capRow = (id, what) => Object.freeze({ id, kind: 'cap', seat: 'deny', what });
const CAPS = Object.freeze({
  lookups: capRow('lookup-cap', `this call names more paths to follow through links, junctions and short names than the secrets rule checks in one call (${REAL_MAX}), so it is refused; split it into calls that name fewer paths`),
  files: capRow('run-file-cap', `this call runs more script files than the secrets rule reads in one call (${FILES_MAX}), so it is refused; run fewer scripts per call`),
  size: capRow('run-file-size', 'this call runs a script file of 1 MB or more, which the secrets rule does not read, so it is refused'),
  error: capRow('rule-error', 'the secrets rule failed while reading this call, so it is refused'),
});
// the file an interpreter runs, read (never a protected path) and judged, whatever checkout holds it; past FILES_MAX files
// in one call, or a file of RUN_MAX or more, the call is refused (CAPS)
function runFile(raw, kind, st, depth, launcher = false) {
  if (!raw || String(raw).includes(HOLE)) return;
  const p = toAbs(raw, st.cwd, st.E);
  if (!p || protectedRow(p, st)) return;
  let s, text;
  try { s = fs.statSync(p); } catch { return; }
  if (!s.isFile()) return;
  if (st.files >= FILES_MAX) return hit(st, CAPS.files, { where: 'cap' });
  if (s.size >= RUN_MAX) return hit(st, CAPS.size, { where: 'cap' });
  try { text = fs.readFileSync(p, 'utf8'); } catch { return; }
  st.files++;
  const m = kind === 'auto' ? kindByExt(p) : kind;
  codeRows(text, st, { exec: true });
  if (m !== CODE) lexText(text, m, depth + 1, st, { file: true });
  else if (launcher && LAUNCHER_RE.test(text)) looseText(text, st);
}
// code that starts other programs from strings: its whole text is scanned for blocked programs and CLI forms
const LAUNCHER_RE = /wscript.shell|shell.application|shellexecute/i;
// inline code (node -e, python -c, mshta vbscript:, a script fed on stdin): the API rules and the whole-text scan
function codeText(raw, st) {
  if (!raw) return;
  const h = holeText(raw, st);
  if (h) runFileOfSub(h.text, CODE, st, 0);
  const text = raw.replace(MARKS_RE, '');
  codeRows(text, st, { exec: true });
  looseText(text, st);
  tamperText(text, st);
}
// a substitution that reads a file (cat x, gc x, type x, Get-Content x): run that file's text as kind
function runFileOfSub(sub, kind, st, depth) {
  const m = /^\s*(?:cat|type|gc|get-content|more)\s+(?:-raw\s+|-path\s+|-literalpath\s+)*["']?([^"'\s|;&)]+)/i.exec(sub) || /readall(?:text|lines)\s*\(\s*["']([^"']+)["']/i.exec(sub);
  if (m) runFile(m[1], kind, st, depth);
}
// git config keys set on a command line: a credential helper, askpass or a URL's credential settings; a shell alias
const GIT_ALIAS_RE = /^alias\.[^=]+$/;
function gitKey(key, value, st, depth) {
  const k = key.toLowerCase();
  if (value !== '' && st.T.gitConfig.some((r) => r.key.test(k))) for (const r of st.T.gitConfig) if (r.key.test(k)) hit(st, r, { exec: false, where: 'git-config' });
  if (GIT_ALIAS_RE.test(k) && value.startsWith('!')) lexText(value.slice(1), BASH, depth + 1, st);
}
const GIT_CONFIG_READ = new Set(['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--list', '-l', '--get-color', '--get-colorbool']);
const GIT_CONFIG_WRITE = new Set(['--add', '--replace-all', '--unset', '--unset-all']);
const GIT_CONFIG_VALUED = new Set(['--file', '-f', '--blob', '--type', '--default', '--comment', '--value']);
function gitConfigCmd(rest, st, depth) {
  const pos = [];
  let read = false, write = false;
  for (let j = 0; j < rest.length; j++) {
    const a = rest[j], lo = lower(a);
    if (GIT_CONFIG_VALUED.has(lo)) { j++; continue; }
    if (GIT_CONFIG_READ.has(lo)) { read = true; continue; }
    if (GIT_CONFIG_WRITE.has(lo)) { write = true; continue; }
    if (a.startsWith('-')) continue;
    pos.push(a);
  }
  let verb = null;
  if (['set', 'unset', 'get', 'list', 'edit', 'rename-section', 'remove-section'].includes(lower(pos[0]))) verb = lower(pos.shift());
  if (verb === 'get' || verb === 'list') read = true;
  if (verb === 'set' || verb === 'unset') write = true;
  const key = pos[0];
  if (!key) return;
  if (write || (!read && pos.length >= 2)) gitKey(key, pos.slice(1).join(' ') || (verb === 'unset' || rest.some((a) => /^--unset/.test(lower(a))) ? '' : 'x'), st, depth);
}
const GIT_VALUED = new Set(['-C', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--list-cmds']);
// git commit's message values (-m, --message, -F, --file, glued and combined forms): their indexes in ws
function commitMessages(ws, from) {
  const skip = new Set();
  for (let j = from; j < ws.length; j++) {
    const a = ws[j];
    if (a === '-m' || a === '--message' || a === '-F' || a === '--file' || a === '-t' || a === '--template' || /^-[a-zA-Z]*[mF]$/.test(a)) { skip.add(j + 1); j++; continue; }
    if (/^--(?:message|file|template)=/.test(a) || /^-m.+/.test(a)) skip.add(j);
  }
  return skip;
}
const range = (a, b) => { const s = new Set(); for (let j = a; j < b; j++) s.add(j); return s; };
// PowerShell parameter name: any case, -, -- or /, any prefix of at least min letters
function psParam(w, full, min) { const m = /^(?:--?|\/)([A-Za-z]+)$/.exec(w); return !!m && m[1].length >= min && full.startsWith(m[1].toLowerCase()); }
const PS_VALUES = [['executionpolicy', 2], ['windowstyle', 1], ['workingdirectory', 2], ['configurationname', 4], ['configurationfile', 14], ['outputformat', 1], ['inputformat', 2], ['version', 1], ['psconsolefile', 2], ['custompipename', 2], ['settingsfile', 2]];
const b64 = (s) => { try { return Buffer.from(String(s || ''), 'base64').toString('utf16le'); } catch { return ''; } };
const NODE_VALUED = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '-c', '-C', '--conditions', '--env-file', '--env-file-if-exists', '--title', '--inspect-port', '--debug-port', '--watch-path', '--redirect-warnings', '--disable-warning', '--test-reporter', '--test-reporter-destination', '--test-name-pattern', '--test-skip-pattern', '--localstorage-file', '--diagnostic-dir', '--report-dir', '--openssl-config', '--icu-data-dir', '--stack-size']);
const SEARCH_VALUED = new Set(['-e', '-f', '-m', '-a', '-b', '-c', '-g', '-t', '-T', '--regexp', '--file', '--glob', '--type', '--type-not', '--include', '--exclude', '--max-count', '--context', '--after-context', '--before-context', '--encoding', '--max-depth', '--iglob']);
// the file arguments of a search command (its pattern is no path): their indexes in ws
function searchPaths(name, ws, at, mode) {
  const out = new Set();
  let explicit = false, pattern = -1;
  const pos = [];
  for (let j = at + 1; j < ws.length; j++) {
    const a = ws[j], lo = lower(a);
    if (name === 'findstr') { if (/^\/[cgf]:/i.test(a)) { explicit = true; continue; } if (a.startsWith('/')) continue; pos.push(j); continue; }
    if (name === 'select-string' || name === 'sls') {
      if (psParam(a, 'pattern', 3)) { explicit = true; pattern = j + 1; j++; continue; }
      if (psParam(a, 'path', 4) || psParam(a, 'literalpath', 2) || psParam(a, 'pspath', 3)) { if (ws[j + 1] !== undefined) out.add(j + 1); j++; continue; }
      if (a.startsWith('-')) { if (/^-(?:context|encoding|include|exclude|culture)$/i.test(a)) j++; continue; }
      pos.push(j); continue;
    }
    if (a === '--') { for (let k = j + 1; k < ws.length; k++) pos.push(k); break; }
    if (lo === '-e' || lo === '--regexp' || lo === '-f' || lo === '--file') { explicit = true; j++; continue; }
    if (/^--(?:regexp|file)=/.test(lo)) { explicit = true; continue; }
    if (SEARCH_VALUED.has(a)) { j++; continue; }
    if (a.startsWith('-')) continue;
    pos.push(j);
  }
  (explicit ? pos : pos.slice(1)).forEach((j) => out.add(j));
  if (pattern >= 0) out.delete(pattern);
  return out;
}
const PRINTERS = new Set(['echo', 'write-output', 'write-host', 'write-verbose', 'write-warning', 'write-information', 'write-debug', 'printf', 'out-file', 'set-content', 'add-content', 'out-string']);
const WRITE_CMDS = new Set(['rm', 'del', 'erase', 'rd', 'rmdir', 'remove-item', 'ri', 'mv', 'move', 'move-item', 'mi', 'ren', 'rename', 'rename-item', 'rni', 'set-content', 'sc', 'add-content', 'ac', 'clear-content', 'clc', 'out-file', 'new-item', 'ni', 'tee', 'tee-object', 'truncate', 'touch', 'icacls', 'takeown', 'attrib', 'unlink', 'shred']);
const COPY_CMDS = new Set(['cp', 'copy', 'copy-item', 'cpi', 'xcopy', 'robocopy', 'install', 'ln', 'mklink', 'rsync', 'scp']);
const READERS = new Set(['cat', 'type', 'gc', 'get-content', 'more', 'less', 'head', 'tail']);
const RUN_AS = jn('run', 'as');   // the Windows tool that runs a command as another user
const RUNNER_NAMES = new Set(['env', 'sudo', 'doas', 'time', 'nohup', 'builtin', 'exec', 'nice', 'ionice', 'stdbuf', 'setsid', 'winpty', 'command', 'timeout', 'xargs', 'npx', 'pnpx', 'bunx', 'call', 'start', 'wsl', 'busybox', 'conhost', RUN_AS, '.', 'source', '!', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', 'coproc', 'chronic', 'unbuffer', 'caffeinate']);
// the program word after runners and assignments: { at, stop } (stop: nothing more to read as a program)
function skipRunners(ws, at, st, mode, depth) {
  for (let guard = 0; guard < 12 && at < ws.length; guard++) {
    if (SCRIPT_EXT_RE.test(baseName(ws[at]))) return { at };   // start.cmd is a script, not cmd's start
    const name = cmdName(ws[at]);
    if (!RUNNER_NAMES.has(name) && !((name === 'pnpm' || name === 'yarn' || name === 'bun' || name === 'npm') && /^(?:dlx|exec|x)$/.test(lower(ws[at + 1])))) return { at };
    if (name === 'start' && mode === PS) return { at };   // Start-Process: read below
    let j = at + 1;
    if (name === 'pnpm' || name === 'yarn' || name === 'bun' || name === 'npm') j++;
    if (name === 'env') {
      for (; j < ws.length; j++) {
        const a = ws[j];
        if (a === '-i' || a === '--ignore-environment' || a === '-') { for (const r of st.T.env) if (r.when === 'unset') for (const g of r.names) if (g.lit) st.envs.push({ name: g.lit, value: '', op: 'unset' }); continue; }   // env -i clears every variable
        if (a === '-u' || a === '--unset') { st.envs.push({ name: lower(ws[++j]), value: '', op: 'unset' }); continue; }
        if (/^-u./.test(a) || /^--unset=/.test(a)) { st.envs.push({ name: lower(a.replace(/^-u|^--unset=/, '')), value: '', op: 'unset' }); continue; }
        if (a === '-S' || a === '--split-string') { lexText(ws.slice(j + 1).join(' '), BASH, depth + 1, st); return { at: ws.length, stop: true }; }
        if (a === '-C' || a === '--chdir') { j++; continue; }
        if (a.startsWith('-')) continue;
        if (ASSIGN_RE.test(a)) { const k = a.indexOf('='); st.envs.push({ name: lower(a.slice(0, k).replace(/\+$/, '')), value: a.slice(k + 1), op: 'set' }); continue; }
        break;
      }
    } else if (name === 'sudo' || name === 'doas') {
      for (; j < ws.length; j++) { const a = ws[j]; if (/^-[ugpChrtUDTRS]$/.test(a)) { j++; continue; } if (a === '--') { j++; break; } if (a.startsWith('-')) continue; break; }
    } else if (name === 'nice' || name === 'ionice' || name === 'stdbuf') {
      for (; j < ws.length; j++) { const a = ws[j]; if (/^-[ncpioe]$/.test(a)) { j++; continue; } if (a.startsWith('-')) continue; break; }
    } else if (name === 'timeout') {
      if (/^\//.test(ws[j] || '')) return { at: ws.length, stop: true };   // Windows timeout /t: a sleep
      for (; j < ws.length; j++) { const a = ws[j]; if (a === '-s' || a === '-k') { j++; continue; } if (a.startsWith('-')) continue; break; }
      j++;   // the duration
    } else if (name === 'command') {
      if (/^-[vV]$/.test(ws[j] || '')) return { at: ws.length, stop: true };
      while (/^-/.test(ws[j] || '')) j++;
    } else if (name === 'exec') {
      for (; j < ws.length; j++) { const a = ws[j]; if (a === '-a') { j++; continue; } if (a.startsWith('-')) continue; break; }
    } else if (name === 'xargs') {
      st.opaque = true;
      for (; j < ws.length; j++) { const a = ws[j]; if (/^-[IiLlnPdaEes]$/.test(a)) { j++; continue; } if (a.startsWith('-')) continue; break; }
    } else if (name === 'npx' || name === 'pnpx' || name === 'bunx' || name === 'npm' || name === 'pnpm' || name === 'yarn' || name === 'bun') {
      for (; j < ws.length; j++) {
        const a = ws[j];
        if (a === '-c' || a === '--call') { lexText(ws[j + 1] || '', BASH, depth + 1, st); return { at: ws.length, stop: true }; }
        if (/^--call=/.test(a)) { lexText(a.slice(7), BASH, depth + 1, st); return { at: ws.length, stop: true }; }
        if (a === '-p' || a === '--package') { j++; continue; }
        if (a === '--') { j++; break; }
        if (a.startsWith('-')) continue;
        break;
      }
    } else if (name === 'start') {
      if (ws[j] !== undefined && cmdName(ws[j]) === '' ) j++;
      for (; j < ws.length; j++) { const a = ws[j]; if (/^\/(?:d|node|affinity)$/i.test(a)) { j++; continue; } if (/^\/[a-z]+$/i.test(a)) continue; break; }
      if (j < ws.length && /\s/.test(ws[j]) && j + 1 < ws.length) j++;   // a quoted title
    } else if (name === 'wsl') {
      for (; j < ws.length; j++) { const a = ws[j]; if (a === '-e' || a === '--exec' || a === '--') { j++; break; } if (/^(?:-d|--distribution|-u|--user|--cd|--shell-type)$/.test(a)) { j++; continue; } if (a.startsWith('-')) continue; break; }
    } else if (name === 'conhost') {
      for (; j < ws.length; j++) { const a = ws[j]; if (/^--(?:width|height|signal|server|feature)$/.test(a)) { j++; continue; } if (a.startsWith('-')) continue; break; }
    } else if (name === RUN_AS) {
      for (; j < ws.length; j++) { const a = ws[j]; if (/^\/[a-z]+(?::.*)?$/i.test(a)) continue; break; }
      if (j < ws.length) lexText(ws[j], CMD, depth + 1, st);
      return { at: ws.length, stop: true };
    } else if (name === 'busybox') {
      // the applet is the program
    }
    at = j;
  }
  return { at };
}
// set and unset environment variables (export, unset, set, setx, $env:, Remove-Item Env:, Set-Item Env:)
function envForms(name, ws, at, st, mode) {
  const args = ws.slice(at + 1);
  const rec = (n, v, op) => st.envs.push({ name: lower(n), value: v, op });
  if (name === 'unset' && mode !== CMD) { for (const a of args) if (!a.startsWith('-')) rec(a, '', 'unset'); return true; }
  if (['export', 'declare', 'typeset', 'local', 'readonly'].includes(name) && mode !== CMD) {
    const un = args.includes('-n');
    for (const a of args) { if (a.startsWith('-')) continue; const k = a.indexOf('='); if (k > 0) rec(a.slice(0, k), a.slice(k + 1), 'set'); else if (un) rec(a, '', 'unset'); }
    return true;
  }
  if (name === 'set' && mode === CMD) { const a = args.join(' ').replace(/^"|"$/g, ''); const k = a.indexOf('='); if (k > 0 && !/^\//.test(a)) rec(a.slice(0, k).trim(), a.slice(k + 1), 'set'); return true; }
  if (name === 'setx') { if (args[0] && !args[0].startsWith('/')) rec(args[0], args[1] ?? '', 'set'); return true; }
  if (mode === PS && /^(?:remove-item|ri|rm|del|erase|rd|rmdir|clear-item|cli)$/.test(name)) {
    for (const a of args) { const m = /^env:\\?([a-z_]\w*)$/i.exec(a); if (m) rec(m[1], '', 'unset'); }
  }
  if (mode === PS && /^(?:set-item|si|new-item|ni)$/.test(name)) {
    const vi = args.findIndex((a) => psParam(a, 'value', 1));
    for (let j = 0; j < args.length; j++) { const m = /^env:\\?([a-z_]\w*)$/i.exec(args[j]); if (m) rec(m[1], vi >= 0 ? (args[vi + 1] ?? '') : (args[j + 1] ?? ''), 'set'); }
  }
  return false;
}
const ENV_SET_RE = /setenvironmentvariable\s*\(\s*['"]?([a-z_]\w*)['"]?\s*,\s*([^,)]*)/gi;
// One command of a pipeline: every rule; -> how it runs its standard input (BASH, PS, CMD, CODE) or null
function analyzeCmd(cmd, mode, depth, st, p) {
  let ws = cmd.words.map((x) => x.v);
  for (const r of cmd.redirs) { pathWord(r.target, st, mode); if (r.op === '>') writeTarget(r.target, st); }
  let at = 0;
  // $env:NAME = value, $env:NAME=value and the ${env:NAME} spellings: the words stay in ws for the word, path and text
  // rules, as a Bash NAME=value does, and the program starts at the value (PowerShell runs a command there)
  if (mode === PS && ws.length) {
    const m0 = /^\$(?:env:([a-z_]\w*)|\{env:([a-z_]\w*)\})$/i.exec(ws[0]);
    if (m0 && /^[-+*/]?=$/.test(ws[1] || '')) { const v = ws[2]; st.envs.push({ name: lower(m0[1] || m0[2]), value: v === undefined || /^\$null$/i.test(v) ? '' : v, op: 'set' }); pathWord(v, st, mode); at = 2; }
    else {
      const m1 = /^\$(?:env:([a-z_]\w*)|\{env:([a-z_]\w*)\})=(.*)$/i.exec(ws[0]);
      if (m1) { const v = m1[3]; st.envs.push({ name: lower(m1[1] || m1[2]), value: /^\$null$/i.test(v) ? '' : v, op: 'set' }); pathWord(v, st, mode); if (v) ws = [ws[0], v, ...ws.slice(1)]; at = 1; }
      else if (/^\$\S+$/.test(ws[0]) && /^[-+*/]?=$/.test(ws[1] || '')) ws = ws.slice(2);
      else { const m2 = /^\$[^\s=]+=(.+)$/.exec(ws[0]); if (m2) ws = [m2[1], ...ws.slice(1)]; }
    }
  }
  if (mode !== PS) while (at < ws.length && ASSIGN_RE.test(ws[at])) { const a = ws[at]; const k = a.indexOf('='); st.envs.push({ name: lower(a.slice(0, k).replace(/\+$/, '')), value: a.slice(k + 1), op: 'set' }); pathWord(a.slice(k + 1), st, mode); at++; }
  const sk = skipRunners(ws, at, st, mode, depth);
  if (sk.stop || sk.at >= ws.length) { for (const w of ws.slice(at)) pathWord(w, st, mode); wordRows(ws.join(' '), st); docsAsData(cmd, mode, depth, st); return null; }
  at = sk.at;
  const prog = ws[at];
  const name = cmdName(prog);
  const base = baseName(prog);
  st.programs.add(name);
  const info = { skip: new Set(), search: false, pathArgs: null, feed: null, alias: null, args: null };
  // a program the parser cannot see: a variable, a substitution or a computed word (its whole text is scanned)
  if (prog.includes(HOLE) || /^[$%]/.test(prog)) { st.opaque = true; const h = holeText(prog, st); if (h) looseText(h.text, st); looseText(ws.join(' '), st); }
  // a wildcard program word that could be a blocked program: at least 3 literal characters
  if (WILD_RE.test(name) && name.replace(/[*?[\]]/g, '').length >= 3) for (const r of st.T.programs) if (r.names.some((g) => compMatch(name, g))) hit(st, r, { exec: true, where: 'program' });
  for (const r of st.T.programs) if (r.names.some((g) => g.re.test(name))) hit(st, r, { exec: true, where: 'program' });
  envForms(name, ws, at, st, mode);
  handle(name, base, ws, at, mode, depth, st, info, cmd, p);
  commandRows(info.alias || name, info.args || ws.slice(at + 1), st, mode);
  // the words the word and API rules read: not a search segment, not message text, not code read on its own
  const checked = info.search ? '' : ws.filter((_, j) => !info.skip.has(j)).join(' ').replace(MARKS_RE, '');
  if (checked) {
    wordRows(checked, st);
    if (mode === PS) { codeRows(checked, st, { exec: !PRINTERS.has(name) }); pathText(checked, st); tamperText(checked, st); for (const m of checked.matchAll(ENV_SET_RE)) st.envs.push({ name: lower(m[1]), value: /^\s*(?:\$null|''|""|\[nullstring\]::value)?\s*$/i.test(m[2]) ? '' : m[2], op: 'set' }); }
  }
  // paths: every word but message text, code and a search pattern
  for (let j = 0; j < ws.length; j++) {
    if (info.skip.has(j) && !(info.pathArgs && info.pathArgs.has(j))) continue;
    if (info.search && !(info.pathArgs && info.pathArgs.has(j))) continue;
    if (st.pathSeen.has(ws[j])) continue;
    if (st.pathSeen.size >= PATH_WORDS_MAX) { st.pathOver = true; continue; }
    st.pathSeen.add(ws[j]);
    pathWord(ws[j], st, mode);
  }
  // shell writes to the guard's own files and to Claude settings files
  if (WRITE_CMDS.has(name) || (name === 'sed' && ws.some((a) => /^-[a-z]*i/.test(a))) || (name === 'perl' && ws.some((a) => /^-[a-z]*i/.test(a)))) for (const a of ws.slice(at + 1)) { if (!a.startsWith('-')) writeTarget(a, st); }
  if (COPY_CMDS.has(name)) { const pos = ws.slice(at + 1).filter((a) => !a.startsWith('-') && !(mode === CMD && a.startsWith('/'))); for (const a of pos.slice(1)) writeTarget(a, st); }
  if (name === 'dd') for (const a of ws) if (/^of=/i.test(a)) writeTarget(a.slice(3), st);
  // standard input: a command that runs it reads its heredocs and the file of a < redirect as code
  if (info.feed) {
    for (const d of cmd.docs) feedText(d.body, info.feed, depth, st);
    for (const r of cmd.redirs) if (r.op === '<') runFile(r.target, info.feed, st, depth);
  } else docsAsData(cmd, mode, depth, st);
  return info.feed;
}
// heredoc bodies of a command that does not run them are data: only the $ and backticks of an unquoted one run
function docsAsData(cmd, mode, depth, st) { for (const d of cmd.docs) if (!d.quoted && mode === BASH) expandSubs(d.body, BASH, depth + 1, st, null); }
function feedText(text, kind, depth, st) { if (!text) return; if (kind === CODE) codeText(text, st); else lexText(text, kind, depth + 1, st); }
// what the commands before a program that runs its standard input feed it: a reader's files, else their words (as
// echo prints them) and heredocs
function feedFrom(cmd, kind, depth, st) {
  const ws = cmd.words.map((x) => x.v);
  const name = cmdName(ws[0] || '');
  if (READERS.has(name)) { for (const a of ws.slice(1)) if (!a.startsWith('-')) runFile(a, kind, st, depth); return; }
  if (ws.length > 1) feedText(ws.slice(1).join(' '), kind, depth, st);
  for (const d of cmd.docs) feedText(d.body, kind, depth, st);
}
// rows of the commands section: the program (or a python -m module), the positional path, flags and any
function commandRows(name, args, st, mode) {
  const rows = st.T.byCmd.get(name);
  if (!rows) return;
  const low = args.map(lower);
  const pos = [], posIdx = [];
  low.forEach((a, j) => { if (!a.startsWith('-') && !(mode === CMD && /^\/[a-z]/.test(a))) { pos.push(a); posIdx.push(j); } });
  for (const r of rows) {
    const reach = st.seat && !!r.seatSkip;   // found, but left to the reach rule first (hit above)
    let rest = low;
    if (r.path) {
      let ok = false;
      for (let i0 = 0; i0 <= 1 && !ok; i0++) {
        if (r.path.every((alts, j) => pos[i0 + j] !== undefined && alts.includes(pos[i0 + j]))) { ok = true; rest = low.slice(posIdx[i0 + r.path.length - 1] + 1); }
      }
      if (!ok) continue;
    }
    if (r.flags && !low.some((a) => r.flags.some((f) => flagHit(f, a)))) continue;
    if (r.any && !r.any.test(rest.join(' '))) continue;
    hit(st, r, { exec: r.seat === 'pause-seat', where: 'command', reach });
  }
}
function flagHit(f, a) {
  if (f.length === 1) return /^-[a-z]+$/.test(a) && a.includes(f);
  if (f.startsWith('--')) return a === f || a.startsWith(`${f}=`);
  return a === f || a.startsWith(`${f}:`) || a.startsWith(`${f}=`);
}
// the Windows task scheduler's tool and the two cmdlets that carry a command to run (names joined as above)
const TASK_TOOL = jn('sch', 'tasks'), TASK_REG = jn('register-sched', 'uledtask'), TASK_ACTION = jn('new-sched', 'uledtaskaction');
// program-specific reading: wrappers read again, code, files run, message text and search segments
function handle(name, base, ws, at, mode, depth, st, info, cmd, p) {
  // a script run by its own name (./x.sh, .\x.ps1, x.bat): read it
  if (SCRIPT_EXT_RE.test(base)) {
    runFile(ws[at], 'auto', st, depth, /.(?:js|vbs|vbe|jse|wsf|hta)$/.test(base));
    return;
  }
  if (st.T.search.programs.has(name)) { info.search = true; info.pathArgs = searchPaths(name, ws, at, mode); return; }
  switch (name) {
    case 'git': return hGit(ws, at, st, info, depth, mode);
    case 'node': case 'nodejs': case 'bun': case 'deno': return hNode(name, ws, at, st, info, depth, p);
    case 'python': case 'python3': case 'py': case 'pythonw': return hPy(ws, at, st, info, depth);
    case 'powershell': case 'pwsh': case 'powershell_ise': return hPs(ws, at, st, info, depth);
    case 'cmd': {
      for (let s = at + 1; s < ws.length; s++) {
        const o = lower(ws[s]);
        if (/^\/\/?[ck]$/.test(o)) { lexText(ws.slice(s + 1).join(' '), CMD, depth + 1, st); info.skip = range(s + 1, ws.length); return; }
        if (/^\/\/?[ck]./.test(o)) { lexText([ws[s].slice(o.startsWith('//') ? 3 : 2), ...ws.slice(s + 1)].join(' '), CMD, depth + 1, st); info.skip = range(s, ws.length); return; }
        if (/^\/\/?[a-z](?::\S*)?$/.test(o)) continue;
        return;
      }
      info.feed = CMD; return;
    }
    case 'bash': case 'sh': case 'zsh': case 'dash': case 'ksh': case 'ash': case 'mksh': case 'fish': case 'source': {
      for (let s = at + 1; s < ws.length; s++) {
        const o = ws[s];
        if (/^-[A-Za-z]*c[A-Za-z]*$/.test(o) || o === '--command') { lexText(ws[s + 1] || '', BASH, depth + 1, st); info.skip.add(s + 1); return; }
        if (o === '-o' || o === '+o' || o === '-O' || o === '+O' || o === '--rcfile' || o === '--init-file') { s++; continue; }
        if (o === '-s' || o === '-') { info.feed = BASH; return; }
        if (o === '--') { if (ws[s + 1]) runFile(ws[s + 1], BASH, st, depth); else info.feed = BASH; return; }
        if (o[0] === '-' || o[0] === '+') continue;
        runFile(o, BASH, st, depth); return;
      }
      info.feed = BASH; return;
    }
    case '.': runFile(ws[at + 1], mode === PS ? PS : BASH, st, depth); return;
    case 'eval': lexText(ws.slice(at + 1).join(' '), BASH, depth + 1, st); info.skip = range(at + 1, ws.length); return;
    case 'iex': case 'invoke-expression': {
      const rest = ws.slice(at + 1).filter((x) => !psParam(x, 'command', 1));
      if (!rest.length) { info.feed = PS; return; }
      for (const x of rest) { const h = holeText(x, st); if (h) runFileOfSub(h.text, PS, st, depth); }
      lexText(rest.filter((x) => !x.includes(HOLE)).join(' '), PS, depth + 1, st);
      st.opaque = true; looseText(rest.join(' '), st);
      info.skip = range(at + 1, ws.length); return;
    }
    case 'start-process': case 'saps': case 'start': {
      lexText(startLine(ws, at), CMD, depth + 1, st);
      info.skip = range(at + 1, ws.length); return;
    }
    case 'wmic': case 'invoke-cimmethod': case 'invoke-wmimethod': case 'iwmi': case TASK_REG: case TASK_ACTION: case 'forfiles': case TASK_TOOL: {
      st.opaque = true; looseText(ws.slice(at + 1).join(' '), st);
      for (let s = at + 1; s < ws.length; s++) {
        const a = ws[s];
        if ((name === TASK_TOOL && /^[/-]tr$/i.test(a)) || (name === 'forfiles' && /^[/-]c$/i.test(a)) || ((name === TASK_REG || name === TASK_ACTION) && (psParam(a, 'execute', 2) || psParam(a, 'argument', 2)))) { lexText(ws[s + 1] || '', CMD, depth + 1, st); continue; }
        if (/\s/.test(a)) lexText(a.replace(/^[^=]*=|^@\{|\}$/g, ''), CMD, depth + 1, st);
      }
      return;
    }
    case 'mshta': {
      for (const a of ws.slice(at + 1)) { if (/^(?:vbscript|javascript):/i.test(a)) codeText(a.slice(a.indexOf(':') + 1), st); else if (!a.startsWith('-')) runFile(a, CODE, st, depth, true); }
      info.skip = range(at + 1, ws.length); return;
    }
    case 'cscript': case 'wscript': { const f = ws.slice(at + 1).find((a) => !a.startsWith('/') && !a.startsWith('-')); if (f) runFile(f, CODE, st, depth, true); return; }
    case 'npm': case 'pnpm': case 'yarn': case 'bun': return hScripts(name, ws, at, st, depth);
    case 'find': {
      for (let s = at + 1; s < ws.length; s++) {
        if (!/^-(?:exec|execdir|ok|okdir)$/.test(ws[s])) continue;
        let e = s + 1;
        while (e < ws.length && ws[e] !== ';' && ws[e] !== '+' && ws[e] !== '\\;') e++;
        analyzeCmd({ words: ws.slice(s + 1, e).map((v) => ({ v, q: false })), redirs: [], docs: [] }, mode, depth + 1, st, p);
        s = e;
      }
      return;
    }
    case 'watch': case 'script': case 'su': case 'flock': {
      const c = ws.findIndex((a, j) => j > at && (a === '-c' || a === '--command'));
      if (c > 0) { lexText(ws[c + 1] || '', BASH, depth + 1, st); info.skip.add(c + 1); return; }
      if (name === 'watch') { let s = at + 1; while (s < ws.length && ws[s].startsWith('-')) s += /^-(?:n|d|-interval)$/.test(ws[s]) ? 2 : 1; lexText(ws.slice(s).join(' '), BASH, depth + 1, st); info.skip = range(s, ws.length); }
      return;
    }
    case 'gcm': case 'get-command': {
      for (const a of ws.slice(at + 1)) { const lo = lower(a); if (WILD_RE.test(lo) && lo.replace(/[*?[\]]/g, '').length >= 3) for (const r of st.T.programs) if (r.names.some((g) => compMatch(lo, g))) hit(st, r, { exec: true, where: 'program' }); }
      return;
    }
    case 'cd': case 'set-location': case 'sl': case 'chdir': case 'pushd': {
      if (depth > 0) return;
      const d = ws.slice(at + 1).find((a) => !a.startsWith('-') && !/^\/d$/i.test(a));
      const abs = d ? toAbs(d, st.cwd, st.E) : null;
      if (abs) st.cwd = abs;
      return;
    }
    default:
  }
}
// Start-Process (saps, start): the program (quoted when it has spaces), then its argument list
function startLine(ws, k) {
  const out = [];
  for (let s = k + 1; s < ws.length; s++) {
    const o = ws[s];
    if (/^-(?:filepath|file|fi|f|path|pspath|argumentlist|arguments|args|al|a)$/i.test(o)) continue;
    if (/^-(?:workingdirectory|wo\w*|wd|redirectstandard\w+|rs[oei]|windowstyle|wi\w*|verb|credential|cred\w*|environment)$/i.test(o)) { s++; continue; }
    if (/^[-/]\w/.test(o)) continue;
    if (!out.length && !/\s/.test(o) && cmdName(o) === '') continue;
    if (!out.length) out.push(/\s/.test(o) ? `"${o}"` : o);
    else out.push(...o.split(','));
  }
  return out.join(' ');
}
function hGit(ws, at, st, info, depth) {
  let i = at + 1;
  for (; i < ws.length; i++) {
    const a = ws[i];
    if (a === '-c') { const kv = ws[++i] || ''; const k = kv.indexOf('='); gitKey(k < 0 ? kv : kv.slice(0, k), k < 0 ? 'true' : kv.slice(k + 1), st, depth); continue; }
    if (a === '--config-env') { const kv = ws[++i] || ''; gitKey(kv.split('=')[0], 'env', st, depth); continue; }
    if (a.startsWith('--config-env=')) { gitKey(a.slice(13).split('=')[0], 'env', st, depth); continue; }
    if (GIT_VALUED.has(a)) { i++; continue; }
    if (a.startsWith('-')) continue;
    break;
  }
  const sub = lower(ws[i]);
  info.args = ws.slice(i);
  if (st.T.search.git.has(sub)) {
    info.search = true;
    const dd = ws.indexOf('--', i);
    info.pathArgs = new Set();
    if (sub === 'diff' && ws.includes('--no-index')) for (let j = i + 1; j < ws.length; j++) { if (!ws[j].startsWith('-')) info.pathArgs.add(j); }
    else if (dd > 0) for (let j = dd + 1; j < ws.length; j++) info.pathArgs.add(j);
    return;
  }
  if (sub === 'config') gitConfigCmd(ws.slice(i + 1), st, depth);
  if (sub === 'commit') { const m = commitMessages(ws, i + 1); for (const j of m) info.skip.add(j); }
}
function hNode(name, ws, at, st, info, depth, p) {
  let s = at + 1;
  if ((name === 'bun' || name === 'deno') && /^(?:run|x)$/.test(lower(ws[s]))) s++;
  if ((name === 'deno' || name === 'bun') && lower(ws[s]) === 'eval') { codeText(ws[s + 1] || '', st); info.skip.add(s + 1); return; }
  let test = false;
  for (; s < ws.length; s++) {
    const o = ws[s];
    if (o === '--') { s++; break; }
    if (o === '-' || !o.startsWith('-')) break;
    const lo = lower(o);
    if (/^-[ep]+$/.test(o) || lo === '--eval' || lo === '--print') { codeText(ws[s + 1] || '', st); info.skip.add(s + 1); return; }
    if (/^--(?:eval|print)=/.test(lo)) { codeText(o.slice(o.indexOf('=') + 1), st); info.skip.add(s); return; }
    if (lo === '--input-type') { s++; continue; }
    if (lo === '--test') { test = true; continue; }
    if (NODE_VALUED.has(o) || NODE_VALUED.has(lo)) { s++; continue; }
  }
  if (s >= ws.length || ws[s] === '-') { info.feed = CODE; return; }
  const script = ws[s];
  const args = ws.slice(s + 1);
  if (test) { for (const a of [script, ...args]) if (!a.startsWith('-')) runFile(a, CODE, st, depth); return; }
  runFile(script, CODE, st, depth);
}
function hPy(ws, at, st, info, depth) {
  for (let s = at + 1; s < ws.length; s++) {
    const o = ws[s];
    if (o === '-c' || /^-[A-Za-z]*c$/.test(o)) { codeText(ws[s + 1] || '', st); info.skip.add(s + 1); return; }
    if (o === '-m' || /^-[A-Za-z]*m$/.test(o)) { const mod = lower(ws[s + 1]); if (mod) { info.alias = mod; info.args = ws.slice(s + 2); } return; }   // python -m <module>: the module is the program
    if (o === '-W' || o === '-X' || o === '--check-hash-based-pycs') { s++; continue; }
    if (o === '-') { info.feed = CODE; return; }
    if (o.startsWith('-')) continue;
    runFile(o, CODE, st, depth); return;
  }
  info.feed = CODE;
}
function hPs(ws, at, st, info, depth) {
  for (let s = at + 1; s < ws.length; s++) {
    const o = ws[s];
    if (psParam(o, 'command', 1)) { const rest = ws.slice(s + 1).join(' '); if (rest.trim() === '-') { info.feed = PS; return; } lexText(rest, PS, depth + 1, st); info.skip = range(s + 1, ws.length); return; }
    if (/^[-/]ec$/i.test(o) || psParam(o, 'encodedcommand', 1)) { lexText(b64(ws[s + 1]), PS, depth + 1, st); info.skip = range(s + 1, ws.length); return; }
    if (psParam(o, 'file', 1)) { runFile(ws[s + 1], PS, st, depth); return; }
    if (/^[-/](?:ep|wd|of|if)$/i.test(o) || PS_VALUES.some(([f, m]) => psParam(o, f, m))) { s++; continue; }
    if (o[0] === '-' || o[0] === '/') continue;
    lexText(ws.slice(s).join(' '), PS, depth + 1, st); info.skip = range(s, ws.length); return;
  }
  info.feed = PS;
}
// npm run, npm test, npm start, yarn <script>, pnpm <script>, bun run: the package.json script, read as a command
const NPM_SCRIPT_VERBS = new Map([['test', 'test'], ['t', 'test'], ['tst', 'test'], ['start', 'start'], ['restart', 'restart'], ['stop', 'stop']]);
function hScripts(name, ws, at, st, depth) {
  const a = ws.slice(at + 1).filter((x) => !x.startsWith('-'));
  const v = lower(a[0]);
  let script = null;
  if (v === 'run' || v === 'run-script' || v === 'rum' || v === 'urn') script = a[1];
  else if (NPM_SCRIPT_VERBS.has(v)) script = NPM_SCRIPT_VERBS.get(v);
  else if ((name === 'yarn' || name === 'pnpm') && v && !/^(?:add|install|i|remove|up|upgrade|update|why|list|ls|info|dlx|exec|init|create|link|unlink|pack|publish|config|cache|global|outdated|audit|import|patch|rebuild|store|env|setup)$/.test(v)) script = a[0];
  if (!script) return;
  if (name === 'bun' && SCRIPT_EXT_RE.test(script)) return runFile(script, 'auto', st, depth);
  let dir = st.cwd;
  for (let n = 0; n < 8 && dir; n++) {
    const f = `${dir}\\package.json`;
    let pkg = null;
    try { if (fs.statSync(f).size < RUN_MAX) pkg = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
    if (pkg) {
      const sc = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
      for (const k of [`pre${script}`, script, `post${script}`]) if (typeof sc[k] === 'string') lexText(sc[k], BASH, depth + 1, st, { file: true });
      return;
    }
    const up = path.win32.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
}

// ---------- one call ----------
const MAX_TEXT = 1 << 20;
const PATH_WORDS_MAX = 4096;
function newState(T, o) {
  return { T, E: makeEnv(o), seat: !!o.seat, cwd: null, hits: [], queue: [], qi: 0, subs: [], envs: [], programs: new Set(), files: 0, real: 0, left: 0, pathSeen: new Set(), pathOver: false, opaque: false, done: false };
}
function shellText(text, modes, st) {
  for (const mode of modes) {
    st.left = 8 * Math.min(text.length, MAX_TEXT) + 65536;
    try {
      lexText(text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text, mode, 0, st);
      while (st.qi < st.queue.length && !st.done) { const pp = st.queue[st.qi++]; analyzePipe(pp, st); }
    } catch (e) {
      if (e !== OVER) throw e;
      looseText(text, st);   // nested too deep or past the budget: the whole text, fail closed
    }
    if (text.length > MAX_TEXT) looseText(text.slice(MAX_TEXT), st);
    if (st.pathOver) { pathText(text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text, st); st.pathOver = false; }
    st.queue = []; st.qi = 0;
  }
  envRows(st);
}
function analyzePipe(p, st) {
  const { cmds, mode, depth } = p;
  let from = 0;
  for (let c = 0; c < cmds.length; c++) {
    const feed = analyzeCmd(cmds[c], mode, depth, st, p);
    if (!feed) continue;
    for (let e = from; e < c; e++) feedFrom(cmds[e], feed, depth, st);
    from = c + 1;
  }
}
const OFF = new Set(['', '0', 'false', 'no', 'off']);
function envRows(st) {
  for (const r of st.T.env) {
    if (r.with && !r.with.some((w) => st.programs.has(w))) continue;
    for (const e of st.envs) {
      if (!r.names.some((g) => g.re.test(e.name))) continue;
      const v = lower(String(e.value).trim().replace(/^["']|["']$/g, ''));
      const ok = r.when === 'set' ? e.op === 'set'
        : r.when === 'on' ? e.op === 'set' && !OFF.has(v)
          : r.when === 'off' ? e.op === 'set' && OFF.has(v) && v !== ''
            : r.when === 'unset' ? e.op === 'unset' || v === '' || v === '$null'
              : e.op === 'set' && r.value.test(v);
      if (ok) { hit(st, r, { exec: false, where: 'env' }); break; }
    }
  }
}
// Write, Edit, MultiEdit and NotebookEdit: the tamper rule, the settings entries, and the content scan (API subset)
function writeChecks(tool, input, st, p) {
  if (!p) return;
  if (tamperPath(p, st)) hit(st, st.T.tamper, { where: 'tamper' });
  settingsWrite(p, tool, input, st);
  if (tool === 'NotebookEdit') return;
  const content = tool === 'Write' ? input.content : tool === 'Edit' ? input.new_string : Array.isArray(input.edits) ? input.edits.map((e) => (e && typeof e.new_string === 'string' ? e.new_string : '')).join('\n') : '';
  if (typeof content !== 'string' || !content) return;
  const ext = path.win32.extname(p).toLowerCase();
  if (ext === '.md' || ext === '.txt' || ext === '.json') return;
  codeRows(content.length > MAX_TEXT ? content.slice(0, MAX_TEXT) : content, st, { exec: false, write: true });
}
function check(tool, input, T, o) {
  const st = newState(T, o);
  st.all = !!o.all;   // tests and replays: every hit, not only the one the hook reports
  st.cwd = nrm(o.cwd || process.cwd());
  const sh = shellOf(tool, input);
  if (sh) {
    shellText(sh.text, sh.modes, st);
  }
  if (!sh || !TYPING_RE.test(tool)) {
    const fields = pathFields(input);
    let first = null;
    for (const f of fields) { const p = pathHit(f, st, 'path'); if (!first && p) first = p; }
    if (/^(?:Write|Edit|MultiEdit|NotebookEdit)$/.test(tool)) writeChecks(tool, input, st, first);
  }
  urlChecks(tool, input, st);
  return st;
}
function result(st, error = null) {
  if (!st || !st.hits.length) return null;
  const own = st.hits.filter((x) => !x.reach);   // a hit left to the reach rule stands only when no other hit does
  const pool = own.length ? own : st.hits;
  const h = pool.find((x) => x.exec && x.seat === 'pause-seat') || pool[0];
  const action = st.seat && h.exec && h.seat === 'pause-seat' ? 'pause-seat' : 'deny';
  return { family: 'credstore', rule: `credstore:${h.kind}`, kind: h.kind, id: h.id, what: h.what, exec: h.exec, action, where: h.where, ...(own.length ? {} : { reach: true }), ...(error ? { error } : {}), ...(st.all ? { hits: st.hits } : {}) };
}
let tableCache = null;
export function secretsCheck(tool, input, opts = {}) {
  const T = opts.table || (tableCache ??= loadSecretsTable().table);
  const name = String(tool || '');
  const inp = input && typeof input === 'object' ? input : {};
  try { return result(check(name, inp, T, opts)); } catch (e) {
    // an error inside the rule: the call is refused (fail closed), never judged by a looser scan
    const st = { hits: [], seat: !!opts.seat, all: !!opts.all, done: false };
    hit(st, CAPS.error, { where: 'cap' });
    return result(st, String(e?.message || e));
  }
}
