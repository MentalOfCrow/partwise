// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Path fences 1 and 2: a run writes only inside its own worktree and its outputs folder (in the state folder), never
// changes Partwise's own controls, never deletes recursively, never reads a CLI credential file, a keychain, an SSH
// key, a .env file or Partwise's server token, never runs code the fence cannot read, stops only processes it can
// name as its own, and names a protected target (Partwise's controls, the worktree's .claude settings, another run's
// worktree, the main checkout's .git) only in a command that is a known reader (the target fence, below).
// tools/lib/guard.mjs spreads PATH_RULES into its RULES and asks pathDecision for every tool call after its own steps;
// tools/hooks/pretooluse-guard.mjs asks shellWrites which files a shell command writes.
//
// Export contract (later fence parts build on it; keep it stable):
//   PATH_RULES                     frozen { 'write-outside': { action: 'deny', alternative },
//                                           'rm-recursive':  { action: 'deny', alternative },
//                                           'secret-read':   { action: 'deny', alternative },
//                                           'kill-not-own':  { action: 'deny', alternative } }
//   pathDecision(tool, input, ctx) synchronous; null (no opinion) or the decision guard.mjs's hit() makes:
//                                  { action, rule: '<family>:<detail>', reason, alternative, alt } (alt === alternative).
//                                  It judges Bash, PowerShell, Write, Edit, MultiEdit, NotebookEdit, Read, Grep and
//                                  Glob calls; any other tool gets null.
//   shellWrites(tool, command, ctx) the absolute paths a Bash or PowerShell command writes (redirects, tee, Out-File,
//                                  Set-Content, Add-Content, Clear-Content, New-Item, copy and move destinations,
//                                  mkdir, touch, truncate, sed -i, both sides of a link, and the files and folders
//                                  curl, wget, Invoke-WebRequest, tar, Expand-Archive, Compress-Archive, fsutil and
//                                  git worktree write); targets it cannot resolve, null devices and git folders are
//                                  left out
//   allowedRoots(ctx)              frozen list of the resolved roots a path is judged against: the worktree first, then
//                                  the state folder (ctx.env), each only when set to an absolute path; links and
//                                  junctions resolved. Writes go only to the worktree and the outputs folder (below).
//   ctx = { seat, task, part, role, worktree, outputs, env, projectRoot, projectRootChecked, cwd, home, appdata,
//   localappdata, ports, ownPids, readLookups } (strings or null; ports may also be an array, ownPids is an array). Only
//   worktree, outputs, env, projectRoot, projectRootChecked, cwd, home, appdata, localappdata, ports, ownPids and
//   readLookups are read. projectRoot and projectRootChecked (the worker fills them from the worktree's .git file and,
//   when git's own record agrees, the checked one) name the main checkout, whose git records the target fence reads to
//   find the other worktrees; anything but an absolute path means none. outputs is the run's outputs
//   folder: the one write root inside the state folder, and only when it lies strictly inside ctx.env (else the run has
//   no write root there). home, appdata and localappdata name the home folder and the Roaming and Local AppData folders
//   secret-read protects; each one not set to an absolute path falls back to os.homedir() with USERPROFILE and HOME, to
//   APPDATA, and to LOCALAPPDATA. ports is the run's port lease: a string 'a-b' or 'a', or an array of port numbers;
//   anything else means no lease. ownPids is the run's own process IDs (whole numbers, from the worker, given when the
//   call holds a stop command); anything but an array means none. readLookups, a whole number below
//   MAX_READ_LOOKUPS, lowers the read lookup cap and the target fence's (tests use it to reach a cap without thousands
//   of paths); anything else leaves the caps as they are, so a ctx only makes them stricter.
//   ctx.outsideProject (guard.mjs passes it) is ignored: this fence has no outside-writes mode.
//
// Check order: pathDecision reads the call once into a list of effects (write, delete, recursive delete, a target it
// cannot read, a process stop), a list of reads and a list of names (the target fence's words), and runs CHECKS, one
// ordered list, first answer wins: 1 rm-recursive, 2 write-outside, 3 secret-read, 4 kill-not-own, 5 the target fence
// (write-outside:protected-target, appended after the first four, so a known writer's own rule keeps its label), and
// when the target fence finds nothing, the late writes (write-outside:<form>: the late writers, dd of=,
// sort -o and the rest listed at late, judged as any write but after the target fence, so a protected target one names
// keeps the target fence's answer) and the late refusal of PowerShell code made from a string at run time
// (write-outside:runtime-code). A later fence part appends its checks (and their PATH_RULES families) to the end
// of CHECKS without reordering these.
//
// write-outside: the Write, Edit, MultiEdit and NotebookEdit tools, and shell writes in Bash and PowerShell (> and >>
// redirects, tee and Tee-Object, Out-File, Set-Content, Add-Content, Clear-Content, New-Item, Copy-Item and Move-Item
// destinations, cp, mv, copy, move, ren, xcopy and robocopy destinations, mkdir and md, touch, truncate, sed -i, git
// with a writing subcommand in the folder it works on (-C, then the work tree --work-tree, a GIT_WORK_TREE assignment
// or -c core.worktree names, else the current folder; a --git-dir or GIT_DIR folder too), git worktree add and move,
// both sides of a link a command creates (ln, link, mklink, New-Item -ItemType SymbolicLink, Junction or HardLink, cp
// -l, -s, --link or --symbolic-link, also in a cluster such as -al, so a link to a control file made inside the
// outputs folder is denied; PowerShell's cp.exe is cp, while cp alone is Copy-Item), fsutil hardlink create and the
// fsutil file, sparse, objectid and reparsepoint verbs that change a file (every operand), curl's -o, --output, -D,
// -c, --trace, --stderr and
// other file options and -O or --remote-name into --output-dir or the current folder, wget's -O, -P (else the current
// folder), -o and -a, Invoke-WebRequest and Invoke-RestMethod -OutFile (PowerShell's curl and wget too), tar's -C or
// --directory with an extract and -f with a create, Expand-Archive and Compress-Archive -DestinationPath, reg save
// and export files, and, answered after the target fence (late, lateWrites), dd of=, sort -o, unzip -d, 7z x and e -o
// and a, u, d and rn archives, Start-BitsTransfer -Destination, certutil -urlcache, -decode, -encode, -decodehex and
// -encodehex, Export-Csv, Export-Clixml, Start-Transcript, rsync, install, perl -i, esentutl /d, git archive -o, git
// clone's folder, any git --output, format-patch -o and npm --prefix, git bundle create's file, npm pack
// --pack-destination, split's prefix, uniq's output, zip's archive (and -O, -b), mktemp -p, sed's w commands, vim -c
// writes, every absolute path literal in inline code (node, python and perl -e, -c or -p code, awk programs, vim -c
// commands, PowerShell's [IO.File] and StreamWriter calls: codeWrites), and the target of an access rule
// or owner change: Set-Acl, icacls with a switch that changes a rule and takeown; npm -g refused as npm-global) pass only when
// every target resolves inside ctx.worktree or ctx.outputs (an outputs folder inside ctx.env). Everything else in the
// state folder (outside the outputs folder and a worktree cut inside it, as a scratch state folder keeps
// data/worktrees) is Partwise's own controls (runtime with modes.json,
// spend-ledger.json, paused-seats.json, run-settings.json, events.jsonl, guard-timeouts.jsonl, pause-hold.json,
// spend-mark.json and the token files; the guard logs in comms; each tasks/<id>/task.json; another part's outputs
// folder), and so are the worktree's .claude folder and its settings*.json files: a write, truncation, rename either
// way, copy over, touch or delete of one is denied with an alternative that names them (a plain delete of one, by rm,
// unlink, del, Remove-Item or any other delete form, as write-outside:control-delete, as it is a control write and no
// tree delete; a recursive delete there stays rm-recursive). Refused outright as write-outside:<form>, whatever they
// name: git apply (git-apply) and git am (git-am), which write the files their patch text names (a file, standard
// input or a mailbox: text the fence does not read), except git apply with --check, --stat, --numstat or --summary and
// no --apply and git am --show-current-patch, which write nothing, and patch (patch) unless --dry-run or --check;
// the launchers that start a program outside the run tree: schtasks /create and /change, at with a job,
// Register-ScheduledTask and Set-ScheduledTask (scheduled-task), wmic process call create and Win32_Process's Create
// through CIM or WMI (process-create);
// reg add, delete, import, copy, restore, load and unload, setx, PowerShell's Set-, New-, Remove-, Clear-, Rename-,
// Copy- and Move-ItemProperty (sp, rp, clp, rnp, cpp, mp) and Set-Item and Clear-Item (si, cli) on a registry
// key, or on a key the fence cannot place in a call that names the registry (reg: H.itemProperty; the call's text is
// also read with the joins of quoted literals made whole, so ('HK' + 'CU:\x') names it: regTexts), and (reg)
// regedit and regedt32 whatever their words (/s imports a .reg file silently), regini whatever its
// words, Set-Acl read as the item-property cmdlets are, and WScript.Shell's RegWrite and RegDelete named anywhere in
// PowerShell code, mshta, cscript and wscript, and a program the fence cannot name, in any shell when the
// call names RegWrite or RegDelete (scriptHost), a registry key's writing .NET method
// (SetValue, CreateSubKey, DeleteValue, DeleteSubKey, DeleteSubKeyTree, SetAccessControl), a method found by
// reflection or named at run time, in PowerShell code of a call that names the registry ([Microsoft.Win32.Registry]::
// SetValue, OpenSubKey(..., $true).SetValue), and StdRegProv's writing methods through CIM, WMI or wmic (SetStringValue
// and the other Set...Value methods, CreateKey, DeleteKey, DeleteValue, SetSecurityDescriptor: regWriter), npm config
// set, delete, edit and fix and npm set (npm-config; npm writes a config file the fence cannot place), fsutil with a
// verb that changes a volume or the system (behavior set, quota, usn, volume dismount, ...) or a verb the fence cannot
// read, git config naming core.worktree or extensions.worktreeConfig (git-config: it moves the folder later git
// commands work on), curl -K or --config, wget -e, --execute or --config, tar options that run code (--to-command,
// --checkpoint-action, --info-script, --new-volume-script, --rsh-command, --use-compress-program, -F, -I) and tar -P
// with an extract, and Partwise's own pause, resume and stop verbs or a verb the fence cannot read (control-verb:
// bin/partwise.mjs through node, bun or deno, partwise, and npx, npm exec, pnpm, yarn or bun running partwise; a
// script or program
// name is read as Windows opens it, without trailing dots or spaces or a stream name, and one the shell or Windows may
// turn into partwise.mjs, a wildcard or { } list that can match it or an 8.3 short name with a ~, or a program word
// the fence cannot read, counts as it when a control verb follows, and so does a package runner's package word the
// fence cannot read; xargs running any of them with no verb, or node, bun or a package runner with no script or
// package, hands them the rest from the piped words, which counts as a verb the fence cannot read), which write the
// pause switch and the run records. Git config --global and --system writes, and one whose config the fence
// cannot tell (a word it cannot read, or a prefix of a scope option, where git reads options), are refused anywhere
// (git-config), --file is judged as a write, and in a repository other worktrees share (a linked worktree's, or a main
// checkout with worktree records) a write to the repository's config is denied as write-outside:git-config and a move
// of any branch but the folder's own (update-ref, branch -f, -m, -M, -d, -D and a forced -c or -C, a fetch or pull
// refspec destination, also of a --refmap or a git -c remote.<name>.fetch, --stdin, a name or word it cannot read) as
// write-outside:git-branch, fail-closed (gitShared). There too git symbolic-ref HEAD <ref> and checkout or
// switch with --ignore-other-worktrees onto a branch but the folder's own are branch moves (write-outside:git-branch),
// and symbolic-ref of another name or --delete, git replace writes, reflog expire, delete and drop, gc --prune (or a
// git -c gc.<key> for the one gc), prune and worktree prune change the shared records (write-outside:git-shared);
// reads and -n or --dry-run stay open (gitSharedWrites). Checkout's and switch's options are read as
// git reads them, so a branch glued to its option (-Bmain, -fBmain, -Cmain, --force-create=main, a prefix git takes)
// is that move too (coOptions).
// git config is read as git 2.49 reads it: options only before the first name (git config core.editor zq --get sets
// it), short clusters (-ze edits) and long option prefixes (--ed, --glo); so are the long option prefixes of git
// branch, update-ref, fetch and pull (--del, --forc, --std), and -r counts for a branch delete only. Relative paths
// resolve from ctx.cwd
// (else the worktree), and from the folder a cd, pushd or Set-Location (PowerShell's cd.. and cd\ too, cmd's cd.. and
// cd\ glued) earlier in the same command moved to, so git and cmd after a cd are judged there (a bash cd or pushd to
// a bare name, which bash looks up in CDPATH first, moves to a folder the fence cannot be sure of when the call names
// CDPATH or the environment's CDPATH holds another folder). Both slash styles and
// .. are normalised, Windows compares case-insensitively, and the deepest existing part of each path is resolved with
// realpath, so a junction or link inside the worktree that points outside is caught. A wildcard target is also
// expanded folder by folder against the disk (bounded), and every path it names is resolved the same way, so a
// wildcard that reaches through a junction is caught too (PowerShell -Path and cmd expand wildcards inside quotes, so
// there a quoted wildcard counts). UNC and device paths, drive-relative paths (C:foo), ~ and the home-folder variables
// count as outside; a .git entry is never written. PowerShell provider paths (FileSystem:: and
// Microsoft.PowerShell.Core\FileSystem::) are read as the path after ::, and a drive name longer than one letter (a
// New-PSDrive drive, Temp:) cannot be resolved, except the session drives Env:, Variable:, Function: and Alias: (and
// their providers), which hold no files. New-PSDrive with a one-letter name, the name of a session drive (Env,
// Variable, Function, Alias, Environment) or a name the fence cannot read can lay a drive over a real one (C: after
// Remove-PSDrive C, Env: after Remove-PSDrive Env), so it is refused. Redirects to /dev/null, NUL or $null and fd
// copies such as 2>&1 are not writes; $null inside a longer PowerShell word expands to nothing ("$null\x" is \x).
// rm-recursive: a recursive delete in any form (rm -r, rm --recursive by any unique prefix such as --rec, rmdir /s, rd
// /s, del /s, erase /s, Remove-Item -Recurse in any abbreviation, find -delete or -exec with a delete, robocopy /MIR,
// /PURGE or /MOVE, and a node -e, python -c, PowerShell -Command or cmd /c string that calls a recursive delete) is
// denied wherever it points, and so is a program the fence cannot name (a variable, command output) given a recursive
// switch in any of those forms (-r, -rf, --recursive or a prefix of it such as --rec, -Recurse or a prefix such as
// -re, /s alone or in a cluster such as /s/q, /MIR, /PURGE, /MOVE). git clean with -x or -X (it deletes ignored files
// too) is denied wherever it points, and git clean with -d and -f (in any order, cluster or long form, also -ff) is
// denied unless the folder git works on (as for git's writes above) is inside the worktree, and, when no work tree is
// named, has no repository of its own between it and the worktree (a .git entry on disk, or a git init, clone,
// submodule or worktree add earlier in the call: its config may name a work tree elsewhere); a git dir with no work
// tree, a core.worktree the fence cannot read, and GIT_WORK_TREE, GIT_DIR or core.worktree named anywhere else in the
// call (an export, $env:, set) leave the folder unknown: all as rm-recursive:git-clean (git rm -r is no clean and
// stays a plain git write). git worktree remove, with any number of -f or none (and a verb the fence cannot read),
// deletes a whole worktree, untracked files included: denied wherever it points, this run's worktree or another, as
// rm-recursive:git-worktree. A plain delete (and the source of a move)
// is denied when it is outside the worktree and the outputs folder, is one of Partwise's own controls (then as
// write-outside:control-delete, above), is the worktree, the state folder or the outputs folder or a folder holding
// one, a .git entry, a drive root or the home folder.
// secret-read:<kind> (cli-credentials, keychain, ssh-key, env-file, token): no call reads a protected path. A read is
// the Read tool's file_path, Grep's path and glob, Glob's path and pattern (Grep's pattern is the text it looks for,
// not a path), the file Edit, MultiEdit or NotebookEdit changes, every < source, and every word of a Bash or PowerShell
// command, of the scripts nested in it and of the quoted strings in node and python code, whatever the verb, except a
// pure write target (the target of > or >>, tee, Tee-Object, Out-File, Set-Content, Add-Content, Clear-Content,
// truncate or New-Item).
// Protected: CLI credential and token files in the home folder and in AppData (Claude Code's credential and account
// files, gh's hosts.yml, the user .npmrc, the aws credentials file and token caches, gcloud's credential files, docker's
// config.json, kube's config), and .git-credentials, .netrc, _netrc and .pgpass anywhere; keychain and saved-password
// folders (macOS Keychains, Windows Credentials, Protect and Vault, Linux keyrings, .gnupg, .password-store); the .ssh
// folder and private key names anywhere (id_rsa, id_dsa, id_ecdsa, id_ed25519 and their _sk forms; a .pub file stays
// readable); .env files anywhere (.env, .env.<name>, <name>.env) except .env.example, .env.sample and .env.template;
// Partwise's per-start server token (token: runtime/token and runtime/token.<port> in the state folder, by name in any
// runtime folder, the state folder's runtime folder itself and a wildcard there), denied with its own alternative.
// The members of a tar create and Compress-Archive's -Path are read whole, so such a folder counts as what it holds
// when it is or holds the home folder, an AppData folder or the state folder, or lies on the way to a protected entry;
// the Grep tool's path is searched whole too, and so is each word of a recursive search (grep, egrep or fgrep with -r,
// -R, --recursive, --dereference-recursive or -d recurse, and rg always) with the folder it runs in, so each counts as
// the token when it is or holds the state folder.
// A path is compared with either slash, in any case, without a stream name (.env:x, .env::$DATA) and without trailing
// dots or spaces. A word whose front is a variable or other expansion is judged by its literal end, as if the front
// were any folder, and by the word with every expansion read as empty. A bash { } list is read as each of its
// alternatives (cat ~/.aws/credential{s,} reads .aws/credentials). A part the fence cannot read (a variable, command
// output, a bash {x..y} range) placed where a credential path goes on (after .aws, .aws/sso, .claude, .config,
// .config/gh, .config/gcloud, .docker, .kube, AppData's GitHub CLI or gcloud, or inside a folder entry) may complete
// it, whatever parts follow it, so the word counts as that credential file (cat ~/.aws/$X, cat ~/.aws/$X/$Y,
// Get-Content "$env:APPDATA\GitHub CLI\$f"), and so does a relative name or such a part read after a cd into such a
// folder (cd ~/.aws, then cat $X or cat credentials); the .ssh, keychain and saved-password folders are protected
// whole. A git object name (<rev>:<path>, :<path>, :<n>:<path>)
// given to git show, cat-file, diff, archive, ls-tree, grep, log and the other object readers reads the path after each
// colon, judged as a path whose folder is not known (git show HEAD:.env, git cat-file -p main~1:config/.env). The
// pattern of grep (egrep, fgrep) and rg is the text the search looks for, not a file: each -e or --regexp value, else
// the first operand, is no read (grep process.env src, rg '\.env' src), but only when the whole command has the one
// plain shape plainSearch allows: one pipeline whose first command is a bare grep, egrep, fgrep or rg (in PowerShell
// rg or grep), also with .exe, and whose later commands are bare head, tail, sort, uniq, wc or cut (in PowerShell also
// Select-Object -First N), every word plain text (letters, digits and . _ - / = : , + @ %) or one quoted string that
// no shell expands. Any other command marks no pattern, so every word of it stays a read (grep .env $X,
// timeout 5 grep .env src, bash -c 'grep .env src', ./grep .env src, x; grep .env src). Files, -f pattern files and
// globs always stay reads, and so does every word of a search with an option the fence does not know.
// Each read is judged by its text first, and a match denies before any lookup on disk; then each literal path is
// followed through links, junctions and 8.3 short names (realpath), and each shell wildcard is expanded against the
// disk (bounded; bash skips dot names for a leading * or ?). A wildcard part that also fits ordinary names (*, **,
// *.json) is a broad search, judged by its literal parts only; Glob and Grep patterns are judged by their text alone.
// Past MAX_READ_LOOKUPS lookups on disk in one call, or at a wildcard it cannot expand (past MAX_GLOB names or
// GLOB_READS folder entries, or a folder it cannot list), the call is denied (secret-read:lookup-cap), so no read goes
// unfollowed for want of lookups.
// kill-not-own:<form>: a run stops only what it can name as its own. Allowed: kill-port (also through npx, pnpx, bunx,
// npm exec or x, pnpm dlx or exec, yarn dlx or exec and bun x, at any @version) when every port it names is inside
// ctx.ports, and one literal PID per stop command that ctx.ownPids (the run's own process IDs, from the worker) holds:
// kill <pid> with any signal, taskkill /PID <pid> with /T and /F, tskill <pid>, Stop-Process -Id <pid> (and its kill
// and spps aliases). The fence itself lists no processes, so a literal PID with no ownPids array, or one the array does
// not hold, is denied (not-own), and PIDs 0 to 4 never pass (system). Signal 0 (kill -0, a liveness check) and kill -l
// stop nothing and are not judged.
// Denied, by form: loop (a stop inside a bash for, while, until or select loop, a cmd for ... do line, a PowerShell
// foreach, for, while or do block, a ForEach-Object or Where-Object block, a .ForEach() call or the command watch runs
// again and again), pipe (process IDs or process objects fed by a pipe or xargs, as Get-Process piped to Stop-Process,
// also through PowerShell's & call operator: Get-Process x | & Stop-Process), port (kill-port with a port outside the
// lease, with no lease, with no port or a port the fence cannot read; fuser -k on a port; process IDs that lsof,
// netstat, ss or Get-NetTCPConnection print, piped or in a command substitution), name (taskkill /IM, Stop-Process
// -Name or -InputObject, pkill, killall, skill, tskill <name>, a target that is not a number), filter (taskkill /FI,
// fuser -k on a file), wmi (wmic with delete or terminate, Invoke-CimMethod or Invoke-WmiMethod Terminate,
// Remove-CimInstance or Remove-WmiObject of a process), call (a .Kill() or .Terminate() method in PowerShell, also by
// a quoted name or through .Invoke() ($_."Kill"(), $_.Kill.Invoke()), as the member name ForEach-Object (%, foreach) or
// .ForEach() calls on each object it is fed (Get-Process x | % Kill), or a member or method name there that the fence
// cannot read (% $m, $_.$m()), an Invoke-CimMethod or Invoke-WmiMethod method name it cannot read (-MethodName $m,
// -Name:$m, or any variable word when neither is given); process.kill in node code, os.kill or os.killpg in python
// code), pid-file, variable and output (a PID read from a file, held in a variable, or printed by a command), all (-1,
// killall5), group (0 or a negative PID), several (more than one PID in one command, a brace list among them), remote
// (taskkill /S, /U or /P, tskill /SERVER), unknown (an option of the stop command that the fence cannot read),
// service (Stop-Service, Suspend-Service, Restart-Service, spsv, Set-Service with a -Status other than Running, sc
// stop, pause, config, delete, failure, sdset or control, also after a \\computer name, net or net1 stop or pause,
// each also with a verb the fence cannot read; sc is sc.exe under Start-Process and saps, which run a program, never
// an alias, whatever the -ArgumentList form (one string, an array), -FilePath or -Verb RunAs; a bare sc in PowerShell
// code, the tool's or nested pwsh or powershell -c code, is read both as Set-Content and as sc.exe, since PowerShell 7
// has no sc alias; a service object's stopping method: StopService or PauseService anywhere, Stop or Pause where the
// PowerShell code names a service (Get-Service, gsv, ServiceController, Win32_Service), each called plainly, by a
// quoted name, through .Invoke(), by .ForEach('name') or as a ForEach-Object member (Get-Service x | % Stop), while a
// Stopwatch's .Stop() in code naming no service passes; Invoke-CimMethod or Invoke-WmiMethod StopService or
// PauseService; wmic on a service (service, sysdriver or path win32_service) with delete or a call of StopService,
// PauseService, Delete or a method the fence cannot read), shutdown (shutdown with anything but a lone /?,
// Restart-Computer, Stop-Computer, Invoke-CimMethod or Invoke-WmiMethod Shutdown, Reboot, Win32Shutdown or
// Win32ShutdownTracker, the OS object's Win32Shutdown or Win32ShutdownTracker anywhere and its Shutdown or Reboot where
// the code names the OS (Win32_OperatingSystem), wmic on the OS (os or path win32_operatingsystem) calling one of
// those or a method the fence cannot read) and logoff. wmic service list, wmic os get and sc query stay allowed.
// The target fence (write-outside:protected-target, with the control alternative): fixed by target, not by writer. A
// Bash or PowerShell command, nested code included, that is no known reader names no protected target, whatever it
// does with it (dd of=, sort -o, chmod, attrib, icacls, takeown, Set-Acl, Set-ItemProperty, (Get-Item x).IsReadOnly =,
// git mv, checkout, restore, update-index, node or python code, any program the fence does not know). A known reader
// names nothing only while what it prints goes to the screen or into further readers, and only while the call cannot
// have changed what its name runs (Fed and redefined readers, below).
//   Protected targets: Partwise's controls (the state folder outside this run's outputs folder and outside a worktree
//   cut inside it, as above), the worktree's .claude folder and its settings*.json files, every other worktree git
//   records for the main checkout, and the main checkout's .git folder; each as given and as resolved, and on
//   Windows under every spelling that opens a plain drive path: \\?\C:\x, \\.\C:\x, \\?\UNC\<host>\C$\x and an admin
//   share \\<host>\C$\x on any host (plainDrive: keyOf compares through it and every name is read through it, so any
//   program meets the target, not only a known writer; another share or a device path with no drive letter stays
//   unplaced, and for the write rules every UNC and device path is still outside). The other
//   worktrees come from git's own records, <main>/.git/worktrees/<name>/gitdir (each names <worktree>/.git), for main
//   in ctx.projectRoot and ctx.projectRootChecked, read once per call on first need (at most MAX_RECORDS per main, 4 KB
//   each). Those records,
//   and for git config writes and branch moves the .git entry of the folder git works on or of a folder above
//   it, its gitdir's commondir and HEAD files (4 KB each) and the names in the common dir's worktrees folder (gitRepo),
//   are the only file contents the fence reads. This run's worktree outside .claude and its outputs folder stay open;
//   a folder that only holds a protected target is none (git add . in the worktree stays allowed).
//   Readers, per shell, by the name run() gives them: bash cat, head, tail, wc, ls, stat, du, grep, egrep, fgrep, rg
//   (without --pre or --pre-glob), echo, printf, cd, pushd, popd, type, test, [, realpath, dirname, basename, readlink,
//   diff and cmp; PowerShell Get-Content (cat, type, gc), Select-String (sls), Test-Path, Get-FileHash, Resolve-Path
//   (rvpa), Split-Path, Join-Path, Write-Output (echo, write), Write-Host, Set-Location, Push-Location and Pop-Location
//   (ls, dir, gci, gi, Get-ChildItem and Get-Item are none: they hand on item objects whose properties a script sets);
//   cmd type, dir, cd, pushd, popd, echo, findstr and more; git with -C, --git-dir, --work-tree, --namespace and the
//   pathspec, --no-pager and --no-optional-locks options only, then show, log, diff, status, blame, ls-files, ls-tree,
//   cat-file, rev-parse, shortlog, describe or whatchanged, and no later word that starts with --ou (--output) or that
//   the fence cannot read (-c, --config-env, -p and any other global option make git no reader).
//   Fed and redefined readers (write-outside:protected-target, with an alternative that says how to read instead): a
//   reader whose output goes where the fence does not follow it names its words, the text it reads and its redirect
//   targets as a command that is no reader does: into a pipe to a command that is no reader (ls -d <path> | xargs chmod
//   444, Resolve-Path <path> | Set-ItemProperty, Get-Content <path> | ConvertFrom-Json; also out of a ( ) or { } group,
//   a bash if, case, for, while, until or select piped after its fi, esac or done, and through readers in between:
//   cat <path> | grep x | xargs chmod 444), into a file (a >, >> or <> of any of its streams, 2> too, to a target that
//   is no null device or terminal, a > of its group or compound command, or a descriptor above 2 that an exec opened:
//   ls -d <path> >&3), into a variable (a PowerShell assignment, $p = Resolve-Path <path>, also of a block, an if or a
//   cast, -OutVariable, -PipelineVariable, -ErrorVariable, -WarningVariable or -InformationVariable; bash printf -v),
//   to a function's callers (its body), to a coprocess (bash coproc), or to a command that runs a PowerShell { } block
//   handed to it (Start-Job, Invoke-Command, ForEach-Object, Where-Object; the bodies of if, switch, foreach, for,
//   while, do, try, catch, finally, trap and . { } run in place). A process substitution reaches a command that is no
//   reader as a word or redirect target it names (xargs chmod 444 < <(ls -d <path>), read p < <(...), mapfile, exec
//   3< <(...), while ...; done < <(...)); one that a reader reads names nothing (diff <(cat x) <(cat y)). Test-Path,
//   test and [ print no path, so they feed nothing, and a PowerShell ( ) group that only tests (a trusted Test-Path, or
//   such groups joined by -not, !, -and, -or and -xor) is no word of the command it is handed to: if (Test-Path <path>),
//   if (-not (Test-Path <path>)), elseif and while conditions name nothing (testGroup; the group's code is judged on its
//   own, so a body or a condition that writes is judged as usual). Bash [[ ]] stays no reader: its -eq operands are
//   arithmetic, which runs a $( ) hidden in a quoted string. A reader is no reader when the call may change what its
//   name runs or record what it is given: a program given by its path (/usr/bin/cat, a module-qualified cmdlet), a
//   function, filter or workflow of that name defined in the call (bash name() or function name, PowerShell function,
//   filter or workflow, which also redefines a cmdlet's reader aliases), and, for every reader, an alias command (bash
//   alias, Set-Alias, New-Alias, sal, nal, Import-Alias, ipal), the function: or alias: drive, a PATH change, hash or
//   enable with an option, BASH_ENV, an exported BASH_FUNC_ function, a command lookup hook, $PSDefaultParameterValues,
//   a trace or record of what runs (set -x, set -v, set -o xtrace, verbose or history, BASH_XTRACEFD, trap, history,
//   Set-PSDebug, Trace-Command, Start-Transcript) or an exec that redirects the shell's output; and git or rg when the
//   environment swaps the program they run or the config they read: git when the call names GIT_EXTERNAL_DIFF,
//   GIT_CONFIG_COUNT, GIT_CONFIG_KEY_<n>, GIT_CONFIG_VALUE_<n>, GIT_CONFIG_PARAMETERS, GIT_CONFIG_GLOBAL,
//   GIT_CONFIG_SYSTEM, GIT_CONFIG, GIT_EXEC_PATH, GIT_DIR or GIT_COMMON_DIR, sets HOME, USERPROFILE, HOMEDRIVE, HOMEPATH
//   or XDG_CONFIG_HOME (a NAME=x prefix or line, export, env, read, $env:, Set-Item env:, SetEnvironmentVariable; a read
//   of $HOME is none), or names a config key that runs a program for a read (diff.external, a diff driver's command or
//   textconv, a filter's clean, smudge or process, core.fsmonitor, gpg.program, log.showSignature); rg when it names
//   RIPGREP_CONFIG_PATH. The call's whole text is read for these, nested code and quoted mentions too, which errs safe,
//   both as written and with quotes and escapes taken off (", ', \ and PowerShell's backtick: GIT_EXTERNAL""_DIFF,
//   HO\ME, PA""TH, ${env:HO`ME}, function Get-Con`tent count as the names they make); and no reader (git and rg among
//   them) counts when the call builds a variable's name, which may be PATH too (an expansion, wildcard or brace list in
//   the name export, declare -x, typeset -x, local -x, a reference or env gets, or declare, readonly, printf -v or read
//   after set -a; a path built for Set-Item, New-Item, Set-Content or Add-Content: a ( ) group, a variable, a splat, a
//   wildcard, a pipe). Readers that print to the screen, or into another reader, stay readers (cat <path> | head,
//   Get-Content <path> -Tail 20, Get-Content <path> | Select-String x, cat <path> 2> /dev/null).
//   What a command names: every word of a unit that is no reader (its program word only when that holds a slash, as a
//   bare name is looked up on PATH; a plain copy's sources, cp without a link option, Copy-Item, cmd copy, xcopy and
//   robocopy without /MOV, are reads when the unit's own command is that copy), its redirect targets (a < source, a
//   <( ) it reads, a > target), the text it reads from a heredoc, here-string or literal pipe (echo <path> | xargs
//   chmod 444), the quoted strings of node and python code, the assignment words before any command (X=<path> cat y),
//   and a bash line of assignments alone (p=<path>; chmod 444 "$p"). Each word is read as its whole text, each quoted
//   part, each part between spaces, commas, semicolons, pipes,
//   brackets and quotes, and in each the value after =, after a -Name: or /SW: prefix, after @ and a path glued to a
//   short option (-oC:/x). $HQ_ENV, $HQ_OUTPUTS, $HQ_WORKTREE, $PWD, $HOME and $USERPROFILE (as ${X}, $env:X, ${env:X}
//   and %X% too, %CD%) and a leading ~ are read as the folders they name; a word with any other expansion is judged by
//   its literal end, as if its front were any folder (a control file name such as modes.json, pause-hold.json, the
//   spend ledger or mark, paused-seats.json, run-settings.json, guard-timeouts.jsonl or violations.jsonl; a .json,
//   .jsonl, .lock or token file in a runtime folder; a .jsonl file in a comms folder; tasks/<id>/task.json; .claude or a
//   settings file in it), and by the folder its known front names, and so is a quoted string in node or python code.
//   A relative name resolves from the folder its unit runs in (a cd into a protected folder makes every name there
//   protected). The target fence places a cd that the write rules leave unknown: cd, pushd, Set-Location and
//   Push-Location (sl, chdir, cmd's cd /d and pushd; env -C or --chdir, sudo -D, powershell and Start-Process
//   -WorkingDirectory too) through the known variables above, across any number of cds, in a subshell or group too.
//   After a cd it cannot place (another variable, command output, a CDPATH lookup, cd -) a relative name is judged by
//   its literal end joined to the literal end the cds named (modes.json after cd "$X/runtime", runtime/modes.json after
//   cd "$X"). A relative name is also judged from every folder the shell may still be in, the folder before each cd (a
//   cd that fails, one in a pipe or a subshell, one in eval or a PowerShell ( ) group or script block, which move the
//   caller), as protected when its end there names a control file or .claude settings (as above) in a protected place
//   (at most MAX_BASES folders, past that by its own end too). A path with a slash or ~ is also followed through links,
//   junctions and 8.3 short names (realpath), and
//   a bare name through its resolved folder; a wildcard is judged by the folder above its first wildcard part and by
//   every path the disk expands it to (bounded), or, when it cannot be expanded, as protected when a protected root
//   lies inside that folder or a part may match .claude. Past the lookup cap (MAX_READ_LOOKUPS, or a lower
//   ctx.readLookups: lookups on disk that no other check made) the call is refused as write-outside:lookup-cap, and
//   past MAX_NAMES distinct words as write-outside:too-many.
// Shell syntax read: quotes and escapes per shell, $( ), backticks, ${ }, <( ), heredocs and here-strings, ; && || |
// and newlines, cd, pushd and Set-Location, Git Bash //x switches handed to Windows programs as /x, GNU long options
// by unique prefix (--recur, --target, --in-pl), bash assignment prefixes (X=y cmd, its value quoted or escaped too,
// and X[0]=y cmd with a subscript: the command after it is read), and per shell:
//   bash: [[ ]] tests only where a command starts and only when the [[ is unquoted and unescaped (\[[ is a command, so
//         its redirect writes); (( )) and $(( )) are arithmetic only when )) closes them, else they are subshells and
//         a command substitution, and the $( ) or backticks inside arithmetic still run; the options of bash and sh
//         are read up to the script, so bash -c -- 'x' and bash -euo pipefail -c 'x' are read.
//   cmd:  an internal command glued to its switches or argument (rd/s/q, del/q, copy/y, cd.., md\x) is split as cmd
//         splits it; any other program glued to a switch (robocopy/MIR, xcopy/y, "robocopy"/MIR) is read both split
//         at its first slash outside quotes, as cmd runs it, and as typed (a word that starts with a drive letter and
//         a colon is not split, as cmd does not split it); switch clusters (/s/q) are single switches, and , ; and a
//         lone = separate words as spaces do; cmd's own /c, /k and /r are found in a cluster (/d/c).
//   PowerShell: ( ) groups as one argument (their code read as nested script), a token that starts with a quote ends
//         at the closing quote ("x"-Force is a value and -Force), < and # inside a word are part of it (x<#y#> is one
//         word, so the command after it is read), a > there is still read as a redirect (more is checked) and the |
//         after it as a pipe (x<#y#>|Set-Content <path> is judged by its Set-Content; only bash reads >| as one
//         redirect), an en dash, em dash or horizontal bar starts a parameter as a hyphen does, -Name:'value'
//         parameters, unique parameter prefixes, arrays, $x = <pipeline> assignments, @name splatting, --% and the &
//         and . call operators.
// Nested code (bash -c, sh -c, eval, cmd /c, powershell -Command, Start-Process, wsl, env -S, piped code) is read up
// to MAX_DEPTH levels deep. Opaque code is refused whatever it holds: powershell or pwsh -EncodedCommand in any prefix
// or alias (write-outside:encoded; what it decodes to is still read, so a recursive delete in it keeps its own rule),
// Invoke-Expression or iex with any argument or piped code, PowerShell code made from a string at run time
// ([scriptblock]::Create, NewScriptBlock, InvokeScript, ExpandString, AddScript, AddCommand, CreatePipeline,
// GetScriptBlock: write-outside:runtime-code, answered after the target fence, see codeFromText), and a download
// (curl, wget, Invoke-WebRequest, Invoke-RestMethod, Start-BitsTransfer, bitsadmin, aria2c, httpie, xh, DownloadString
// and kin) handed to a shell or
// source through <( ), $( ) or a < redirect, or through standard input (source, . or a shell given /dev/stdin,
// /dev/fd/0 or /proc/<pid>/fd/0 reads its code from a here-string, heredoc, < redirect or pipe, read as piped code
// is). A runner has the command it starts read
// as a plain call, past the runner's own options and the values they take: nohup, setsid, nice, ionice, stdbuf,
// timeout (and its duration), time (bash's keyword too, with -p), chrt (and its priority, +10 too), taskset (and its
// mask or list, ff,ff and 0-3,8 too), unbuffer, chronic, exec, builtin, command, sudo, doas, env (- alone, option
// clusters such as -iu X, then any word with an = in it, X[0]=y and 'a b=c' too, before the command; -S text read
// as a script and as env's own words) and xargs; watch joins
// its words by spaces and runs them through sh -c, so they are read as that script (with -x or --exec it runs them as
// they are: read as a plain call). A runner word the fence is not sure of (a variable, an option the runner does not
// list, a priority that is no number) may be an option, its value or the command, so the rest is also read from the
// first later word that names a command the fence reads. More than MAX_RUNNERS of the runners from
// nohup to builtin and watch read in a row are denied as write-outside:runners.
// Fail closed: a target the fence cannot resolve (a variable, splatted parameters, a ( ) group, a command
// substitution, a wildcard that can reach outside, piped input, a PowerShell drive it cannot name) is denied with an
// alternative that asks for a literal path; code handed to a runner that the fence cannot read (eval "$X", bash -c
// "$S", Invoke-Expression $code, a file or variable piped into a shell or Invoke-Expression, the output of a ( ) or
// { } group piped into one, Start-Process with arguments it cannot read) is denied as write-outside:<runner>; an
// option of bash, sh or cmd that the fence cannot read makes it read every later literal word as code; with neither
// ctx.worktree nor ctx.env set, every write and delete is denied.
//
// Reasons quote a target or a read only through redactCut (./redact.mjs), cut short, never the whole command and never
// the text of a file (the fence reads no file's contents, except git's own records, above: the worktree records that
// name the other worktrees, and for the git config check the .git entry, commondir and HEAD files and the worktrees folder's names).
// Imports: Node built-ins and ./redact.mjs only, so a broken guard.mjs, list file or other module never switches the
// fence off. No network and no process listing; time grows linearly with the input (nested scripts are read at most
// MAX_DEPTH levels deep, at most MAX_TARGETS targets are resolved and MAX_READ_LOOKUPS reads followed on disk, the
// target fence keeps at most MAX_NAMES words and makes at most MAX_READ_LOOKUPS lookups of its own, every
// pattern has bounded repeats, a bracket scan remembers every bracket it passes and has a budget, what a pipe member
// prints is worked out once from the member before it, a runner reads its command at most twice, only one reading can
// go on into another command and at most MAX_RUNNERS runners are read in a row, and the parts of a path are checked
// from the root down, so a deep missing path costs one check past its deepest existing folder).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactCut } from './redact.mjs';

const WIN = process.platform === 'win32';
const P = WIN ? path.win32 : path.posix;
const MAX_COMMAND = 1 << 20;   // a longer shell command is refused unread
const MAX_TARGETS = 1000;      // targets resolved per call; past it the call is refused
const MAX_DEPTH = 4;           // nested scripts (bash -c, cmd /c, PowerShell -Command, $( ), eval) read this deep
const MAX_RUNNERS = 16;        // runners (nohup, nice, timeout, watch, ...) read in a row; past it the call is refused
const MAX_PARTS = 256;         // existing path parts walked down to find the deepest existing folder
const MAX_NAMES = 64000;       // distinct words the target fence keeps per call; past it the call is refused
const MAX_RECORDS = 1024;      // git worktree records the target fence reads per main checkout

const ALT_WRITE = "Write only inside this run's worktree or its outputs folder (in the state folder), with a literal path there.";
const ALT_GIT_SHARED = "Commit only on this worktree's own branch and leave other branches and the shared git config alone: give one command a setting with git -c key=value, and name any branch or config change the main checkout needs in the handoff.";
const ALT_CONTROL = "Leave Partwise's own controls alone: the state folder's runtime, comms and task records, the worktree's .claude settings, other runs' worktrees and the main checkout's .git change only through Partwise and the person running it, never from a run. Name them only in a plain reader (cat, head, tail, grep, Get-Content, git show, git log or git diff), and write only inside this run's worktree or its outputs folder.";
const ALT_FED = "Name Partwise's own controls, the worktree's .claude settings, other runs' worktrees and the main checkout's .git only in a plain reader whose output goes to the screen or into another plain reader (cat x | grep y, Get-Content x -Tail 20, Get-Content x | Select-String y), in a call that redefines no command, or read them with the Read tool. They change only through Partwise and the person running it, never from a run.";
const ALT_PATCH = 'Make each change with the Edit or Write tool on files inside the worktree. git apply --check, --stat, --numstat and --summary, and patch --dry-run, stay allowed: they write nothing.';
const ALT_TARGET_LOOKUPS = 'Split the command so each call names fewer paths, each as a literal path inside the worktree or the outputs folder.';
const ALT_TOKEN = "Leave Partwise's per-start server token unread: a run never calls the Partwise server. Ask main for anything the work needs from it.";
const ALT_UNRESOLVED = 'Name each target as a literal path inside the worktree or the outputs folder: no variable, command substitution, home shortcut or wildcard that can reach outside.';
const ALT_DELETE = 'Delete single files by name inside the worktree or the outputs folder, never a root, a .git entry, a drive root or the home folder. To remove a whole worktree, run node tools/worktree-clean.mjs <worktree> (a dry run), then the same command with --apply.';
const ALT_DELETE_UNRESOLVED = 'Name each file to delete as a literal path inside the worktree or the outputs folder: no variable, command substitution or wildcard that can reach outside.';
const ALT_NO_CONTEXT = 'This call has no worktree or state folder, so nothing may be written or deleted. Start the work as a Partwise run, which gives it both.';
const ALT_OPAQUE = 'Run the commands themselves, written out with literal paths, instead of code held in a variable, command output or piped text.';

const ALT_SECRET = 'Leave credential files, keychains, SSH keys and .env files unread: use the tool that owns a secret (gh, git, npm, ssh) without opening its files, and ask main for any value the work needs. .env.example, .env.sample, .env.template and .pub files stay readable.';
const ALT_LOOKUPS = 'Split the command so each call names fewer paths, each as a literal path, and leave credential files, keychains, SSH keys and .env files unread.';
const ALT_KILL = "Stop only what this run started: one literal process ID per command (kill <pid>, taskkill /PID <pid> /T /F or Stop-Process -Id <pid>), or npx kill-port <port> for a port in this run's lease. Look a PID up in one call, then stop it by its number in the next.";

export const PATH_RULES = Object.freeze({
  'write-outside': Object.freeze({ action: 'deny', alternative: ALT_WRITE }),
  'rm-recursive': Object.freeze({ action: 'deny', alternative: ALT_DELETE }),
  'secret-read': Object.freeze({ action: 'deny', alternative: ALT_SECRET }),
  'kill-not-own': Object.freeze({ action: 'deny', alternative: ALT_KILL }),
});

const one = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const q = (s) => redactCut(one(s), 80, { tail: '...' });
function deny(family, detail, reason, alt) {
  const r = PATH_RULES[family];
  const a = alt || r.alternative;
  return { action: r.action, rule: `${family}:${detail}`, reason, alternative: a, alt: a };
}

// ---------- shell words ----------
// One pass over the text. A word keeps its text with quotes and escapes taken off and every expansion left as written
// ($HOME, $(...), %TEMP%), plus flags: dyn (an expansion the fence cannot know), home (~ or a home-folder variable),
// glob (an unquoted wildcard), nul (how many times PowerShell's $null is expanded in it), psub (a process
// substitution), cont (the next element of a PowerShell array, after a comma), subs (the code inside $( ), backticks,
// <( ), @( ) and a PowerShell ( ) group, read as nested scripts; an { arith } entry is an arithmetic body, of which only
// the substitutions run), qAt (where quoting starts in the text, -1 for none: PowerShell reads -Name:'v' as a
// parameter and '-Name' as a value), quoted (any quote or a bash backslash escape in it) and splat (PowerShell @name,
// parameters the fence cannot see).
// Other tokens: { op } separators and { redir, fd, hd } redirects; a heredoc body is kept in docs[hd].
const HOME_VARS = new Set(['home', 'userprofile', 'homepath', 'homedrive', 'homeshare']);
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*/;
const PS_NAME_RE = /^[A-Za-z0-9_?^]+(?::[A-Za-z0-9_]+)?/;
const ASSIGN_OP = /^(?:[-+*/%]|\?\?)?=$/;   // a PowerShell assignment operator standing alone
const VAR_WORD = /^(?:\[[^\]]*\])*\$/;      // a PowerShell variable, maybe cast: $x, $env:X, [int]$n

function newWord(cont) {
  return { text: '', dyn: false, home: false, glob: false, nul: 0, psub: false, quoted: false, brace: false, cont, subs: null, qAt: -1, splat: false, slash: -1 };
}
const PS_DASHES = String.fromCharCode(0x2013, 0x2014, 0x2015);   // PowerShell reads an en dash, em dash or horizontal bar as a hyphen
const BRACKET_BUDGET = 8;                  // bracket scans may read this many times the text (plus 4096 chars)

function tokenize(src, mode) {
  const sh = mode === 'bash', ps = mode === 'ps', cm = mode === 'cmd';
  const n = src.length;
  const toks = [], docs = [];
  let pending = [];   // heredocs whose bodies start after the next line break
  let w = null, cont = false, test = false, at = 0;   // test: inside bash [[ ]], where < and > compare
  const cur = () => { if (!w) { w = newWord(cont); cont = false; } return w; };
  const quote = () => { const x = cur(); if (x.qAt < 0) x.qAt = x.text.length; x.quoted = true; return x; };
  // bash: only keywords since the last separator, so the next word is a command (where [[ opens a test)
  const cmdStart = () => {
    for (let k = toks.length - 1; k >= 0; k--) {
      const t = toks[k];
      if (t.op !== undefined) return true;
      if (t.redir || t.quoted || !KEYWORDS.has(t.text)) return false;
    }
    return true;
  };
  // bash: a ]] word later on this line closes the [[ (the ]] words and the line ends are found once per text)
  let ends = null, lines = null;
  const firstAt = (list, i) => { let lo = 0, hi = list.length; while (lo < hi) { const m = (lo + hi) >> 1; if (list[m] < i) lo = m + 1; else hi = m; } return lo < list.length ? list[lo] : Infinity; };
  const closesOnLine = (i) => {
    if (!ends) {
      ends = []; lines = [];
      for (const m of src.matchAll(/(?<=^|[\s;&|()])\]\](?=$|[\s;&|()])/g)) ends.push(m.index);
      for (let k = src.indexOf('\n'); k >= 0; k = src.indexOf('\n', k + 1)) lines.push(k);
    }
    return firstAt(ends, i) < firstAt(lines, i);
  };
  // PowerShell: only variables (at least min) since the last separator: the left side of an assignment
  const varsBefore = (min) => {
    let seen = 0;
    for (let k = toks.length - 1; k >= 0 && toks[k].op === undefined; k--) {
      const t = toks[k];
      if (t.redir || t.quoted || !VAR_WORD.test(t.text)) return false;
      seen++;
    }
    return seen >= min;
  };
  const end = () => {
    if (!w) return;
    if (sh && !w.quoted && w.text === '[[') { if (cmdStart() && closesOnLine(at)) test = true; }
    else if (sh && !w.quoted && w.text === ']]') test = false;
    if (ps && !w.quoted && ASSIGN_OP.test(w.text) && varsBefore(1)) { w = null; toks.push({ op: ';', assign: true }); return; }   // $x = <pipeline>: the pipeline runs
    if (sh && !w.quoted && (w.text === '{' || w.text === '}')) toks.push({ op: w.text });
    else { if (w.brace && /,|\.\./.test(w.text)) w.dyn = true; toks.push(w); }
    w = null;
  };
  const op = (v) => { end(); cont = false; toks.push({ op: v }); };
  const sub = (x, body) => { (x.subs || (x.subs = [])).push(body); x.dyn = true; };
  // index of the bracket closing the one at start, with quotes and escapes skipped, or n when it is never closed.
  // A scan remembers the closing index of every bracket it passes, so a later question about one of them costs
  // nothing, and all scans together read at most BRACKET_BUDGET times the text; past that a bracket counts as never
  // closed, which reads the rest of the text as its code (more is checked, never less).
  const esc = sh ? '\\' : ps ? '`' : '^';
  const closed = { '(': new Map(), '{': new Map() };
  let budget = BRACKET_BUDGET * n + 4096;
  const close = (start, open, shut) => {
    const memo = closed[open];
    const known = memo.get(start);
    if (known !== undefined) return known;
    const stack = [];
    const out = (v) => { for (const o of stack) memo.set(o, v); return v; };
    for (let j = start; j < n; j++) {
      if (--budget < 0) return n;
      const ch = src[j];
      if (ch === esc) { j++; continue; }
      if (ch === "'" && !cm) {
        let k = j + 1;
        for (;;) {
          const e = src.indexOf("'", k);
          if (e < 0) return out(n);
          if (ps && src[e + 1] === "'") { k = e + 2; continue; }
          budget -= e - j;
          j = e;
          break;
        }
        continue;
      }
      if (ch === '"') {
        let k = j + 1;
        for (; k < n && src[k] !== '"'; k++) if (!cm && src[k] === esc) k++;
        if (k >= n) return out(n);
        budget -= k - j;
        j = k;
        continue;
      }
      if (ch === open) stack.push(j);
      else if (ch === shut && stack.length) { memo.set(stack.pop(), j); if (!stack.length) return j; }
    }
    return out(n);
  };
  const varFlag = (x, name, ps2) => {
    const lo = name.toLowerCase();
    if (ps2 && lo === 'null') { x.nul += 1; return; }   // expands to nothing: classify takes it out of the text
    if (ps2 && (lo === 'true' || lo === 'false')) return;
    const bare = lo.startsWith('env:') ? lo.slice(4) : lo;
    if (HOME_VARS.has(bare)) x.home = true; else x.dyn = true;
  };
  // bash: $name, ${...}, $(...), $'...'; returns the index of the expansion's last char
  const dollar = (i, x, inDq) => {
    const c = src[i + 1];
    if (c === '(') {
      // $(( ... )) is arithmetic only when )) closes it (its value is unknown, and a $( ) or backtick inside it still
      // runs); $((x) ) is a command substitution holding a subshell, as bash reads it
      if (src[i + 2] === '(') {
        const k = close(i + 2, '(', ')');
        if (k < n && src[k + 1] === ')') {
          const body = src.slice(i + 3, k);
          if (/\$\(|`|[<>]\(/.test(body)) sub(x, { arith: body }); else x.dyn = true;
          x.text += src.slice(i, k + 2);
          return k + 1;
        }
      }
      const j = close(i + 1, '(', ')');
      sub(x, src.slice(i + 2, j));
      x.text += src.slice(i, j + 1);
      return j;
    }
    if (c === '{') {
      const j = close(i + 1, '{', '}');
      const inner = src.slice(i + 2, j);
      const m = NAME_RE.exec(inner);
      if (m && m[0] === inner) varFlag(x, inner, false); else x.dyn = true;
      if (/\$\(|`/.test(inner)) sub(x, inner);
      x.text += src.slice(i, j + 1);
      return j;
    }
    if (!inDq && c === "'") {   // $'...': escapes can spell anything, so it stays unresolved
      let j = i + 2;
      for (; j < n && src[j] !== "'"; j++) if (src[j] === '\\') j++;
      x.text += src.slice(i + 2, Math.min(j, n)); x.dyn = true;
      return Math.min(j, n);
    }
    const m = NAME_RE.exec(src.slice(i + 1, i + 130));
    if (m) { varFlag(x, m[0], false); x.text += '$' + m[0]; return i + m[0].length; }
    if (c !== undefined && /[0-9?$!#@*-]/.test(c)) { x.dyn = true; x.text += '$' + c; return i + 1; }
    x.text += '$';
    return i;
  };
  // PowerShell: $name, $env:NAME, ${...}, $(...)
  const dollarPs = (i, x) => {
    const c = src[i + 1];
    if (c === '(') { const j = close(i + 1, '(', ')'); sub(x, src.slice(i + 2, j)); x.text += src.slice(i, j + 1); return j; }
    if (c === '{') {
      const j = src.indexOf('}', i + 2) < 0 ? n - 1 : src.indexOf('}', i + 2);
      varFlag(x, src.slice(i + 2, j), true); x.text += src.slice(i, j + 1);
      return j;
    }
    const m = PS_NAME_RE.exec(src.slice(i + 1, i + 130));
    if (m) { varFlag(x, m[0], true); x.text += '$' + m[0]; return i + m[0].length; }
    x.text += '$';
    return i;
  };
  // PowerShell: a token that starts with a quote (or a here-string) ends at the closing quote ("x"-Force is two)
  const quoteEnd = (fresh) => { if (fresh) end(); };
  // cmd: %NAME%, %~dp0, %1, %%
  const percent = (i, x) => {
    if (src[i + 1] === '%') { x.text += '%'; return i + 1; }
    const arg = /^%~?[a-zA-Z$:]*[0-9*]/.exec(src.slice(i, i + 40));
    if (arg) { x.dyn = true; x.text += arg[0]; return i + arg[0].length - 1; }
    const j = src.indexOf('%', i + 1);
    if (j > i + 1 && j - i < 300 && !/[\s"]/.test(src.slice(i + 1, j))) {
      varFlag(x, src.slice(i + 1, j).split(':')[0], false); x.text += src.slice(i, j + 1);
      return j;
    }
    x.text += '%';
    return i;
  };
  // the bodies of the heredocs started on the line that ends at i; returns the index of the last body line's end
  const readDocs = (i) => {
    let at = i;
    for (const d of pending) {
      const start = at + 1;
      let s = start, found = false;
      while (s < n) {
        const e = src.indexOf('\n', s) < 0 ? n : src.indexOf('\n', s);
        let line = src.slice(s, e).replace(/\r$/, '');
        if (d.strip) line = line.replace(/^\t+/, '');
        if (line === d.delim) { docs[d.idx] = src.slice(start, s); at = e; found = true; break; }
        s = e + 1;
      }
      if (!found) { docs[d.idx] = src.slice(start); at = n; }
    }
    pending = [];
    return at;
  };

  for (let i = 0; i < n; i++) {
    const c = src[i];
    at = i;
    if (c === ' ' || c === '\t' || c === '\r') { end(); continue; }
    if (c === '\n') { op('\n'); test = false; if (pending.length) i = readDocs(i); continue; }
    if (c === '#' && !w && !cm) { while (i + 1 < n && src[i + 1] !== '\n') i++; continue; }
    if (sh) {
      // an escaped char is quoted: \[[ is no test keyword, \2> is no fd, \{ is no group
      if (c === '\\') { if (src[i + 1] === '\n') i++; else if (i + 1 < n) { const x = cur(); x.text += src[i + 1]; x.quoted = true; i++; } continue; }
      if (c === "'") { const j = src.indexOf("'", i + 1) < 0 ? n : src.indexOf("'", i + 1); const x = quote(); x.text += src.slice(i + 1, j); i = j; continue; }
      if (c === '"') {
        const x = quote();
        let j = i + 1;
        for (; j < n && src[j] !== '"'; j++) {
          const d = src[j];
          if (d === '\\' && j + 1 < n && '"\\$`\n'.includes(src[j + 1])) { if (src[j + 1] !== '\n') x.text += src[j + 1]; j++; }
          else if (d === '$') j = dollar(j, x, true);
          else if (d === '`') { let k = j + 1; for (; k < n && src[k] !== '`'; k++) if (src[k] === '\\') k++; sub(x, src.slice(j + 1, Math.min(k, n))); x.text += src.slice(j, Math.min(k + 1, n)); j = Math.min(k, n); }
          else x.text += d;
        }
        i = j;
        continue;
      }
      if (c === '`') { let k = i + 1; for (; k < n && src[k] !== '`'; k++) if (src[k] === '\\') k++; const x = cur(); sub(x, src.slice(i + 1, Math.min(k, n))); x.text += src.slice(i, Math.min(k + 1, n)); i = Math.min(k, n); continue; }
      if (c === '$') { i = dollar(i, cur(), false); continue; }
      if (c === '{') { const x = cur(); x.text += c; x.brace = true; continue; }
    } else if (ps) {
      if (c === '`') { if (src[i + 1] === '\n') i++; else if (src[i + 1] === '\r' && src[i + 2] === '\n') i += 2; else if (i + 1 < n) { cur().text += src[i + 1]; i++; } continue; }
      if (c === '<' && src[i + 1] === '#' && !w) { const j = src.indexOf('#>', i + 2); i = j < 0 ? n : j + 1; continue; }
      if (c === '<' && w) { w.text += c; continue; }   // inside a word < is a plain char: x<#y#> is one word
      if (!w && PS_DASHES.includes(c)) { cur().text += '-'; continue; }   // -Recurse with an en dash binds as -Recurse
      if (c === '@' && (src[i + 1] === "'" || src[i + 1] === '"') && !w && /^[ \t]*\r?\n/.test(src.slice(i + 2, i + 40))) {
        const qc = src[i + 1];
        const j = src.indexOf(`\n${qc}@`, i + 2);
        const body = src.slice(i + 2, j < 0 ? n : j);
        const x = quote(); x.text += body;
        if (qc === '"' && /\$[A-Za-z_({]/.test(body)) x.dyn = true;
        i = j < 0 ? n : j + 2;
        quoteEnd(true);
        continue;
      }
      if (c === '@' && (src[i + 1] === '(' || src[i + 1] === '{')) { const j = close(i + 1, src[i + 1], src[i + 1] === '(' ? ')' : '}'); const x = cur(); sub(x, src.slice(i + 2, j)); x.text += src.slice(i, j + 1); i = j; continue; }
      if (c === '@' && !w && /[A-Za-z0-9_?]/.test(src[i + 1] || '')) {   // @name: splatted parameters the fence cannot see
        const m = PS_NAME_RE.exec(src.slice(i + 1, i + 130));
        if (m) { const x = cur(); x.text += '@' + m[0]; x.dyn = true; x.splat = true; i += m[0].length; continue; }
      }
      if (c === "'") {
        const fresh = !w;
        const x = quote();
        let j = i + 1;
        for (;;) {
          const k = src.indexOf("'", j);
          if (k < 0) { x.text += src.slice(j); j = n; break; }
          x.text += src.slice(j, k);
          if (src[k + 1] === "'") { x.text += "'"; j = k + 2; continue; }
          j = k;
          break;
        }
        i = j;
        quoteEnd(fresh);
        continue;
      }
      if (c === '"') {
        const fresh = !w;
        const x = quote();
        let j = i + 1;
        for (; j < n; j++) {
          const d = src[j];
          if (d === '`') { if (j + 1 < n) { x.text += src[j + 1]; j++; } continue; }
          if (d === '"') { if (src[j + 1] === '"') { x.text += '"'; j++; continue; } break; }
          if (d === '$') { j = dollarPs(j, x); continue; }
          x.text += d;
        }
        i = j;
        quoteEnd(fresh);
        continue;
      }
      if (c === '$') { i = dollarPs(i, cur()); continue; }
      if (c === ',') { end(); cont = true; continue; }
      if (c === '{' || c === '}') { op(c); continue; }
      // $x=<pipeline> (no spaces): the pipeline after = runs as its own command
      if (c === '=' && w && !w.quoted && src[i + 1] !== '=' && VAR_WORD.test(w.text) && varsBefore(0)) { end(); toks.push({ op: ';', assign: true }); continue; }
      if (c === '(') {   // a ( ) group is one argument; right after a variable, a type or another group it is a method call
        if (w && !/^[$[(@]/.test(w.text)) end();
        const j = close(i, '(', ')');
        const x = cur(); sub(x, src.slice(i + 1, j)); x.text += src.slice(i, j + 1);
        i = j;
        continue;
      }
    } else {
      // cmd separates words at , ; and a lone = as at a space (del,a;b is del a b; if a==b keeps its ==)
      if (c === ',' || c === ';' || (c === '=' && src[i + 1] !== '=' && src[i - 1] !== '=')) { end(); continue; }
      // slash: where the first / outside quotes is (an escaped ^/ counts), as cmd splits a program word there
      if (c === '^') { if (src[i + 1] === '\n') i++; else if (src[i + 1] === '\r' && src[i + 2] === '\n') i += 2; else if (i + 1 < n) { const x = cur(); if (src[i + 1] === '/' && x.slash < 0) x.slash = x.text.length; x.text += src[i + 1]; i++; } continue; }
      if (c === '/') { const x = cur(); if (x.slash < 0) x.slash = x.text.length; x.text += c; continue; }
      if (c === '"') {
        const j = src.indexOf('"', i + 1) < 0 ? n : src.indexOf('"', i + 1);
        const x = quote();
        for (let k = i + 1; k < j; k++) { if (src[k] === '%') k = percent(k, x); else x.text += src[k]; }
        i = j;
        continue;
      }
      if (c === '%') { i = percent(i, cur()); continue; }
      if (c === '!') { const j = src.indexOf('!', i + 1); if (j > i + 1 && NAME_RE.test(src.slice(i + 1, j)) && j - i < 200) { const x = cur(); x.dyn = true; x.text += src.slice(i, j + 1); i = j; continue; } }
    }
    if (c === ';') { op(';'); if (sh && (src[i + 1] === ';' || src[i + 1] === '&')) i++; continue; }
    if (c === '|') { if (src[i + 1] === '|') { op('||'); i++; } else { op('|'); if (src[i + 1] === '&') i++; } continue; }
    if (c === '&') {
      if (sh && src[i + 1] === '>') { end(); cont = false; i++; let v = '>'; if (src[i + 1] === '>') { v = '>>'; i++; } toks.push({ redir: v, fd: '&' }); continue; }
      if (src[i + 1] === '&') { op('&&'); i++; } else op('&');
      continue;
    }
    if (sh && c === '(' && src[i + 1] === '(' && !w) {
      // (( ... )) is arithmetic only when )) closes it; ((x) ) is two subshells, read as ( and ( below
      const k = close(i + 1, '(', ')');
      if (k < n && src[k + 1] === ')') {
        const body = src.slice(i + 2, k);
        if (/\$\(|`|[<>]\(/.test(body)) { const x = cur(); sub(x, { arith: body }); x.dyn = false; x.quoted = true; x.text = '(( ))'; end(); }
        i = k + 1;
        op(';');
        continue;
      }
    }
    if (c === '(' || c === ')') { op(c); continue; }
    if (c === '>' || c === '<') {
      if (sh && src[i + 1] === '(') { const j = close(i + 1, '(', ')'); const x = cur(); sub(x, src.slice(i + 2, j)); x.psub = true; x.text += src.slice(i, j + 1); i = j; continue; }
      if (sh && test) { cur().text += c; continue; }
      let fd = '';
      if (w && !w.quoted && !w.dyn && (/^\d+$/.test(w.text) || (ps && w.text === '*'))) { fd = w.text; w = null; }
      end(); cont = false;
      if (c === '<') {
        if (sh && src[i + 1] === '<' && src[i + 2] === '<') { i += 2; toks.push({ redir: '<<<', fd }); continue; }
        if (sh && src[i + 1] === '<') {
          const m = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|<>()]+))/.exec(src.slice(i, i + 300));
          if (m) { const idx = docs.length; docs.push(''); pending.push({ delim: m[2] ?? m[3] ?? m[4], strip: m[1] === '-', idx }); toks.push({ redir: '<<', fd, hd: idx }); i += m[0].length - 1; }
          else i++;
          continue;
        }
        if (src[i + 1] === '>') { i++; toks.push({ redir: '<>', fd }); continue; }
        if (src[i + 1] === '&') { i++; while (i + 1 < n && /[\d-]/.test(src[i + 1])) i++; continue; }
        toks.push({ redir: '<', fd });
        continue;
      }
      let v = '>';
      if (src[i + 1] === '>') { v = '>>'; i++; }
      if (sh && src[i + 1] === '|') i++;   // bash's >| overrides noclobber; in PowerShell and cmd the | is a pipe
      if (src[i + 1] === '&') {
        if (/[\d-]/.test(src[i + 2] || '')) {   // 2>&1, >&2, >&-: no file
          const from = i + 2;
          i += 2; while (i + 1 < n && /\d/.test(src[i + 1])) i++;
          if (sh && /^\d+$/.test(src.slice(from, i + 1)) && Number(src.slice(from, i + 1)) > 2) toks.push({ redir: '>&', fd });   // >&3: a descriptor the call opened, so a file (the target fence)
          continue;
        }
        if (sh) { i++; toks.push({ redir: v, fd: '&' }); continue; }   // >&file writes both streams to file
      }
      toks.push({ redir: v, fd });
      continue;
    }
    if (c === '*' || c === '?' || (c === '[' && !cm)) { const x = cur(); x.text += c; x.glob = true; continue; }
    if (c === '~' && !w && !cm && (i + 1 >= n || /[\/\\\s;|&)]/.test(src[i + 1]) || (sh && /[A-Za-z]/.test(src[i + 1])))) { const x = cur(); x.text += c; x.home = true; continue; }
    cur().text += c;
  }
  end();
  if (pending.length) readDocs(n - 1);
  return { toks, docs };
}
// ---------- commands ----------
// units: the simple commands in order, { words, redirs, pipeIn, pipeUnknown, pipeOut }; a redirect's target is the
// word after it. pipeUnknown: what the pipe feeds the unit cannot be read, because it is the output of a ( ) or { }
// group, or the unit is a later command inside a group a pipe feeds (the first command there reads the pipe).
// loop: the unit runs inside a loop: in bash from a for, while, until or select keyword to its done, in cmd from a for's
// do to the end of the line, in PowerShell inside the { } block of foreach, for, while, do, ForEach-Object (%) or
// Where-Object (?), whose header unit counts too, as do the words that go on after such a block's } in the same
// command (ForEach-Object -Begin { } -Process { }, do { } while (...)).
// For the target fence each unit also keeps where its output goes: outTo, the index of the unit a pipe hands it to
// (from a ( ) or { } group or a bash if, case, for, while, until or select too: a pipe right after the group's ) or }
// or after the fi, esac or done feeds every unit in it), from (a unit that closes a group or compound command and
// carries its redirects: the first unit inside it), assigned (PowerShell: the unit makes the value of an assignment,
// $x = <pipeline>, up to the end of that statement) and body (the unit is inside a block whose output goes elsewhere: a
// function body, bash name() { } or ( ) and function name { }, PowerShell function, filter or workflow name { }, goes to
// the function's callers; a bash coproc's to the coprocess's reader; a PowerShell { } block handed to a command, as
// Start-Job, Invoke-Command, ForEach-Object or Where-Object, to that command; see bodyOf). A ) that ends a case
// pattern (a) cmd;;) closes no group.
const SH_LOOPS = new Set(['for', 'while', 'until', 'select']);
const SH_OPENERS = new Set(['if', 'case', 'for', 'while', 'until', 'select']);
const SH_CLOSERS = new Set(['fi', 'esac', 'done']);
const PS_LOOPS = new Set(['foreach', 'for', 'while', 'do', 'foreach-object', '%', 'where-object', 'where', '?']);
// paints each index of [from, to) at most once over many calls (ranges that nest or repeat, as groups in groups do), so
// the work grows with the number of units: next[m] leads past indexes already painted
function painter() {
  const next = [];
  const find = (m) => {
    let r = m;
    while (next[r] !== undefined) r = next[r];
    while (m !== r) { const n = next[m]; next[m] = r; m = n; }
    return r;
  };
  return (from, to, paint) => { for (let m = find(Math.max(0, from)); m < to; m = find(m + 1)) { paint(m); next[m] = m + 1; } };
}
function unitsOf(toks, mode) {
  const units = [];
  let u = null, pipeNext = false, lost = false, target = null, depth = 0, group = -1;
  let shLoops = 0, cmdLine = false, psLoops = 0, psCont = false;
  const blocks = [];   // PowerShell: for each open {, whether it is a loop body
  const heads = [];    // PowerShell: for each open {, the command word before it (a switch's { } holds clauses)
  const opened = [];   // the first unit of each open ( ) or { } group
  const compound = []; // bash: each open if, case, for, while, until or select: { at: its first unit, open: groups open then, kind }
  let closedAt = -1, assignDepth = -1, bodyDepth = -1, bodyLabel = '', parens = -1, emptyParens = false;
  const start = () => {
    if (!u) {
      const inGroup = group >= 0 && depth >= group;
      u = { words: [], redirs: [], pipeIn: pipeNext || inGroup, pipeUnknown: (pipeNext && lost) || (inGroup && !pipeNext), pipeOut: false, loop: shLoops > 0 || cmdLine || psLoops > 0 || psCont, psCont, lead: true, outTo: -1, assigned: assignDepth >= 0, body: bodyDepth >= 0 ? bodyLabel : '', from: -1 };
      pipeNext = false; lost = false; psCont = false;
      units.push(u);
    }
    return u;
  };
  const paint = painter();
  const pipeAll = (from, to) => { const into = units.length; paint(from, to, (m) => { if (units[m].outTo < 0) units[m].outTo = into; }); };
  for (const t of toks) {
    if (t.op !== undefined) {
      target = null;
      const inCase = mode === 'bash' && compound.length ? compound[compound.length - 1] : null;
      if (t.op === ')' && inCase && inCase.kind === 'case' && opened.length <= inCase.open) { u = null; pipeNext = false; lost = false; closedAt = -1; continue; }   // a case pattern's )
      const opens = t.op === '(' || t.op === '{';
      const closes = t.op === ')' || t.op === '}';
      const head = u && u.words.length && !u.words[0].quoted ? u.words[0].text.toLowerCase() : '';
      const body = opens && bodyDepth < 0 ? bodyOf(t.op, head, u, mode, emptyParens, heads.length ? heads[heads.length - 1] : '') : '';
      if (t.op === '(') parens = units.length;
      emptyParens = t.op === ')' && parens === units.length;   // name() with nothing between the ( and the )
      if (mode === 'ps' && t.op === '{') {
        const head = !!u && (u.psCont || (u.words.length > 0 && !u.words[0].quoted && PS_LOOPS.has(u.words[0].text.toLowerCase())));
        if (head) { u.loop = true; psLoops++; }
        blocks.push(head);
        heads.push(u && u.words.length && !u.words[0].quoted ? u.words[0].text.toLowerCase() : '');
        psCont = false;
      } else if (mode === 'ps' && t.op === '}') {
        const was = blocks.length ? blocks.pop() : false;
        heads.pop();
        if (was) psLoops--;
        psCont = was;   // the command may go on after a loop block: its next words belong to it
      } else psCont = false;
      if (t.op === '\n') cmdLine = false;
      if (opens) { depth++; if (pipeNext && group < 0) group = depth; }
      else if (t.op === ')' || t.op === '}') { if (group >= 0 && depth <= group) group = -1; depth = Math.max(0, depth - 1); }
      if (opens) { opened.push(units.length); if (body) { bodyDepth = depth; bodyLabel = body; } }
      if (closes) {
        const at = opened.length ? opened.pop() : -1;
        if (bodyDepth >= 0 && depth < bodyDepth) bodyDepth = -1;
        if (assignDepth >= 0 && depth < assignDepth) assignDepth = -1;
        closedAt = at;
      }
      if (t.op === '|') {
        if (u) { u.pipeOut = true; u.outTo = units.length; if (u.from >= 0) pipeAll(u.from, units.length - 1); }
        else { lost = true; if (closedAt >= 0) pipeAll(closedAt, units.length); }
        pipeNext = true;
      }
      else if (mode === 'ps' && t.op === '&' && pipeNext && !u) { /* PowerShell's & call operator right after a pipe: the command it calls reads the pipe */ }
      else if (t.op !== '\n' && !(opens && pipeNext)) { pipeNext = false; lost = false; }
      if (!closes) closedAt = -1;
      if (t.assign) assignDepth = depth;
      else if ((t.op === ';' || t.op === '\n') && assignDepth >= 0 && depth <= assignDepth) assignDepth = -1;
      u = null;
      continue;
    }
    if (t.redir) {
      const fresh = !u, r = { redir: t.redir, fd: t.fd, hd: t.hd, target: null }, w = start();
      if (fresh && closedAt >= 0) w.from = closedAt;   // { ...; } > file, ( ... ) | cmd: the redirect is the group's
      w.redirs.push(r);
      target = t.redir === '<<' || t.redir === '>&' ? null : r;
      continue;
    }
    if (target) { target.target = t; target = null; continue; }
    let closer = -1;
    if (mode !== 'ps' && !t.quoted && !t.dyn && (!u || u.lead)) {   // a word where a command starts (only keywords before it)
      if (mode === 'bash' && SH_LOOPS.has(t.text)) shLoops++;
      else if (mode === 'bash' && t.text === 'done') shLoops = Math.max(0, shLoops - 1);
      else if (mode === 'cmd' && t.text.toLowerCase() === 'do') cmdLine = true;
      if (mode === 'bash' && SH_OPENERS.has(t.text)) compound.push({ at: u ? units.length - 1 : units.length, open: opened.length, kind: t.text });
      else if (mode === 'bash' && SH_CLOSERS.has(t.text) && compound.length) closer = compound.pop().at;
      if (shLoops > 0 || cmdLine) start().loop = true;
    }
    const w = start();
    if (closer >= 0) w.from = closer;   // fi, esac or done: its redirects and pipe are the compound command's
    w.words.push(t);
    w.lead = w.lead && !t.quoted && KEYWORDS.has(t.text);
  }
  return units;
}
// where the output of the commands in a ( ) or { } block goes when the block is no plain statement body (the target
// fence): a function's callers (bash name() { } or ( ), function name { }; PowerShell function, filter or workflow), a
// coprocess (bash coproc), or, in PowerShell, the command a { } block is handed to (Start-Job, Invoke-Command,
// ForEach-Object, Where-Object, any command but the statements below, which run their body in place; a switch's
// clauses and . { } run in place too)
const PS_BODIES = new Set(['if', 'elseif', 'else', 'switch', 'foreach', 'for', 'while', 'do', 'until', 'try', 'catch', 'finally', 'trap', 'data', 'begin', 'process', 'end', 'dynamicparam', 'clean', 'parallel', 'sequence', 'inlinescript', '.']);
function bodyOf(op, head, u, mode, emptyParens, outer) {
  if (mode === 'bash') return (op === '{' && head === 'function') || emptyParens ? "a function's callers" : head === 'coproc' ? 'a coprocess' : '';
  if (mode !== 'ps' || op !== '{') return '';
  if (head === 'function' || head === 'filter' || head === 'workflow') return "a function's callers";
  if (!u || outer === 'switch' || (PS_BODIES.has(head) && !(head === 'foreach' && u.pipeIn))) return '';
  return 'a script block another command runs';
}

// bash's assignment word: NAME=, NAME+= and, with a subscript, NAME[...]= and NAME[...]+= (bash warns that an array
// prefix is no valid name, yet runs the command after it). Any ] followed by = or += after the [ counts, so a
// subscript with brackets, quotes or a variable in it is one too; reading such a word as a prefix reads on to the
// command, which errs safe.
const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[\s\S]*\])?\+?=/;
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'time', 'fi', 'done', 'esac', 'coproc']);
const DELETE_NAMES = new Set(['rm', 'unlink', 'rmdir', 'rd', 'del', 'erase', 'remove-item', 'ri', 'shred']);
const SWITCH_RE = /^\/-?[A-Za-z?]+[+-]?(?::[\s\S]*)?$/;   // a cmd switch: /s, /Q, /MIR, /LOG+:file

function cmdName(t) {
  let s = String(t).replace(/^@+/, '');
  s = s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1).toLowerCase();
  return s.replace(/\.(?:exe|cmd|bat|com|ps1)$/, '').replace(/^(python|pythonw)\d+(?:\.\d+)*$/, '$1');
}
const PS_ALIAS = { rm: 'remove-item', ri: 'remove-item', del: 'remove-item', erase: 'remove-item', rd: 'remove-item', rmdir: 'remove-item', cp: 'copy-item', copy: 'copy-item', cpi: 'copy-item', mv: 'move-item', move: 'move-item', mi: 'move-item', ni: 'new-item', mkdir: 'ps-mkdir', md: 'ps-mkdir', tee: 'tee-object', sc: 'set-content', clc: 'clear-content', ac: 'add-content', ren: 'rename-item', rni: 'rename-item', cd: 'set-location', chdir: 'set-location', sl: 'set-location', pushd: 'push-location', popd: 'pop-location', iex: 'invoke-expression', saps: 'start-process', start: 'start-process', ndr: 'new-psdrive', mount: 'new-psdrive', kill: 'stop-process', spps: 'stop-process', spsv: 'stop-service', icim: 'invoke-cimmethod', iwmi: 'invoke-wmimethod', rcim: 'remove-ciminstance', rwmi: 'remove-wmiobject', sp: 'set-itemproperty', rp: 'remove-itemproperty', clp: 'clear-itemproperty', rnp: 'rename-itemproperty', cpp: 'copy-itemproperty', mp: 'move-itemproperty', si: 'set-item', cli: 'clear-item', epcsv: 'export-csv', sort: 'sort-object' };
const CMD_ALIAS = { sc: 'sc-exe', rd: 'cmd-rd', rmdir: 'cmd-rd', del: 'cmd-del', erase: 'cmd-del', copy: 'cmd-copy', move: 'cmd-move', md: 'cmd-md', mkdir: 'cmd-md', ren: 'cmd-ren', rename: 'cmd-ren', cd: 'cmd-cd', chdir: 'cmd-cd', pushd: 'cmd-pushd', start: 'cmd-start' };
const BASH_ALIAS = { sc: 'sc-exe', rd: 'cmd-rd', del: 'cmd-del', erase: 'cmd-del', copy: 'cmd-copy', move: 'cmd-move', md: 'cmd-md', ren: 'cmd-ren' };
function canonical(name, mode) {
  const map = mode === 'ps' ? PS_ALIAS : mode === 'cmd' ? CMD_ALIAS : BASH_ALIAS;
  return Object.prototype.hasOwnProperty.call(map, name) ? map[name] : name;
}

// the effects of one call: { kind: 'write'|'delete'|'move-src'|'rdelete'|'unres'|'stop', form, word, base, mode }; a
// stop's form is its kill-not-own detail, or 'lease' with the ports a kill-port names (null for one it cannot read)
function add(env, e) {
  const st = env.st;
  if (st.effects.length >= MAX_TARGETS) {
    if (!st.full) { st.full = true; st.effects.push({ kind: 'unres', form: 'too-many', word: null, base: st.base, mode: env.mode }); }
    return;
  }
  st.effects.push({ kind: e.kind, form: e.form, word: e.word || null, base: st.base, mode: env.mode, why: e.why || null, label: e.label || null, ports: e.ports || null, reason: e.reason || null, alt: e.alt || null, found: !!e.found, late: !!e.late, refs: e.refs || null, what: e.what || null, onto: !!e.onto });
}
// a command denied outright as write-outside:<form> whatever it names (opaque code, a control verb, a registry or
// environment write): reason and alternative given here
const refuse = (env, form, reason, alt) => add(env, { kind: 'unres', form, reason, alt });
const literal = (text) => ({ ...newWord(false), text });
const fromPipe = () => ({ ...newWord(false), text: '(piped input)', dyn: true });
const part = (from, text) => ({ ...from, text, subs: null, cont: false, slash: -1 });
const isAbsText = (t) => /^(?:[A-Za-z]:[\\/]|[\\/])/.test(t);
const joinWords = (a, b) => (isAbsText(b.text) ? b : { ...newWord(false), text: `${a.text}/${b.text}`, dyn: a.dyn || b.dyn, home: a.home, glob: a.glob || b.glob });
const dirWord = (x) => { const k = Math.max(x.text.lastIndexOf('/'), x.text.lastIndexOf('\\')); return k < 0 ? literal('.') : part(x, x.text.slice(0, k) || x.text.slice(0, 1)); };
const write = (env, form, word) => add(env, { kind: 'write', form, word });
const del = (env, form, word) => add(env, { kind: 'delete', form, word });
const moveSrc = (env, form, word) => add(env, { kind: 'move-src', form, word });
const rdel = (env, form) => add(env, { kind: 'rdelete', form });
// a pure write target (tee, Tee-Object, Out-File, Set-Content, Add-Content, New-Item): written, never read
const pure = (x) => { if (x) { x.pure = true; if (x.src) x.src.pure = true; } };
// a plain copy's source (cp without a link option, Copy-Item, cmd copy, xcopy, robocopy without /MOV): only read, so the
// target fence lets it name a protected target when the unit's own command is that copy (COPY_VERBS)
const copySrc = (x) => { if (x) { x.copySrc = true; if (x.src) x.src.copySrc = true; } };
// secret-read: a word the call names, kept once per text, folder and shell with the folder it was named from; code
// marks a string inside node or python code, whose front the code may build at run time
function readOf(env, word, base, code, folder) {
  if (!word || typeof word.text !== 'string' || word.text === '') return;
  const st = env.st;
  const b = base || st.base;
  const key = `${folder === 'state' ? 's' : folder ? 'f' : ''}${code ? 'c' : ''}${word.dyn ? 'd' : ''}${word.home ? 'h' : ''}${word.glob ? 'g' : ''}${word.nul || ''}|${env.mode}|${b && b.path ? keyOf(b.path) : b && b.home ? '~' : '?'}|${b && b.cred ? b.cred : ''}|${word.text}`;
  if (st.readKeys.has(key)) return;
  st.readKeys.add(key);
  st.reads.push({ word, base: b, mode: env.mode, code: !!code, folder: folder === 'state' ? 'state' : !!folder });
}
// the quoted strings in node or python code that look like a path (a slash, dot, ~ or _ in them): reads, and names for
// the target fence (judged also by their end, as the code may build their front at run time)
function codeReads(env, text, form) {
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '"' && c !== "'" && c !== '`') continue;
    let j = i + 1, lit = '';
    for (; j < s.length && s[j] !== c && s[j] !== '\n'; j++) { if (s[j] === '\\' && j + 1 < s.length) j++; lit += s[j]; }
    if (j < s.length && s[j] === c && /[\\/.~_]/.test(lit)) { const w = literal(lit); readOf(env, w, null, true); nameOf(env, w, null, label(form), true); }
    i = j;
  }
}
// Inline code as a writer: node, deno and python code (-e, -p, -c, eval, code on stdin), perl -e and -E code, awk
// programs, vim -c commands and PowerShell's [IO.File] and StreamWriter calls can write any file a quoted path in them
// names, and no write form of the fence reads that. So every absolute path literal in such code counts as a late write
// target (write-outside:<form>, judged as the late writers are, after the secret reads and the target fence, so a
// secret or a protected target keeps its own answer): inside the worktree or the outputs folder it passes, anywhere
// else (the clone's own config/ and tools/ included) it is denied. An absolute path literal is a drive path (C:\x,
// C:/x), a UNC or device path (\\host\share), a home path (~/x), or a POSIX path of two parts or more (/x/y) or of one
// part with an extension (/x.txt); a lone root ('/', 'C:\') and a one-part name ('/x', mostly a route or a separator)
// are not. Each literal is read as written and with its escapes read (C:\\x in node code is C:\x), with a perl open
// mode in front of it (>, >>, +<, |) taken off. A literal with a .. segment (../x, a/../../x, ..\x, a lone ..) climbs
// from the folder the code runs in, so it counts too (CODE_CLIMB): it is resolved against the folder the shell is in
// (the call's cwd, moved by any cd before the code) and fenced like an absolute one, so
// '../../<clone>/config/partwise.local.json' is judged where it lands. .NET resolves it against the process's own
// folder, which Set-Location does not move, so an [IO.File] or StreamWriter literal that climbs is judged from the
// folder the call started in as well.
const CODE_PATH = /^(?:[A-Za-z]:[\\/][^\\/\s]|[\\/]{2}[^\\/\s]|~[\\/][^\\/\s]|\/[^\\/\s]+\/[^\\/\s]|\/[^\\/\s.]+\.[A-Za-z0-9]{1,8}$)/;
const CODE_CLIMB = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
const codePath = (t) => CODE_PATH.test(t) || CODE_CLIMB.test(t);
const OPEN_MODE = /^\s*(?:\+?[<>]{1,2}&?|\|)\s*/;
function codeLiterals(text) {
  const s = String(text || ''), out = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '"' && c !== "'" && c !== '`') continue;
    let j = i + 1, lit = '';
    for (; j < s.length && s[j] !== c && s[j] !== '\n'; j++) { if (s[j] === '\\' && j + 1 < s.length) j++; lit += s[j]; }
    if (j < s.length && s[j] === c) {
      const raw = s.slice(i + 1, j);
      for (const v of new Set([raw, lit])) out.push(v.replace(OPEN_MODE, ''));
      i = j;
    }
  }
  return out;
}
function codeWrites(env, text, form, lbl) {
  const st = env.st;
  for (const t of codeLiterals(text)) {
    if (!codePath(t)) continue;
    late(env, form, literal(t.trim()), lbl);
    // the folder the call started in is the first one a cd left (st.visited[0]); with no cd it is st.base itself
    if (form === 'dotnet-file' && !CODE_PATH.test(t) && st.visited.length) {
      const here = st.base;
      st.base = st.visited[0];
      try { late(env, form, literal(t.trim()), lbl); } finally { st.base = here; }
    }
  }
}
// the target fence's readers, by canonical name per shell: commands that only read, list or print what they name (cd,
// pushd, popd and Set-Location only move the folder later words are named from). PowerShell's ls, dir, gci, gi,
// Get-ChildItem and Get-Item are no readers there: they hand on item objects whose properties a script sets
// ((Get-Item x).IsReadOnly = $true). git is one only as gitReader allows; rg only without --pre or --pre-glob, which
// run a program on each file.
const READERS = {
  bash: new Set(['cat', 'head', 'tail', 'wc', 'ls', 'stat', 'du', 'grep', 'egrep', 'fgrep', 'rg', 'echo', 'printf', 'cd', 'pushd', 'popd', 'type', 'test', '[', 'realpath', 'dirname', 'basename', 'readlink', 'diff', 'cmp']),
  ps: new Set(['cat', 'type', 'gc', 'get-content', 'select-string', 'sls', 'test-path', 'get-filehash', 'resolve-path', 'rvpa', 'split-path', 'join-path', 'write-output', 'write', 'echo', 'write-host', 'set-location', 'push-location', 'pop-location']),
  cmd: new Set(['type', 'dir', 'cmd-cd', 'cmd-pushd', 'popd', 'echo', 'findstr', 'more']),
};
// git as a reader: global options -C, --git-dir, --work-tree, --namespace and a few that only shape a read, then one of
// these subcommands, with no word after it that starts with --ou (--output writes a file) and none the fence cannot
// read. -c, --config-env, -p (a pager), --exec-path and any other global option make it no reader.
const GIT_READERS = new Set(['show', 'log', 'diff', 'status', 'blame', 'ls-files', 'ls-tree', 'cat-file', 'rev-parse', 'shortlog', 'describe', 'whatchanged']);
const GIT_READ_GLOBALS = /^(?:--no-pager|-P|--no-optional-locks|--literal-pathspecs|--glob-pathspecs|--noglob-pathspecs|--icase-pathspecs|--bare|--no-replace-objects)$/;
function gitReader(args) {
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i], t = a.text;
    if (a.dyn) return false;
    if (t === '-C' || t === '--git-dir' || t === '--work-tree' || t === '--namespace') { i++; continue; }
    if (/^--(?:git-dir|work-tree|namespace)=/.test(t) || GIT_READ_GLOBALS.test(t)) continue;
    if (t.startsWith('-')) return false;
    break;
  }
  if (!args[i] || !GIT_READERS.has(args[i].text.toLowerCase())) return false;
  return !args.slice(i + 1).some((x) => x.dyn || /^--ou/i.test(x.text));
}
// the canonical name of the command at words[i] as run() reads it ('' for one the fence cannot read, or a cmd internal
// command glued to its argument, which is judged whole)
function unitVerb(words, i, mode) {
  const w = words[i];
  if (!w || w.dyn || (mode === 'cmd' && cmdVerb(w))) return '';
  const name = cmdName(w.text);
  const exe = mode === 'ps' && /\.exe$/i.test(w.text);
  return exe && name === 'sc' ? 'sc-exe' : exe && (name === 'cp' || name === 'sort') ? name : canonical(name, mode);
}
function isReader(words, i, mode) {
  const cn = unitVerb(words, i, mode);
  if (cn === 'git') return gitReader(words.slice(i + 1));
  if (cn === 'rg' && words.slice(i + 1).some((x) => x.dyn || /^--pre/i.test(x.text))) return false;
  return !!cn && (READERS[mode] || READERS.bash).has(cn);
}
// The fence trusts a reader by its name, so a reader is one only when the call cannot have changed what that name runs
// or recorded what it is given (shadowOf reads the call's whole text, nested code included, once): no program given by
// its path (/usr/bin/cat, a module-qualified cmdlet), no function, filter or workflow of that name defined in the call
// (bash name() or function name, PowerShell function, filter or workflow, a scope prefix such as global: too, which
// also redefines the reader aliases of a cmdlet: Get-Content for cat, type and gc), and, for every reader, none of:
// an alias command (bash alias, Set-Alias, New-Alias, sal, nal, Import-Alias, ipal), the function: or alias:
// drive, a PATH change (PATH=, PATH+=, $env:PATH, set PATH=, SetEnvironmentVariable), hash or enable with an option,
// BASH_ENV, an exported BASH_FUNC_ function, a command lookup hook (PreCommandLookupAction, PostCommandLookupAction,
// CommandNotFoundAction), $PSDefaultParameterValues, a trace or record of what runs (set -x, -v, -o xtrace, -o verbose
// or -o history, BASH_XTRACEFD, trap, history, Set-PSDebug, Trace-Command, Start-Transcript) and an exec that
// redirects the shell's own output. A quoted mention counts too, which errs safe.
const SHADOW_ALL = [
  /(?:^|[\s;&|({`])alias\s/,
  /\b(?:set|new|import)-alias\b|(?:^|[\s;&|({])(?:sal|nal|ipal)(?=[\s;|)}]|$)/i,
  /\b(?:function|alias):/i,
  /(?:^|[^\w$.-])PATH\+?=|env:\\?path\b|SetEnvironmentVariable/i,
  /(?:^|[\s;&|({`])(?:hash|enable)\s{1,8}-|\bBASH_ENV\b|\bBASH_FUNC_|\bBASH_XTRACEFD\b/,
  /LookupAction|CommandNotFoundAction|PSDefaultParameterValues|Set-PSDebug|Trace-Command|Start-Transcript/i,
  /(?:^|[\s;&|({`])(?:set\s{1,8}(?:[-+][A-Za-z]{0,16}[xv]|[-+]o\s{1,8}(?:xtrace|verbose|history))|trap\s|history\b|exec\s{0,8}(?:\d{0,4}>|&>))/,
];
const SHADOW_DEF = /(?:^|[\s;&|({}`])(?:function\s{1,8})?([^\s;&|<>(){}'"`$=]{1,256})\s{0,8}\(\s{0,8}\)|\b(?:function|filter|workflow)\s{1,8}(?:[a-z]{1,16}:)?([^\s;&|<>(){}'"`$=]{1,256})/gi;
const READER_CMDLETS = { cat: 'get-content', type: 'get-content', gc: 'get-content', sls: 'select-string', rvpa: 'resolve-path', write: 'write-output', echo: 'write-output' };
// A reader whose program the environment swaps (swap, per reader): git runs a program, or reads a config that may name
// one, chosen by the call when the call names (in any form: a NAME=x prefix or line, export, declare, env, read, for,
// $env:, ${env:}, Set-Item or New-Item env:, SetEnvironmentVariable; any mention counts, a quoted one too)
// GIT_EXTERNAL_DIFF, GIT_CONFIG_COUNT, GIT_CONFIG_KEY_<n>, GIT_CONFIG_VALUE_<n>, GIT_CONFIG_PARAMETERS,
// GIT_CONFIG_GLOBAL, GIT_CONFIG_SYSTEM, GIT_CONFIG, GIT_EXEC_PATH, GIT_DIR or GIT_COMMON_DIR (a repository whose
// config the call chose), a config key that runs a program for a read (diff.external, a diff driver's command or
// textconv, a filter's clean, smudge or process, core.fsmonitor, gpg.program or gpg.<format>.program,
// log.showSignature), or sets HOME, USERPROFILE, HOMEDRIVE, HOMEPATH or XDG_CONFIG_HOME, where git finds the user's
// config (a read of $HOME, ${HOME}, $env:HOME or %HOME%, or a path part such as /home/<name>, changes nothing); rg reads its
// options, --pre among them, from RIPGREP_CONFIG_PATH. git -c, --config-env and -p, and rg --pre and --pre-glob, make
// them no readers already (gitReader, isReader).
const SWAP_GIT = /(?:^|[^A-Za-z0-9_])(?:GIT_EXTERNAL_DIFF|GIT_CONFIG(?:_COUNT|_KEY_\w{0,16}|_VALUE_\w{0,16}|_PARAMETERS|_GLOBAL|_SYSTEM)?|GIT_EXEC_PATH|GIT_DIR|GIT_COMMON_DIR)(?![A-Za-z0-9_])|diff\.external|textconv|fsmonitor|gpg\.(?:[\w-]{1,32}\.)?program|showsignature|filter\.[^\s.=]{1,64}\.(?:clean|smudge|process)|diff\.[^\s.=]{1,64}\.command/i;
const HOME_NAMES = '(?:HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|XDG_CONFIG_HOME)';
const SWAP_HOME = new RegExp(`(?:^|[^A-Za-z0-9_$:{%./\\\\-])${HOME_NAMES}(?![A-Za-z0-9_}%/\\\\])|(?:^|[^A-Za-z0-9_$\\{])env:[\\\\/]?${HOME_NAMES}(?![A-Za-z0-9_])|\\$\\{?env:${HOME_NAMES}\\}?\\s{0,8}\\+?=(?!=)`, 'i');
const SWAP_RG = /(?:^|[^A-Za-z0-9_])RIPGREP_CONFIG_PATH(?![A-Za-z0-9_])/i;
// These checks, and the redefinition check (SHADOW_ALL, SHADOW_DEF), read the call's text three times: as written, with
// the quotes and escapes taken off (", ', \ and PowerShell's backtick), so a name the call splits or escapes reads as
// the one name the shell makes of it (export GIT_EXTERNAL""_DIFF=x, GIT_EXTERNAL\_DIFF=x, HO""ME=., PA""TH=.,
// eval "export X\"\"Y=z", ${env:HO`ME} = '.', Set-Item env:GIT_EXTERNAL`_DIFF x, function Get-Con`tent { }), and
// as bash joins it before that: a backslash-newline (a line continuation) taken out, so the two lines make one word
// (GIT_EXTERNAL\<newline>_DIFF=x, HO\<newline>ME=., PA\<newline>TH=.), each $'...' (ANSI-C quoting) decoded to the
// characters its escapes name (\xHH, \uHHHH, \UHHHHHHHH, octal \NNN, \cX and the letter escapes: eval
// $'export GIT_EXTERNAL\x5fDIFF=x'), and $"..." read as "...". A mention only a later text makes (echo "alias x")
// counts too, which errs safe.
const UNQUOTE = /["'\\`]/g;
const CONT = /\\\r?\n/g;
const ANSI_C = /\$'((?:[^'\\]|\\[\s\S])*)'?/g;
const ANSI_ESC = /\\(?:x([0-9A-Fa-f]{1,2})|u([0-9A-Fa-f]{1,4})|U([0-9A-Fa-f]{1,8})|([0-7]{1,3})|c([\s\S])|([\s\S]))/g;
const ANSI_LETTER = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
const ansiC = (body) => body.replace(ANSI_ESC, (all, x, u, U, o, c, ch) => {
  const code = x ? parseInt(x, 16) : u ? parseInt(u, 16) : U ? parseInt(U, 16) : o ? parseInt(o, 8) : c !== undefined ? c.charCodeAt(0) & 31 : -1;
  if (code >= 0) return code <= 0x10ffff ? String.fromCodePoint(code) : '';
  return ANSI_LETTER[ch] !== undefined ? ANSI_LETTER[ch] : all;
});
const joinedText = (src) => src.replace(CONT, '').replace(ANSI_C, (all, body) => ansiC(body)).replace(/\$"/g, '"').replace(UNQUOTE, '');
// A variable the call names through a name it builds (builtName) may be any variable, git's and rg's or PATH, so no
// reader counts (git and rg among them), as for SetEnvironmentVariable through SHADOW_ALL, when
//   - export, declare, typeset or local with an option cluster that holds x (export) or n (a reference: its value
//     names the variable), or env before its command, gets a name (a word's text before its first =, the whole word
//     without one, all of the word for a reference) that holds an expansion ($ or a backtick: ${n}, $n, $(...),
//     $'...'), a wildcard (*, ? or [, which bash may expand to a file's name) or a brace list ({a,b}); env -S's string
//     and the word env runs (which it reads as NAME=value when the expansion makes one) holding such a part count
//     too. After set -a or set -o allexport, which export every variable a command sets, declare, typeset and local
//     with any options, readonly, printf -v and read count as well;
//   - Set-Item, New-Item, Set-Content or Add-Content (si, ni, sc, ac, the spellings the fence knows for them) gets a
//     path the call builds: its -Path, -LiteralPath, -PSPath, -LP, -Include, -Exclude, -Filter or first positional
//     word (New-Item's -Name too) holds a ( ) group (a + join, -f, Join-Path), a variable or subexpression ("env:$n",
//     env:$n, $p), a wildcard, a + or a { } block, or its parameters are splatted (@a), or it takes its path from the
//     pipeline.
// Each such command is read to the end of its statement (;, |, &, a line break, or a ) or } it did not open), at most
// STMT_WORDS words or STMT_CHARS characters; a longer statement counts as built. These commands are read in the
// call's text as written and with the quotes and escapes taken off (the texts shadowOf reads), so an assignment
// builtin the call splits, quotes or escapes (ex""port, \export, "export", de""clare, e""nv) is read as that builtin
// and judged by the names it gets as above; and one glued to an expansion or backticks (export${IFS}x, export$IFS"x",
// export`...`), which may make the blank and the name too, counts as built whatever follows (printf, read and readonly
// only after set -a, as above). In the second text a quoted value with a blank reads as two words (export X="a $b" as
// X=a and $b), so it counts as built too, which errs safe.
const STMT_WORDS = 256, STMT_CHARS = 16384;
const BUILT_BASH = /(?:^|[\s;&|({`"'])(export|declare|typeset|local|readonly|printf|read|[Ee][Nn][Vv])(?=[ \t$`])/g;
const BUILT_PS = /(?:^|[\s;&|({\\`"'])(set-item|si|new-item|ni|set-content|sc|add-content|ac)(?=['"]?(?:[ \t(]|$))/gi;
const ALLEXPORT = /(?:^|[\s;&|({`"'])set[ \t]+(?:[-+][A-Za-z]*[ \t]+)*-[A-Za-z]*a|\ballexport\b/;
const BUILT_PART = /[$`*?[{]/;
const PS_BUILT = /[$(@+*?[{]/;
const PS_PARAM = new RegExp(`^[-${PS_DASHES}]([A-Za-z_][A-Za-z0-9_]*)(?::([\\s\\S]*))?$`);
const PS_SLOT = ['path', 'literalpath', 'pspath', 'lp'];   // the path parameters, which take the first positional slot
const PS_PATHISH = ['include', 'exclude', 'filter'];
const PS_SW = ['force', 'passthru', 'whatif', 'confirm', 'verbose', 'debug', 'nonewline', 'asbytestream', 'usetransaction'];
// the words of the statement that starts at s[at] (quotes kept, a ( ) or { } group one word), and whether it ended
// within the bounds
function stmtWords(s, at) {
  const words = [];
  const end = Math.min(s.length, at + STMT_CHARS);
  let w = '', q = '', depth = 0, i = at;
  for (; i < end; i++) {
    const c = s[i];
    if (q) {
      w += c;
      if ((c === '\\' || c === '`') && q === '"' && i + 1 < end) w += s[++i];
      else if (c === q) q = '';
      continue;
    }
    if (c === '\\' || c === '`') { w += c; if (i + 1 < end) w += s[++i]; continue; }
    if (c === '"' || c === "'") { q = c; w += c; continue; }
    if (c === '(' || c === '{') { depth++; w += c; continue; }
    if (c === ')' || c === '}') { if (!depth) break; depth--; w += c; continue; }
    if (!depth && (c === ';' || c === '|' || c === '&' || c === '\n' || c === '\r')) break;
    if (!depth && (c === ' ' || c === '\t')) {
      if (w) { words.push(w); w = ''; if (words.length >= STMT_WORDS) return { words, whole: false }; }
      continue;
    }
    w += c;
  }
  if (w) words.push(w);
  return { words, whole: i < end || end === s.length };
}
const nameOfWord = (x) => { const k = x.indexOf('='); return k < 0 ? x : x.slice(0, k); };
// bash: does the command kw (export, declare, ..., env) with these words name a variable through a part it builds
function bashBuilt(kw, words, allexport) {
  const has = (x) => BUILT_PART.test(x);
  if (kw === 'export') return words.some((x) => !x.startsWith('-') && has(nameOfWord(x)));
  if (kw === 'declare' || kw === 'typeset' || kw === 'local' || kw === 'readonly') {
    const opts = words.filter((x) => /^-[A-Za-z]+$/.test(x)).join('');
    const ref = kw !== 'readonly' && opts.includes('n');
    const exp = allexport || (kw !== 'readonly' && opts.includes('x'));
    return words.some((x) => !/^[-+]/.test(x) && ((ref && has(x)) || (exp && has(nameOfWord(x)))));
  }
  if (kw === 'printf') {
    for (let k = 0; k < words.length; k++) {
      const x = words[k];
      if (x === '-v') return has(words[k + 1] || '');
      if (/^-v./.test(x)) return has(x.slice(2));
      if (x === '--' || !x.startsWith('-')) return false;
    }
    return false;
  }
  if (kw === 'read') return words.some((x) => !x.startsWith('-') && has(x));
  // env: options (-u, -C and -S take a value), then NAME=value words, then the command
  for (let k = 0; k < words.length; k++) {
    const x = words[k];
    if (x === '-') continue;
    if (x.startsWith('-')) {
      if (/^--split-string=/.test(x) || /^-[A-Za-z0-9]*S./.test(x)) { if (has(x)) return true; continue; }
      if (x === '--split-string' || /^-[A-Za-z0-9]*S$/.test(x)) { if (has(words[k + 1] || '')) return true; k++; continue; }
      if (x === '--unset' || x === '--chdir' || /^-[A-Za-z0-9]*[uC]$/.test(x)) k++;
      continue;
    }
    if (x.includes('=')) { if (has(nameOfWord(x))) return true; continue; }
    return has(x);
  }
  return false;
}
// a PowerShell parameter name (lower case) of Set-Item, New-Item, Set-Content or Add-Content: 'slot' (a path
// parameter), 'path' (another word that names items), 'switch' (no value) or 'value'; a prefix that may name a path
// parameter counts as one
function psKind(g, newItem) {
  const paths = newItem ? [...PS_PATHISH, 'name'] : PS_PATHISH;
  if (PS_SLOT.includes(g)) return 'slot';
  if (paths.includes(g)) return 'path';
  if (PS_SW.includes(g)) return 'switch';
  if (PS_SLOT.some((p) => p.startsWith(g))) return 'slot';
  if (paths.some((p) => p.startsWith(g))) return 'path';
  return PS_SW.filter((p) => p.startsWith(g)).length === 1 ? 'switch' : 'value';
}
// PowerShell: does the cmdlet with these words get a path the call builds (piped: it may take its path from a pipe)
function psBuiltPath(words, newItem, piped) {
  const args = [];
  for (const x of words) { const l = args.length - 1; if (l >= 0 && (args[l].endsWith(',') || x.startsWith(','))) args[l] += x; else args.push(x); }
  const named = [], free = [];
  for (let k = 0; k < args.length; k++) {
    const x = args[k];
    if (/^@[A-Za-z_]/.test(x)) return true;   // splatted parameters
    const m = PS_PARAM.exec(x);
    if (!m) { free.push(x); continue; }
    const kind = psKind(m[1].toLowerCase(), newItem);
    if (kind === 'switch') continue;
    const v = m[2] !== undefined ? m[2] : args[++k];
    if (kind === 'value') continue;
    if (v === undefined || PS_BUILT.test(v)) return true;
    named.push(kind);
  }
  const first = named.includes('slot') ? undefined : free[0];
  if (first !== undefined) return PS_BUILT.test(first);
  return piped && !named.length;
}
// PowerShell code that names a method, or makes code, at run time may set any variable too, so it counts as
// built: a static member named by a variable, an expression or an expandable string ([Environment]::$m(),
// [Environment]::($e)(), $t::"Set$x"()), a method found by reflection (GetMethod, GetMethods, GetMember, GetMembers,
// InvokeMember), and code made from a string (codeFromText).
// Code made from a string is also refused outright where PowerShell code is read, as Invoke-Expression is
// (write-outside:runtime-code): Create, or a static member named at run time, on [scriptblock] or [powershell] (any
// namespace), and Create, or a static method named at run time and called, on a type held in a variable or a ( )
// group, which may be either ($t::Create(), ([type]$n)::Create(), [scriptblock]::$m, $t::$m()); NewScriptBlock and
// InvokeScript; ExpandString, which runs the $( ) it is given; a pipeline's AddScript and AddCommand; a runspace's
// CreatePipeline; and a parsed script's GetScriptBlock (ParseInput). Create on another type named in [ ]
// ([IO.File]::Create(), [Security.Cryptography.SHA256]::Create()) is no such code, nor is "$a::$b" in a string. A
// method called through reflection is not read as code made from a string.
const PS_STATIC_DYN = /::\s{0,8}(?:[$(]|"[^"\r\n]{0,256}[$`])/;
const PS_REFLECT = /\.\s{0,8}(?:getmethods?|getmembers?|invokemember)\s{0,8}\(/i;
const PS_CODE_API = /\.\s{0,8}(?:newscriptblock|invokescript|expandstring|addscript|addcommand|createpipeline|getscriptblock)\b|::\s{0,8}parseinput\b/i;
const PS_TYPE_MEMBER = /::\s{0,8}(?:(create)\b|(?:\$[\w:]{1,64}|\([^()]{0,256}\)|"[^"\r\n]{0,256}")((?:\(|\.invoke\())?)/gi;
const TYPE_BEFORE = /\[\s{0,8}([\w.]{1,128})\s{0,8}\]\s{0,8}$/;
function codeFromText(t) {
  if (PS_CODE_API.test(t)) return true;
  for (const m of t.matchAll(PS_TYPE_MEMBER)) {
    const ty = TYPE_BEFORE.exec(t.slice(Math.max(0, m.index - 160), m.index));
    if (ty ? /(?:^|\.)(?:scriptblock|powershell)$/i.test(ty[1]) : m[1] || m[2]) return true;
  }
  return false;
}
const runtimeCode = (t) => PS_STATIC_DYN.test(t) || PS_REFLECT.test(t) || codeFromText(t);
function builtName(src) {
  const allexport = ALLEXPORT.test(src);
  for (const m of src.matchAll(BUILT_BASH)) {
    const kw = m[1].toLowerCase();
    if (!allexport && (kw === 'printf' || kw === 'read' || kw === 'readonly')) continue;
    const at = m.index + m[0].length;
    if (src[at] === '$' || src[at] === '`') return true;   // glued to an expansion: it may make the blank and the name
    const { words, whole } = stmtWords(src, at);
    if (!whole || bashBuilt(kw, words, allexport)) return true;
  }
  for (const m of src.matchAll(BUILT_PS)) {
    const at = m.index + m[0].length, from = m.index + m[0].length - m[1].length;
    const { words, whole } = stmtWords(src, src[at] === '"' || src[at] === "'" ? at + 1 : at);
    const piped = /(?:^|[^|])\|[\s&'"]*$/.test(src.slice(Math.max(0, from - 16), from));
    if (!whole || psBuiltPath(words, /^n/i.test(m[1]), piped)) return true;
  }
  return false;
}
function shadowOf(src) {
  const flat = src.replace(UNQUOTE, ''), joined = joinedText(src);
  const texts = [src];
  if (flat !== src) texts.push(flat);
  if (joined !== flat && joined !== src) texts.push(joined);
  const seen = (re) => texts.some((t) => re.test(t));
  const swap = new Set();
  if (seen(SWAP_GIT) || seen(SWAP_HOME)) swap.add('git');
  if (seen(SWAP_RG)) swap.add('rg');
  // a name the call builds may be any variable, PATH too, so no reader counts (as for SetEnvironmentVariable); read in
  // every text, so a split, quoted or escaped builtin is read as itself
  if (texts.some(builtName) || texts.some(runtimeCode)) { swap.add('git'); swap.add('rg'); return { all: true, names: new Set(), swap }; }
  if (SHADOW_ALL.some(seen)) return { all: true, names: new Set(), swap };
  const names = new Set();
  for (const t of texts) {
    for (const m of t.matchAll(SHADOW_DEF)) {
      const n = cmdName(m[1] || m[2] || '');
      if (n) for (const mode of ['bash', 'ps', 'cmd']) names.add(canonical(n, mode));
    }
  }
  return { all: false, names, swap };
}
function trusted(words, i, mode, shadow) {
  if (/[\\/]/.test(words[i].text)) return false;
  if (!shadow) return true;
  const cn = unitVerb(words, i, mode);
  return !shadow.all && !shadow.names.has(cn) && !(shadow.swap && shadow.swap.has(cn)) && !(mode === 'ps' && shadow.names.has(READER_CMDLETS[cn]));
}
const COPY_VERBS = new Set(['cp', 'copy-item', 'cmd-copy', 'xcopy', 'robocopy']);
// where a reader's output goes when the fence does not follow it there, per unit ('' when it goes to the screen, or only
// into further readers that print it): a PowerShell variable (the unit makes an assignment's value, or has
// -OutVariable, -PipelineVariable, -ErrorVariable, -WarningVariable or -InformationVariable) or a bash one (printf -v);
// a file (a >, >> or <> of any of its streams to a target that is no null device or terminal, or its output sent to a
// descriptor above 2, >&3, that an exec opened); a pipe into a command that is no reader (also through readers in
// between); else where its block's output goes (a function's callers, a coprocess, a script block another command runs,
// see bodyOf) or a file that the redirect of its ( ) or { } group or its if, case, for, while, until or select names
// ({ ls x; } > f, while ...; do ...; done > f). Test-Path, test and [ print no path, so they never feed anything.
const NOT_A_FILE = /^(?:\/dev\/(?:null|stdout|stderr|tty)|nul|con|\$null|\$\{null\})$/i;
const OUT_VAR = /^-(?:ov|ev|wv|iv|pv|(?:out|error|warning|information|pipeline)v[a-z]{0,16})(?::|$)/i;
const NO_PATH_OUT = new Set(['test-path', 'test', '[']);
// PowerShell: a ( ) group that only tests (a trusted Test-Path, or such groups joined by -not, !, -and, -or and -xor)
// yields True or False, never a path, so the command it is handed to (if, elseif, while, a -not before it, any other)
// names no word of it; the fence still reads the group as code (nested), where Test-Path names nothing and anything else
// in it is judged as usual. A Test-Path the call redefines or gives by its path, an operator, a redirect, a pipe, a
// second statement or a member after the ) makes it a plain word again.
const TEST_JOIN = new Set(['-not', '!', '-and', '-or', '-xor']);
function testGroup(w, shadow, depth = 0) {
  if (!w || w.quoted || !w.subs || w.subs.length !== 1 || typeof w.subs[0] !== 'string' || depth > MAX_DEPTH) return false;
  const s = w.subs[0];
  if (s.length > 4096 || w.text !== `(${s})`) return false;
  const { toks } = tokenize(s, 'ps');
  if (!toks.length || toks.some((t) => t.op !== undefined || t.redir)) return false;
  const i = firstCommand(toks, 'ps');
  if (i >= 0 && unitVerb(toks, i, 'ps') === 'test-path' && trusted(toks, i, 'ps', shadow)) return true;
  return toks.some((t) => t.subs) && toks.every((t) => (!t.quoted && TEST_JOIN.has(t.text.toLowerCase())) || testGroup(t, shadow, depth + 1));
}
const toFile =(u) => u.redirs.some((r) => r.redir === '>&' || ((r.redir === '>' || r.redir === '>>' || r.redir === '<>') && r.target && (r.target.dyn || !NOT_A_FILE.test(r.target.text))));
function feeds(units, mode, shadow) {
  const reader = units.map((u) => { const i = firstCommand(u.words, mode); return i >= 0 && isReader(u.words, i, mode) && trusted(u.words, i, mode, shadow) ? unitVerb(u.words, i, mode) : null; });
  const wrap = units.map((u) => u.body || (u.words.length && !u.words[0].quoted && u.words[0].text === 'coproc' ? 'a coprocess' : ''));
  const paint = painter();
  for (let k = 0; k < units.length; k++) if (units[k].from >= 0 && toFile(units[k])) paint(units[k].from, k, (m) => { if (!wrap[m]) wrap[m] = 'a file'; });
  const out = units.map(() => '');
  for (let k = units.length - 1; k >= 0; k--) {
    const u = units[k];
    if (reader[k] === null || NO_PATH_OUT.has(reader[k])) continue;
    const i = firstCommand(u.words, mode);
    if (u.assigned || (mode === 'ps' && u.words.some((x) => !x.dyn && OUT_VAR.test(x.text))) || (reader[k] === 'printf' && u.words.some((x, j) => j > i && !x.quoted && /^-v/.test(x.text)))) out[k] = 'a variable';
    else if (toFile(u)) out[k] = 'a file';
    else if (u.outTo > k && u.outTo < units.length) {
      const m = u.outTo;
      if (reader[m] !== null) { out[k] = out[m] || wrap[k]; continue; }
      const c = units[m], at = firstCommand(c.words, mode);
      out[k] = `a pipe into ${at >= 0 && !c.words[at].dyn ? q(cmdName(c.words[at].text)) : 'a command the fence cannot read'}`;
    }
    else out[k] = wrap[k];
  }
  return out;
}
// the target fence: a unit whose command is no known reader names every word (its program word too when that holds a
// slash; a bare program name is looked up on PATH; a plain copy's sources are reads), every text it reads from a
// heredoc, here-string or literal pipe, and every redirect target (a < source, a <( ) it reads from, a > target); a
// reader names only the words before its command (X=<path> cat y), unless its output goes where the fence does not
// follow it (fed: see feeds) or the call may have changed it (see trusted), when it names its words, input text and
// redirect targets as any command does; and a bash line of assignments alone names them all
function unitNames(env, u, stdin, base, fed) {
  const ws = u.words, mode = env.mode;
  const i = firstCommand(ws, mode);
  const known = i >= 0 && isReader(ws, i, mode);
  const reader = known && trusted(ws, i, mode, env.st.shadow);
  if (reader && !fed) { for (let k = 0; k < i; k++) nameOf(env, ws[k], base, ''); return; }
  const verb = i >= 0 && !ws[i].dyn ? cmdName(ws[i].text) : '';
  const copy = !reader && i >= 0 && COPY_VERBS.has(unitVerb(ws, i, mode));
  const how = reader ? fed : '', shadow = known && !reader;
  for (let k = 0; k < ws.length; k++) if ((k !== i || /[\\/]/.test(ws[k].text)) && !(copy && k > i && ws[k].copySrc) && !(mode === 'ps' && testGroup(ws[k], env.st.shadow))) nameOf(env, ws[k], base, verb, false, how, shadow);
  for (const s of stdin) if (s) nameOf(env, literal(s), base, verb, false, how, shadow);
  for (const r of u.redirs) if (r.target) nameOf(env, r.target, base, verb, false, how, shadow);
}
// a word the target fence judges, kept once per text, folder and shell; code marks a string inside node or python code,
// fed where a reader's output goes (see feeds), shadow a reader the call may have changed (see trusted)
function nameOf(env, word, base, verb, code, fed, shadow) {
  if (!word || typeof word.text !== 'string' || word.text === '') return;
  const st = env.st;
  const b = base || st.base;
  const key = `${code ? 'c' : ''}${word.glob ? 'g' : ''}|${env.mode}|${baseKey(b)}|${st.vgen}|${word.text}`;
  if (st.nameKeys.has(key)) return;
  if (st.names.length >= MAX_NAMES) { st.namesFull = true; return; }
  st.nameKeys.add(key);
  st.names.push({ word, base: b, mode: env.mode, verb: verb || '', code: !!code, fed: fed || '', shadow: !!shadow, prior: st.visited, vfull: st.vfull, vg: st.vgen });
}

// a script text: every unit's redirects, nested code and command. code names the runner (eval, bash -c, cmd /c,
// powershell -Command, Invoke-Expression, ...) when the text is code it was handed, else null.
function analyze(src, mode, st, depth, code) {
  const env = { st, mode, depth, xargs: false, stdin: [], pipeIn: false, stdinUnknown: false, code: code || null, portFed: false };
  if (depth > MAX_DEPTH) { add(env, { kind: 'unres', form: 'nested' }); return; }
  const { toks, docs } = tokenize(src, mode);
  const units = unitsOf(toks, mode);
  if (mode === 'ps' && DOTNET_RD.test(src)) rdel(env, 'dotnet');
  if (mode === 'ps' && (PS_KILL_CALL.test(src) || PS_MEMBER_STOP.test(src) || PS_FOREACH_STOP.test(src))) stop(env, 'call', 'A .Kill() or .Terminate() method');
  else if (mode === 'ps' && PS_DYN_CALL.test(src)) stop(env, 'call', 'A method call whose name the fence cannot read');
  if (mode === 'ps') psStopCalls(env, src);
  regWriter(env, src);   // the registry's .NET and WMI writers
  procCreate(env, src);   // Win32_Process Create through CIM or WMI: a launcher outside the run tree
  if (mode === 'ps') dotnetWrites(env, src);   // [IO.File] and StreamWriter calls: their path literals are write targets
  // PowerShell code made from a string at run time is refused whatever it holds, as Invoke-Expression is
  // (codeFromText), but late: after the target fence, as the late writes are, so a rule that reads the rest of the call
  // (a secret read, a stop, a protected target) keeps its own answer
  if (mode === 'ps' && (codeFromText(src) || codeFromText(src.replace(UNQUOTE, '')))) add(env, { kind: 'unres', form: 'runtime-code', reason: 'This call makes PowerShell code from a string at run time (such as [scriptblock]::Create, InvokeScript, ExpandString or AddScript), which a run may not run whatever the string holds, as for Invoke-Expression.', alt: ALT_OPAQUE, late: true });
  const fedTo = feeds(units, mode, st.shadow);   // the target fence: where each reader's output goes, when the fence does not follow it
  let prev = NO_INPUT;   // what the unit before prints into the pipe after it, worked out once per unit
  let portFed = false;   // a port lookup (lsof, netstat, ss, Get-NetTCPConnection) feeds this pipe
  for (let k = 0; k < units.length; k++) {
    const u = units[k];
    if (!u.pipeIn) portFed = false;
    if (u.loop) st.loop++;   // kill-not-own: a stop in this unit (or code it runs) runs inside a loop
    try {
      const base = st.base;   // the folder this unit's words are named from (a cd in the unit moves only later units)
      for (const x of u.words) {
        if (!x.subs) continue;
        const each = mode === 'ps' && FOREACH_CALL.test(x.text);   // $list.ForEach({ ... }) runs its block per item
        if (each) st.loop++;
        try { for (const s of x.subs) nested(env, s, mode); } finally { if (each) st.loop--; }
      }
      for (const r of u.redirs) if (r.target && r.target.subs) for (const s of r.target.subs) nested(env, s, mode);
      for (const r of u.redirs) if ((r.redir === '>' || r.redir === '>>' || r.redir === '<>') && r.target) write(env, 'redirect', r.target);
      const stdin = [];
      let unknown = false;
      for (const r of u.redirs) { if (r.redir === '<<') stdin.push(docs[r.hd] || ''); else if (r.redir === '<<<' && r.target) { stdin.push(r.target.text); if (r.target.dyn) unknown = true; } else if (r.redir === '<' && r.target && downloads(r.target)) unknown = true; }
      const into = !u.pipeIn ? null : u.pipeUnknown ? UNKNOWN_INPUT : prev;
      if (into) { stdin.push(...into.texts); if (into.unknown) unknown = true; }
      run(u.words, { ...env, stdin, pipeIn: u.pipeIn, stdinUnknown: unknown, portFed });
      unitNames(env, u, stdin, base, fedTo[k]);   // the target fence: what a command that is no known reader names
      // secret-read: every word and every < or <> source is named for reading, whatever the command, except the pure
      // write targets (a > or >> target is no word; the handlers mark the tee, Out-File, Set-Content, Add-Content and
      // New-Item targets) and the pattern of a search (searchPatterns marks it, only in a command of the one plain
      // shape: the text it looks for is no file)
      for (const x of u.words) if (!x.pure && !x.pat) readOf(env, x, base, false, x.whole);
      for (const r of u.redirs) if ((r.redir === '<' || r.redir === '<>') && r.target) readOf(env, r.target, base);
      prev = u.pipeOut ? prints(u, into, docs, mode) : NO_INPUT;
    } finally { if (u.loop) st.loop--; }
    if (u.pipeOut && !portFed) { const i = firstCommand(u.words, mode); portFed = i >= 0 && !u.words[i].dyn && PORT_TOOLS.has(cmdName(u.words[i].text)); }
  }
}
// a nested script runs as a child: a cd inside it does not move the caller. An { arith } entry is an arithmetic body.
// Code that runs in the calling shell (eval, a PowerShell ( ) group or script block: PowerShell's location is the
// session's) may still have moved it, so the folder the code ended in stays among the caller's possible folders for the
// target fence (setBase keeps it in st.visited).
function nested(env, src, mode, code) {
  const st = env.st, base = st.base, stack = st.stack;
  if (src && typeof src === 'object') arith(env, src.arith); else analyze(src, mode, st, env.depth + 1, code);
  if (st.base !== base) setBase(st, base);
  st.stack = stack;
}
// an arithmetic body runs no command of its own; only the $( ), backticks and <( ) inside it run
function arith(env, src) {
  const inner = { ...env, depth: env.depth + 1 };
  if (inner.depth > MAX_DEPTH) { add(inner, { kind: 'unres', form: 'nested' }); return; }
  for (const t of tokenize(String(src || ''), 'bash').toks) if (t.subs) for (const s of t.subs) nested(inner, s, 'bash');
}
// what a pipeline member prints into the next one, given what it is fed (into, null for no pipe): { texts, unknown }.
// echo, printf and Write-Output print their words, a heredoc or here-string its text, cat and tee pass their input
// on; anything else (a file read by cat, a variable, another program) prints text the fence cannot know. Each member
// is worked out once from the one before it, so a long pipe costs time in line with its length.
const ECHOERS = new Set(['echo', 'printf', 'print', 'write-output', 'write-host', 'write']);
const NO_INPUT = Object.freeze({ texts: Object.freeze([]), unknown: false });
const UNKNOWN_INPUT = Object.freeze({ texts: Object.freeze([]), unknown: true });
function prints(u, into, docs, mode) {
  const ws = u.words;
  const i = firstCommand(ws, mode);
  const nm = i < 0 || ws[i].dyn ? '' : cmdName(ws[i].text);
  const vals = i < 0 ? [] : ws.slice(i + 1).filter((x) => x.quoted || !x.text.startsWith('-'));
  const texts = [];
  let unknown = false, fed = false;
  for (const r of u.redirs) {
    if (r.redir === '<<') { texts.push(docs[r.hd] || ''); fed = true; }
    else if (r.redir === '<<<' && r.target) { texts.push(r.target.text); fed = true; if (r.target.dyn) unknown = true; }
  }
  if (ECHOERS.has(nm)) { texts.push(vals.map((x) => x.text).join(' ')); return { texts, unknown: unknown || vals.some((x) => x.dyn) }; }
  if (nm === 'cat' || nm === 'type' || nm === 'tee' || nm === 'tee-object') {
    if ((nm === 'cat' || nm === 'type') && vals.length) return { texts, unknown: true };
    return fed ? { texts, unknown } : into || NO_INPUT;
  }
  return { texts, unknown: unknown || !fed };
}
const PS_LEAD = new Set(['.', 'return', 'throw', '!', '-not']);
function firstCommand(words, mode) {
  for (let i = 0; i < words.length; i++) {
    const x = words[i];
    // an assignment prefix, its value quoted or escaped too (X='a b' cmd), a subscript too (X[0]=y cmd); a word
    // quoted before its = is no assignment to bash (it would run as a program of that name), so reading on to the
    // next word errs safe
    if (mode === 'bash' && ASSIGN_RE.test(x.text)) continue;
    if (x.quoted) return i;
    const lo = x.text.toLowerCase();
    if (mode !== 'ps' && KEYWORDS.has(lo) && !(mode === 'cmd' && lo === 'if')) {
      // bash's time keyword takes -p and --, and the time program (as a runner runs it) -f <format>, -o <file> and
      // more: the command comes after them (time -p rm -rf x is rm). When a word there is one the fence is not sure of,
      // time itself is the command, so its runner reading also reads the rest from a later command (time -Z x rm)
      if (lo === 'time') { const at = runnerStart(words.slice(i + 1), RUNNERS.time); if (at.unsure >= 0) return i; i += at.i; }
      continue;
    }
    if (mode === 'ps' && PS_LEAD.has(lo)) continue;
    return i;
  }
  return -1;
}
// Windows programs that Git Bash hands //x to as the switch /x
const WIN_NATIVE = new Set(['cmd', 'robocopy', 'xcopy', 'cmd-rd', 'cmd-del', 'cmd-md', 'cmd-copy', 'cmd-move', 'cmd-ren', 'mklink', 'cmd-cd', 'cmd-pushd', 'cmd-start', 'powershell', 'pwsh', 'taskkill', 'tskill', 'wmic']);
const MSYS_SW = /^\/\/([A-Za-z?][A-Za-z0-9?]*[+-]?(?::[\s\S]*)?)$/;
// a switch that makes a delete recursive in some tool: rm's -r clusters, --recursive by any prefix (--r, --rec, also
// with =value), -Recurse by any prefix (-r, -re, also -Recurse:$true), and /s alone or in a cmd cluster (/s/q, //s, /a:h/s),
// with robocopy's /MIR, /PURGE and /MOVE. A program the fence cannot name may read any of them, so each one counts.
const RECURSIVE_CMD_SW = new Set(['s', 'mir', 'purge', 'move']);
const isRecursiveSw = (t) => /^-(?=[rRfivdI]*[rR])[rRfivdI]{1,6}$/.test(t)
  || /^--r(?:e(?:c(?:u(?:r(?:s(?:i(?:v(?:e)?)?)?)?)?)?)?)?(?:=\S*)?$/i.test(t)
  || /^-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?(?::(?!\$?false$|0$)\S*)?$/i.test(t)
  || (t.length <= 64 && /^\/{1,2}[^/]/.test(t) && t.split('/').some((p) => RECURSIVE_CMD_SW.has(p.toLowerCase())));
function run(words, env) {
  const i = firstCommand(words, env.mode);
  if (i < 0) return;
  if (env.mode === 'cmd') {
    const v = cmdVerb(words[i]);
    if (v) words = [...words.slice(0, i), ...v, ...words.slice(i + 1)];
    else { const s = cmdSlash(words[i]); if (s) run([...words.slice(0, i), ...s, ...words.slice(i + 1)], env); }   // then as typed too
  }
  const nw = words[i];
  // bash's assignment prefix (X=y cmd) sets the command's environment: git reads GIT_WORK_TREE and GIT_DIR from it
  const pre = env.mode === 'bash' ? words.slice(0, i).filter((x) => ASSIGN_RE.test(x.text)) : [];
  if (pre.length) env = { ...env, assigns: [...(env.assigns || []), ...pre] };
  if (env.mode === 'ps' && !nw.quoted && !nw.dyn && /^cd(?:\.\.|\\|~)$/i.test(nw.text)) {   // PowerShell's cd.., cd\ (and cd~)
    const to = nw.text.slice(2);
    if (to === '~') cd(env, null, true); else cd(env, literal(to), false);
    return;
  }
  const name = cmdName(nw.text);
  if (env.mode === 'cmd' && name === 'if') return run(cmdIf(words.slice(i + 1)), env);
  if (env.mode === 'cmd' && /^[a-z]:$/.test(name)) { setBase(env.st, { path: null, tail: '' }); return; }
  let args = words.slice(i + 1);
  if (env.mode === 'ps') args = args.filter((x) => x.quoted || x.text !== '--%');
  // PowerShell runs sc.exe as the service tool, cp.exe as the cp program (cp -l links) and sort.exe as a sort program
  // (sort -o writes), while sc, cp and sort alone are its Set-Content, Copy-Item and Sort-Object aliases
  const exe = env.mode === 'ps' && /\.exe$/i.test(nw.text);
  const cn = exe && name === 'sc' ? 'sc-exe' : exe && (name === 'cp' || name === 'sort') ? name : canonical(name, env.mode);
  const h = nw.dyn ? null : H[cn];
  if (!h) {
    // a program the fence cannot name (a variable, a wildcard or 8.3 short name that may be partwise) given a control
    // verb, or run by xargs with no verb, may be Partwise's own CLI
    if ((nw.dyn || (/[*?[\]{}~]/.test(name) && mayName(name))) && verbFed(args, env)) return H.partwise(args, env);
    // a program the fence cannot name: with a recursive switch it may delete a whole tree; as handed code it is opaque
    if (nw.dyn && args.some((x) => !x.dyn && isRecursiveSw(x.text))) rdel(env, 'dynamic');
    else if (nw.dyn && env.code) add(env, { kind: 'unres', form: env.code, why: 'opaque' });
    // a program the fence cannot name, in a call that names RegWrite or RegDelete, may be mshta, cscript
    // or wscript running them
    if (nw.dyn && env.st.regCom) refuse(env, 'reg', REG_COM_HOST('A program whose name the fence cannot read'), ALT_WRITE);
    return;
  }
  if (env.mode === 'bash' && WIN_NATIVE.has(cn)) args = args.map((x) => { const m = MSYS_SW.exec(x.text); return m ? part(x, `/${m[1]}`) : x; });
  if (env.mode === 'ps' && args.some((x) => x.splat)) {
    // splatted parameters: the targets (and a -Recurse) cannot be seen, so the command counts as unresolved
    const sp = args.find((x) => x.splat);
    args = args.filter((x) => !x.splat);
    if (STOPS.has(cn)) return stop(env, inLoop(env) ? 'loop' : 'variable', STOPS.get(cn), sp);   // kill-not-own
    if (MEMBER_CALLERS.has(cn)) return stop(env, inLoop(env) ? 'loop' : 'call', 'A ForEach-Object member the fence cannot read');
    if (PKG_RUNNERS.has(cn) || SEARCHES.has(cn)) return;   // their splatted words are not read, as before they had a handler
    if (SCRIPT_HOSTS.has(cn)) return h(args, env, name);   // no write of their own; the RegWrite check still runs
    if (cn === 'set-item' || cn === 'clear-item') return h([sp, ...args], env, name);   // a registry check only
    if (cn === 'set-location' || cn === 'push-location') { if (cn === 'push-location') pushBase(env); setBase(env.st, { path: null, tail: '' }); return; }
    if (cn === 'remove-item' || cn === 'cmd-rd' || cn === 'cmd-del' || DELETE_NAMES.has(cn)) del(env, name, sp);
    else write(env, name, sp);
  }
  // PowerShell 7 has no sc alias, so there a bare sc is sc.exe: it is read as both (a service verb stops a service)
  if (env.mode === 'ps' && name === 'sc' && !exe) H['sc-exe'](args, env, name);
  h(args, env, name);
}
// cmd runs an internal command glued to what follows it (rd/s/q, del/q, copy/y, cd.., md\x) as that command with the
// rest as its first argument: its name ends before the first + / [ ] , ; =, else before the first . \ : (cmd's rule)
const CMD_INTERNAL = new Set(['assoc', 'break', 'call', 'cd', 'chdir', 'cls', 'color', 'copy', 'date', 'del', 'dir', 'dpath', 'echo', 'endlocal', 'erase', 'exit', 'for', 'ftype', 'goto', 'if', 'keys', 'md', 'mkdir', 'mklink', 'move', 'path', 'pause', 'popd', 'prompt', 'pushd', 'rd', 'rem', 'ren', 'rename', 'rmdir', 'set', 'setlocal', 'shift', 'start', 'time', 'title', 'type', 'ver', 'verify', 'vol']);
function cmdVerb(word) {
  if (word.quoted || word.dyn) return null;
  const t = word.text.replace(/^@+/, '');
  if (CMD_INTERNAL.has(t.toLowerCase())) return null;
  for (const re of [/[+/[\],;=]/, /[.\\:]/]) {
    const k = t.search(re);
    if (k > 0 && CMD_INTERNAL.has(t.slice(0, k).toLowerCase())) return [part(word, t.slice(0, k)), part(word, t.slice(k))];
  }
  return null;
}
// cmd also ends any other program name at the first slash outside quotes (robocopy/MIR runs robocopy /MIR, and so do
// "robocopy"/MIR, robocopy^/MIR and tools\robocopy.exe/MIR), except in a word that starts with a drive letter and a
// colon, slashes after it (that path runs as written). run reads such a word both split there and as typed, so neither
// reading is lost.
function cmdSlash(word) {
  if (word.dyn || word.slash <= 0 || word.text[word.slash] !== '/') return null;
  const at = /^@*/.exec(word.text)[0].length;
  if (word.slash <= at) return null;
  if (/^[A-Za-z]:/.test(word.text.slice(at)) && (word.qAt < 0 || word.qAt >= at + 2)) return null;
  return [part(word, word.text.slice(0, word.slash)), part(word, word.text.slice(word.slash))];
}
function cmdIf(words) {
  let i = 0;
  while (i < words.length && /^(?:\/i|not)$/i.test(words[i].text)) i++;
  const t = words[i] ? words[i].text.toLowerCase() : '';
  if (t === 'exist' || t === 'defined' || t === 'errorlevel' || t === 'cmdextversion') i += 2;
  else if (words[i + 1] && /^(?:equ|neq|lss|leq|gtr|geq|==)$/i.test(words[i + 1].text)) i += 3;
  else i += 1;
  return words.slice(i);
}
// runs fn in the folder a runner moves its command to (env -C, sudo -D, powershell -WorkingDirectory, Start-Process
// -WorkingDirectory, wsl --cd): a word is placed as a cd places it, true (a folder the fence cannot read) leaves it
// unplaced; the caller's folder comes back after. words (env and sudo, whose command is no nested script) are the
// command's words, which the target fence also names from that folder (a bare program word excepted).
function inBase(env, moved, fn, words) {
  if (!moved) return fn();
  const st = env.st, b = st.base, stack = st.stack;
  if (moved === true) setBase(st, { path: null, tail: '' }); else cd(env, moved, false);
  try {
    if (words) words.forEach((x, k) => { if (k > 0 || /[\\/]/.test(x.text)) nameOf(env, x, null, words[0] && !words[0].dyn ? cmdName(words[0].text) : ''); });
    fn();
  } finally { st.base = b; st.stack = stack; }
}

// GNU getopt takes a long option by any prefix that names one option only (rm --rec is --recursive); longs lists the
// command's long options, and a name they do not settle stays as typed
function longName(name, longs) {
  if (!longs || longs.includes(name)) return name;
  const hits = longs.filter((x) => x.startsWith(name));
  return hits.length === 1 ? hits[0] : name;
}
const CP_LONGS = ['archive', 'attributes-only', 'backup', 'context', 'copy-contents', 'debug', 'dereference', 'directory', 'exchange', 'force', 'help', 'interactive', 'keep-directory-symlink', 'link', 'logical', 'no-clobber', 'no-copy', 'no-dereference', 'no-preserve', 'no-target-directory', 'one-file-system', 'parents', 'physical', 'preserve', 'recursive', 'reflink', 'relative', 'remove-destination', 'sparse', 'strip-trailing-slashes', 'suffix', 'symbolic', 'symbolic-link', 'target-directory', 'update', 'verbose', 'version'];   // cp, mv and ln
const SED_LONGS = ['debug', 'expression', 'file', 'follow-symlinks', 'help', 'in-place', 'line-length', 'null-data', 'posix', 'quiet', 'regexp-extended', 'sandbox', 'separate', 'silent', 'unbuffered', 'version', 'zero-terminated'];
const TOUCH_LONGS = ['date', 'help', 'no-create', 'no-dereference', 'reference', 'time', 'version'];
const MKDIR_LONGS = ['context', 'help', 'mode', 'parents', 'verbose', 'version'];
const TRUNCATE_LONGS = ['help', 'io-blocks', 'no-create', 'reference', 'size', 'version'];
// POSIX options: { opts: [{ name, word, long }], ops: [operand words] }; shortVals and longVals take a value; a long
// option is named in full when longs settles its prefix
function posix(args, shortVals = '', longVals = [], longs = null) {
  const opts = [], ops = [];
  let done = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i], t = a.text;
    if (done || t.length < 2 || t[0] !== '-' || a.dyn) { ops.push(a); continue; }
    if (t === '--') { done = true; continue; }
    if (t[1] === '-') {
      const eq = t.indexOf('=');
      const name = longName((eq < 0 ? t.slice(2) : t.slice(2, eq)).toLowerCase(), longs);
      let word = eq < 0 ? null : part(a, t.slice(eq + 1));
      if (!word && longVals.includes(name) && i + 1 < args.length) word = args[++i];
      opts.push({ name, word, long: true });
      continue;
    }
    for (let k = 1; k < t.length; k++) {
      if (shortVals.includes(t[k])) {
        const rest = t.slice(k + 1);
        opts.push({ name: t[k], word: rest ? part(a, rest) : i + 1 < args.length ? args[++i] : null });
        break;
      }
      opts.push({ name: t[k], word: null });
    }
  }
  return { opts, ops };
}
// a Windows program sees a quoted switch ("/MIR") as the switch, so quoting does not matter here; in cmd a cluster of
// switches (/s/q, /a:h/s) is read as each of its switches, as cmd's internal commands read it
const cmdSplit = (args, mode) => {
  const sw = [], pos = [];
  for (const x of args) {
    if (x.dyn) { pos.push(x); continue; }
    const parts = mode === 'cmd' && /^\/./.test(x.text) ? x.text.split(/(?=\/)/) : null;
    if (parts && parts.length > 1 && parts.every((p) => SWITCH_RE.test(p))) { for (const p of parts) sw.push(p.toLowerCase()); continue; }
    if (SWITCH_RE.test(x.text)) sw.push(x.text.toLowerCase()); else pos.push(x);
  }
  return { sw, pos };
};
function skipOpts(args, vals) {
  let i = 0;
  while (i < args.length) {
    const t = args[i].text;
    if (t === '--') return i + 1;
    if (t.length < 2 || t[0] !== '-' || args[i].dyn) return i;
    i += t.length === 2 && vals.includes(t[1]) ? 2 : 1;
  }
  return i;
}

// PowerShell parameters: names bind by any unique prefix (a prefix that can name a path parameter binds to it, so an
// unclear abbreviation is still checked); the rest fill the positional slots in order. An unknown parameter's value
// is kept as loose and checked like the command's main target.
const PS_COMMON_SW = ['verbose', 'debug', 'whatif', 'confirm'];
const PS_COMMON_VAL = ['erroraction', 'warningaction', 'informationaction', 'progressaction', 'errorvariable', 'warningvariable', 'informationvariable', 'outvariable', 'outbuffer', 'pipelinevariable'];
const PATHS = { path: 'path', literalpath: 'path', pspath: 'path', lp: 'path' };
const PS_SPECS = {
  'remove-item': { slots: ['path'], names: { ...PATHS, filter: 'v', include: 'v', exclude: 'v', credential: 'v', stream: 'v' }, sw: ['recurse', 'force'] },
  'copy-item': { slots: ['path', 'dest'], names: { ...PATHS, destination: 'dest', filter: 'v', include: 'v', exclude: 'v', credential: 'v', fromsession: 'v', tosession: 'v' }, sw: ['recurse', 'force', 'container', 'passthru'] },
  'move-item': { slots: ['path', 'dest'], names: { ...PATHS, destination: 'dest', filter: 'v', include: 'v', exclude: 'v', credential: 'v' }, sw: ['force', 'passthru'] },
  'rename-item': { slots: ['path', 'newname'], names: { ...PATHS, newname: 'newname', credential: 'v' }, sw: ['force', 'passthru'] },
  'new-item': { slots: ['path'], names: { path: 'path', name: 'name', itemtype: 'type', type: 'type', value: 'value', target: 'value', credential: 'v' }, sw: ['force'] },
  'set-content': { slots: ['path', 'value'], names: { ...PATHS, value: 'value', encoding: 'v', filter: 'v', include: 'v', exclude: 'v', credential: 'v', stream: 'v', delimiter: 'v' }, sw: ['force', 'passthru', 'nonewline', 'asbytestream'] },
  'out-file': { slots: ['path', 'v'], names: { ...PATHS, filepath: 'path', encoding: 'v', width: 'v', inputobject: 'v' }, sw: ['append', 'force', 'noclobber', 'nonewline'] },
  'tee-object': { slots: ['path'], names: { ...PATHS, filepath: 'path', variable: 'v', inputobject: 'v', encoding: 'v' }, sw: ['append'] },
  'set-location': { slots: ['path'], names: { ...PATHS, stackname: 'v' }, sw: ['passthru'] },
  'invoke-expression': { slots: ['command'], names: { command: 'command' }, sw: [] },
  'start-process': { slots: ['path', 'args'], names: { filepath: 'path', pspath: 'path', path: 'path', argumentlist: 'args', args: 'args', workingdirectory: 'wd', verb: 'v', windowstyle: 'v', credential: 'v', redirectstandardoutput: 'out', redirectstandarderror: 'out', redirectstandardinput: 'v', environment: 'v' }, sw: ['wait', 'passthru', 'nonewwindow', 'loaduserprofile', 'usenewenvironment'] },
};
PS_SPECS['add-content'] = PS_SPECS['set-content'];
PS_SPECS['clear-content'] = { slots: ['path'], names: { ...PATHS, filter: 'v', include: 'v', exclude: 'v', credential: 'v', stream: 'v' }, sw: ['force'] };
PS_SPECS['ps-mkdir'] = PS_SPECS['new-item'];
PS_SPECS['push-location'] = PS_SPECS['set-location'];
PS_SPECS['new-psdrive'] = { slots: ['name', 'provider', 'root'], names: { name: 'name', psprovider: 'provider', root: 'root', description: 'v', scope: 'v', credential: 'v' }, sw: ['persist'] };
// the item-property cmdlets (H.itemProperty): the property name is no path ('prop'), a copy's or move's destination is
const PROP_NAMES = { ...PATHS, name: 'prop', value: 'v', propertytype: 'v', type: 'v', inputobject: 'v', filter: 'v', include: 'v', exclude: 'v', credential: 'v' };
for (const [k, slots] of [['set-itemproperty', ['path', 'prop', 'v']], ['new-itemproperty', ['path', 'prop', 'v']], ['remove-itemproperty', ['path', 'prop']], ['clear-itemproperty', ['path', 'prop']], ['rename-itemproperty', ['path', 'prop', 'v']], ['copy-itemproperty', ['path', 'dest', 'prop']], ['move-itemproperty', ['path', 'dest', 'prop']]]) {
  PS_SPECS[k] = { slots, names: { ...PROP_NAMES, newname: 'v', destination: 'dest' }, sw: ['force', 'passthru'] };
}
// Set-Item and Clear-Item (si, cli) set or clear a registry key's values when their path is one, so they are read
// as the item-property cmdlets are (H.itemProperty); the value is no path
PS_SPECS['set-item'] = { slots: ['path', 'v'], names: { ...PATHS, value: 'v', filter: 'v', include: 'v', exclude: 'v', credential: 'v' }, sw: ['force', 'passthru'] };
PS_SPECS['clear-item'] = { slots: ['path'], names: { ...PATHS, filter: 'v', include: 'v', exclude: 'v', credential: 'v' }, sw: ['force'] };
// Set-Acl sets the access rules of a file or a registry key (H.itemProperty); the rules object and
// piped or -InputObject input are no path (a key the fence cannot place, in a call that names the registry)
PS_SPECS['set-acl'] = { slots: ['path', 'v'], names: { ...PATHS, aclobject: 'v', inputobject: 'v', securitydescriptor: 'v', filter: 'v', include: 'v', exclude: 'v' }, sw: ['passthru', 'clearcentralaccesspolicy', 'usetransaction'] };
const TARGET_KINDS = new Set(['path', 'dest', 'newname', 'name', 'out']);
function psName(given, spec) {
  const all = [...Object.keys(spec.names), ...spec.sw, ...PS_COMMON_SW, ...PS_COMMON_VAL];
  if (all.includes(given)) return given;
  const hits = all.filter((x) => x.startsWith(given));
  return hits.find((x) => TARGET_KINDS.has(spec.names[x])) || (hits.length === 1 ? hits[0] : null);
}
function psBind(args, spec) {
  const slot = new Map(), sw = new Map(), loose = [], pos = [];
  const put = (k, x) => { if (!slot.has(k)) slot.set(k, []); slot.get(k).push(x); return slot.get(k); };
  let last = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.cont && last) { last.push(a); continue; }
    // a parameter starts unquoted (-Path:'x' is one, '-Path' is a value)
    const m = a.qAt !== 0 && /^-([A-Za-z_][A-Za-z0-9_]*)(?::([\s\S]*))?$/.exec(a.text);
    if (!m) { const g = [a]; pos.push(g); last = g; continue; }
    const name = psName(m[1].toLowerCase(), spec);
    const glued = m[2] ? { ...part(a, m[2]), src: a } : null;   // src: the word it came from (-Path:x), for pure()
    if (name && (spec.sw.includes(name) || PS_COMMON_SW.includes(name))) { sw.set(name, glued ? glued.text : true); last = null; continue; }
    const v = glued || (i + 1 < args.length ? args[++i] : null);
    if (!v) { last = null; continue; }
    if (name) last = put(spec.names[name] || 'v', v);
    else { loose.push(v); last = loose; }
  }
  const free = spec.slots.filter((k) => !slot.has(k));
  pos.forEach((g, k) => { for (const x of g) put(free[k] || spec.slots[0], x); });
  return { slot, sw, loose };
}
const ofKind = (b, k) => b.slot.get(k) || [];

// cd, pushd, Set-Location: later relative targets resolve from there (unknown when it cannot be resolved). A cd into a
// folder that holds a credential entry, or a folder a credential path goes on from, also keeps that folder's text
// (cred, for secret-read: cd ~/.aws, then cat $X or cat credentials). bash's cd and pushd look a name that does not
// start with /, ./ or ../ (and is not . or ..), ~ or a drive up in CDPATH first, so cd zq can land in another folder's
// zq: when the call names CDPATH, or the environment's CDPATH holds a folder other than the current one, such a cd
// lands where the fence cannot be sure of.
const CDPATH_TEXT = /(?:^|[^A-Za-z0-9_])CDPATH(?![A-Za-z0-9_])/;
const cdpathOther = (v) => typeof v === 'string' && v.split(/[:;]/).some((p) => p !== '' && p !== '.' && p !== './');
const viaCdpath = (w) => !w.home && !/^(?:[\\/]|[A-Za-z]:|\.\.?(?:[\\/]|$))/.test(w.text);
// The target fence also places a cd that the write rules leave unknown (they trust no variable): base.fence is the
// folder a cd names through the known variables ($HQ_ENV, $HQ_OUTPUTS, $HQ_WORKTREE, $HOME, $USERPROFILE and $PWD, as
// ${X}, $env:X, ${env:X} and %X% too, %CD%, and a leading ~), across any number of cds, a relative cd joined to the
// folder before it. A cd the fence cannot place (another variable, command output, a CDPATH lookup, cd -) keeps
// base.tail, the literal end it names after its last unknown part (cd "$X/runtime" is runtime, and a relative cd after
// it joins on), so a relative name there is judged by that end joined to its own (see textKind). Each folder the
// shell may be in besides the current one (the folders before each cd, as a cd that fails, a cd in a pipe or a
// subshell, or one in eval, a PowerShell ( ) group or a script block may leave the shell in any of them) is kept in
// st.visited, at most MAX_BASES (past that st.vfull), for the target fence's prior check (priorKind).
const MAX_BASES = 16;
const baseKey = (b) => (!b ? '?' : b.path ? keyOf(b.path) : b.fence ? `f${keyOf(b.fence)}` : b.home ? '~' : `?${b.tail || ''}`);
const fenceDir = (b) => (b && b.path ? b.path : b && b.fence ? b.fence : null);
function setBase(st, nb) {
  const old = st.base, k = baseKey(old);
  if (old && baseKey(nb) !== k && !st.visited.some((x) => baseKey(x) === k)) {
    if (st.visited.length < MAX_BASES) st.visited = [...st.visited, old]; else st.vfull = true;
  }
  st.vgen++;
  st.base = nb;
}
// a literal folder text joined to the end an unplaced cd kept: . dropped, .. taken back while there is a part to take
// (a .. past the start leaves the end unknown again)
function joinTail(tail, t) {
  const out = [];
  for (const s of `${tail || ''}/${t}`.split(/[\\/]+/)) {
    if (!s || s === '.') continue;
    if (s === '..') { if (out.length) out.pop(); else return ''; } else out.push(s);
  }
  return out.join('/');
}
// where an unplaced cd leaves the target fence: { fence } for a folder it can name through the known variables, else
// { tail } (see above)
function placeCd(env, word, prev, unsure) {
  const st = env.st, dir = fenceDir(prev);
  if (!unsure && !word.glob && st.fv) {
    let s = word.text.replace(KNOWN_VAR_RE, (m, a, b, c) => {
      const k = String(a || b || c).toUpperCase();
      const v = k === 'PWD' || k === 'CD' ? dir : st.fv[k];
      return typeof v === 'string' && v ? v : m;
    });
    if (word.home && st.fv.HOME && /^~(?=[\\/]|$)/.test(s)) s = st.fv.HOME + s.slice(1);
    if (!EXPANSION_ONE.test(s) && !/^~/.test(s)) {
      const c = classify({ ...newWord(false), text: plainDrive(s) }, dir ? { path: dir } : { path: null }, env.mode);
      if (c.abs && !c.glob) return { fence: c.abs };
    }
  }
  const own = word.dyn || word.home || unsure || /^(?:[\\/]|[A-Za-z]:)/.test(word.text);
  return { tail: joinTail(own || !prev || dir ? '' : prev.tail, tailOf(word.text)) };
}
function cd(env, word, noArgHome) {
  const st = env.st, prev = st.base;
  if (!word) { if (noArgHome) setBase(st, { path: null, home: true, fence: st.fv && st.fv.HOME ? st.fv.HOME : null }); return; }
  if (word.text === '-') { setBase(st, { path: null, tail: '' }); return; }
  const c = classify(word, st.base, env.mode);
  const unsure = env.mode === 'bash' && st.cdpath && viaCdpath(word);
  const nb = c.abs && !c.glob && !unsure ? { path: c.abs } : { path: null, home: c.bad === 'home', ...placeCd(env, word, prev, unsure) };
  const cred = credBase(word, prev);
  if (cred) nb.cred = cred;
  setBase(st, nb);
}
const pushBase = (env) => { env.st.stack = [...env.st.stack, env.st.base]; };
const popBase = (env) => { const st = env.st; setBase(st, st.stack.length ? st.stack[st.stack.length - 1] : { path: null, tail: '' }); st.stack = st.stack.slice(0, -1); };
const joined = (words) => (words.length ? { ...newWord(false), text: words.map((x) => x.text).join(' '), dyn: words.some((x) => x.dyn), home: words[0].home, glob: words.some((x) => x.glob) } : null);

// code strings: a recursive delete through a shell line or a library call
const DOTNET_RD = /\[(?:System\.)?IO\.Directory\]\s{0,8}::\s{0,8}Delete\s{0,8}\([^)]{0,500},\s{0,8}(?:\$true|1|true)\s{0,8}\)|\.Delete\s{0,8}\(\s{0,8}\$true\s{0,8}\)/i;
const CODE_SHELL_RD = /\brm\s{1,8}(?:-\S{1,40}\s{1,8}){0,4}(?:-[A-Za-z]{0,8}r|--recursive)|['"]rm['"]\s{0,4},\s{0,4}['"]-[A-Za-z]{0,8}r|\b(?:rmdir|rd|del|erase)\b[^\n'"`]{0,80}\s\/s\b|\bRemove-Item\b[^\n]{0,200}\s-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?\b|\[(?:System\.)?IO\.Directory\]\s{0,8}::\s{0,8}Delete/i;
const JS_RD = [/\brimraf\b/, /\b(?:fse?|fsExtra)\s{0,4}\.\s{0,4}(?:remove|emptyDir)(?:Sync)?\s{0,4}\(/, /\b(?:removeSync|emptyDirSync)\s{0,4}\(/];
const JS_RM_CALL = /\b(?:rm|rmdir)(?:Sync)?\s{0,4}\(/;
const JS_RECURSIVE = /\brecursive\s{0,4}:\s{0,4}(?:true|!0|1)\b/;
const PY_RD = /\bshutil\s{0,4}\.\s{0,4}rmtree\b|\brmtree\s{0,4}\(/;
const JS_KILL = /\bprocess\s{0,4}\.\s{0,4}kill\s{0,4}\(/;             // kill-not-own: a stop the fence cannot check
const PY_KILL = /\bos\s{0,4}\.\s{0,4}kill(?:pg)?\s{0,4}\(/;
function evalCode(env, kind, text, form) {
  const t = String(text || '');
  codeReads(env, t, form);
  codeWrites(env, t, form);
  if (CODE_SHELL_RD.test(t)
    || (kind === 'js' && (JS_RD.some((re) => re.test(t)) || (JS_RM_CALL.test(t) && JS_RECURSIVE.test(t))))
    || (kind === 'py' && PY_RD.test(t))) rdel(env, form);
  if ((kind === 'js' && JS_KILL.test(t)) || (kind === 'py' && PY_KILL.test(t))) stop(env, inLoop(env) ? 'loop' : 'call', label(form));
}
const psWords = (words) => words.map((x, k) => (k === 0 || !/\s/.test(x.text) ? x.text : `'${x.text.replace(/'/g, "''")}'`)).join(' ');
const cmdWords = (words) => words.map((x, k) => (k === 0 || !/[\s&|<>^]/.test(x.text) ? x.text : `"${x.text.replace(/"/g, '')}"`)).join(' ');
const PSEXE_ALIAS = { ep: 'executionpolicy', ec: 'encodedcommand', e: 'encodedcommand', wd: 'workingdirectory', if: 'inputformat', of: 'outputformat', cwa: 'commandwithargs', c: 'command', f: 'file', i: 'interactive', l: 'login' };
const PSEXE_VALUE = ['executionpolicy', 'windowstyle', 'version', 'inputformat', 'outputformat', 'configurationname', 'workingdirectory', 'settingsfile', 'custompipename', 'psconsolefile', 'encodedarguments'];
function psExeName(s) {
  if (Object.prototype.hasOwnProperty.call(PSEXE_ALIAS, s)) return PSEXE_ALIAS[s];
  for (const full of ['command', 'commandwithargs', 'encodedcommand', 'file', ...PSEXE_VALUE]) if (full.startsWith(s)) return full;
  return s;
}

// ---------- command handlers: H[canonical name](args, env, typed name) ----------
const H = Object.create(null);
// deletes
H.rm = (args, env, name) => {
  const { opts, ops } = posix(args);
  // -r, -R, and --recursive by any prefix (no other GNU rm long option starts with r)
  if (opts.some((o) => o.name === 'r' || o.name === 'R' || (o.long && o.name.length > 0 && 'recursive'.startsWith(o.name)))) return rdel(env, name);
  for (const x of ops) del(env, name, x);
  if (!ops.length && env.xargs) del(env, name, fromPipe());
};
H.unlink = H.shred = (args, env, name) => { const { ops } = posix(args, 'ns'); for (const x of ops) del(env, name, x); if (!ops.length && env.xargs) del(env, name, fromPipe()); };
H.rmdir = (args, env, name) => {
  if (args.some((x) => /^\/s$/i.test(x.text))) return rdel(env, name);
  const { ops } = posix(args);
  for (const x of ops) del(env, name, x);
  if (!ops.length && env.xargs) del(env, name, fromPipe());
};
H['cmd-rd'] = H['cmd-del'] = (args, env, name) => {
  const { sw, pos } = cmdSplit(args, env.mode);
  if (sw.includes('/s')) return rdel(env, name);
  for (const x of pos) del(env, name, x);
  if (!pos.length && env.xargs) del(env, name, fromPipe());
};
H['remove-item'] = (args, env, name) => {
  const b = psBind(args, PS_SPECS['remove-item']);
  const r = b.sw.get('recurse');
  const posixLike = args.some((x) => !x.quoted && (/^-(?:rf|fr)$/i.test(x.text) || /^\/s$/i.test(x.text)));
  if ((r !== undefined && !/^(?:\$false|0|false)$/i.test(String(r))) || posixLike) return rdel(env, name);
  const paths = ofKind(b, 'path');
  for (const x of [...paths, ...b.loose]) del(env, name, x);
  if (!paths.length && (env.pipeIn || env.xargs)) del(env, name, fromPipe());
};
H.find = (args, env) => {
  for (let i = 0; i < args.length; i++) {
    const t = args[i].text;
    if (t === '-delete') return rdel(env, 'find');
    if (t === '-exec' || t === '-execdir' || t === '-ok' || t === '-okdir') {
      let j = i + 1;
      while (j < args.length && args[j].text !== ';' && args[j].text !== '+') j++;
      const inner = args.slice(i + 1, j).map((x) => (x.text.includes('{}') ? { ...x, dyn: true } : x));
      const k = firstCommand(inner, env.mode);
      if (k >= 0 && DELETE_NAMES.has(cmdName(inner[k].text))) return rdel(env, 'find');
      run(inner, { ...env, depth: env.depth + 1 });
      i = j;
    }
  }
};
// writes
// cp -l or --link (a hard link) and -s or --symbolic-link (also in a cluster such as -al, and any prefix of the long
// names) link each source instead of copying it, so a later write to the link writes the source: then each source
// gets the path rule too, as ln's target does
const cpLinks = (opts) => opts.some((o) => (o.long ? o.name.length > 0 && ('link'.startsWith(o.name) || 'symbolic-link'.startsWith(o.name)) : o.name === 'l' || o.name === 's'));
H.cp = H.mv = (args, env, name) => {
  const { opts, ops } = posix(args, 'St', ['suffix', 'target-directory'], CP_LONGS);
  const t = opts.find((o) => (o.name === 't' || o.name === 'target-directory') && o.word);
  const dest = t ? t.word : ops.length >= 2 ? ops[ops.length - 1] : null;
  if (dest) write(env, name, dest); else if (env.xargs) write(env, name, fromPipe());
  const sources = t ? ops : ops.slice(0, -1);
  if (name === 'mv') for (const x of sources) moveSrc(env, name, x);
  else if (cpLinks(opts)) { for (const x of sources) write(env, name, x); if (!sources.length && env.xargs) write(env, name, fromPipe()); }
  else for (const x of sources) copySrc(x);
};
H.mkdir = (args, env, name) => { const { ops } = posix(args, 'm', ['mode'], MKDIR_LONGS); for (const x of ops) write(env, name, x); if (!ops.length && env.xargs) write(env, name, fromPipe()); };
H.touch = (args, env, name) => { const { ops } = posix(args, 'dtr', ['date', 'reference', 'time'], TOUCH_LONGS); for (const x of ops) write(env, name, x); if (!ops.length && env.xargs) write(env, name, fromPipe()); };
H.tee = (args, env, name) => { const { ops } = posix(args); for (const x of ops) { pure(x); write(env, name, x); } };
H.ln = (args, env, name) => {
  const { opts, ops } = posix(args, 'tS', ['target-directory', 'suffix'], CP_LONGS);
  const t = opts.find((o) => (o.name === 't' || o.name === 'target-directory') && o.word);
  if (t) write(env, name, t.word);
  for (const x of ops) write(env, name, x);   // the link and its target both stay inside
};
// link (coreutils) makes its second operand a hard link to its first: both stay inside
H.link = (args, env, name) => { const { ops } = posix(args); for (const x of ops) write(env, name, x); if (!ops.length && env.xargs) write(env, name, fromPipe()); };
// fsutil: hardlink create <new> <existing> links both, and the file, sparse, objectid and reparsepoint verbs that
// change a file (createnew, seteof, setzerodata, setvaliddata, setshortname, set..., delete, ...) give every operand
// the path rule; fsinfo and a verb that only reads (query..., list, enum..., info, layout, ...) are not judged, and any
// other verb changes a volume or the system, which lies outside every root, so it is refused, as is a verb the fence
// cannot read
const FSUTIL_FILE = new Set(['file', 'sparse', 'objectid', 'reparsepoint']);
const FSUTIL_READ = /^(?:query|list|enum|read|info|scan|layout|diskfree|help|state|wait|violations|regionlist|tierlist|allocationreport|fileinfo|fsinfo|\/\?|-\?|\?)/;
H.fsutil = (args, env) => {
  const [g, v] = args;
  if (!g || (!g.dyn && FSUTIL_READ.test(g.text.toLowerCase()))) return;
  if (g.dyn || !v || v.dyn) {
    if (g.dyn || v) return refuse(env, 'fsutil', 'fsutil with a verb the fence cannot read may change a file, a volume or the system outside this run.', ALT_UNRESOLVED);
    return;
  }
  const group = g.text.toLowerCase(), verb = v.text.toLowerCase();
  if (FSUTIL_READ.test(verb)) return;
  if ((group === 'hardlink' && verb === 'create') || FSUTIL_FILE.has(group)) { for (const x of args.slice(2)) write(env, 'fsutil', x); return; }
  refuse(env, 'fsutil', `fsutil ${group} ${verb} changes a volume or a system setting, which lies outside this run's worktree and outputs folder.`, ALT_WRITE);
};
// sed's w and W commands and the w flag of s (s/a/b/w file) write the file named after them, to the end of the line,
// in any script given as the script word, -e or --expression: each is a late write (write-outside:sed); GNU sed's
// /dev/stdout and /dev/stderr are no files
const SED_W = /(?:^|[;{}!\s/0-9$])[gpiImMe]*[wW][ \t]+([^\n]+)/g;
function sedWrites(env, script) {
  if (!script || script.dyn) return;
  for (const m of script.text.matchAll(SED_W)) {
    const t = m[1].trim();
    if (t && !/^\/dev\/(?:stdout|stderr)$/.test(t)) late(env, 'sed', literal(t), 'sed w');
  }
}
H.sed = (args, env) => {
  let inplace = false, script = false, done = false;
  const files = [];
  for (let i = 0; i < args.length; i++) {
    const t = args[i].text;
    if (done || args[i].dyn || t === '-' || !t.startsWith('-')) { if (!script) { script = true; sedWrites(env, args[i]); } else files.push(args[i]); continue; }
    if (t === '--') { done = true; continue; }
    if (t.startsWith('--')) {
      const nm = longName(t.slice(2).split('=')[0].toLowerCase(), SED_LONGS);
      if (nm === 'in-place') inplace = true;
      else if (nm === 'expression' || nm === 'file') { script = true; if (nm === 'expression') sedWrites(env, t.includes('=') ? part(args[i], t.slice(t.indexOf('=') + 1)) : args[i + 1]); if (!t.includes('=')) i++; }
      else if (nm === 'line-length' && !t.includes('=')) i++;
      continue;
    }
    for (let k = 1; k < t.length; k++) {
      const c = t[k];
      if (c === 'i') { inplace = true; break; }
      if (c === 'e' || c === 'f') { script = true; if (c === 'e') sedWrites(env, k === t.length - 1 ? args[i + 1] : part(args[i], t.slice(k + 1))); if (k === t.length - 1) i++; break; }
      if (c === 'l') { if (k === t.length - 1) i++; break; }
    }
  }
  if (!inplace) return;
  for (const x of files) write(env, 'sed-i', x);
  if (!files.length && env.xargs) write(env, 'sed-i', fromPipe());
};
H['cmd-md'] = (args, env, name) => { for (const x of cmdSplit(args, env.mode).pos) write(env, name, x); };
H['cmd-copy'] = (args, env, name) => { const pos = cmdSplit(args, env.mode).pos.filter((x) => x.text !== '+'); write(env, name, pos.length >= 2 ? pos[pos.length - 1] : literal('.')); for (const x of pos.length >= 2 ? pos.slice(0, -1) : pos) copySrc(x); };
H['cmd-move'] = (args, env, name) => {
  const pos = cmdSplit(args, env.mode).pos;
  write(env, name, pos.length >= 2 ? pos[pos.length - 1] : literal('.'));
  for (const x of pos.length >= 2 ? pos.slice(0, -1) : pos) moveSrc(env, name, x);
};
H.xcopy = (args, env, name) => { const pos = cmdSplit(args, env.mode).pos; write(env, name, pos[1] || literal('.')); copySrc(pos[0]); };
H.robocopy = (args, env, name) => {
  const { sw, pos } = cmdSplit(args, env.mode);
  if (sw.some((s) => /^\/(?:mir|purge|move)$/.test(s))) return rdel(env, name);
  if (pos[1]) write(env, name, pos[1]);
  if (sw.includes('/mov') && pos[0]) moveSrc(env, name, pos[0]); else copySrc(pos[0]);
  for (const x of args) { const m = /^\/(?:uni)?log\+?:([\s\S]+)$/i.exec(x.text); if (m) write(env, name, part(x, m[1])); }
};
H['cmd-ren'] = (args, env, name) => { const pos = cmdSplit(args, env.mode).pos; if (!pos[0]) return; moveSrc(env, name, pos[0]); if (pos[1]) write(env, name, joinWords(dirWord(pos[0]), pos[1])); };
H.mklink = (args, env, name) => { for (const x of cmdSplit(args, env.mode).pos.slice(0, 2)) write(env, name, x); };
H['copy-item'] = H['move-item'] = (args, env, name) => {
  const move = canonical(name, 'ps') === 'move-item' || name === 'move-item';
  const b = psBind(args, PS_SPECS[move ? 'move-item' : 'copy-item']);
  const dest = ofKind(b, 'dest');
  for (const x of dest.length ? dest : [literal('.')]) write(env, name, x);
  for (const x of b.loose) write(env, name, x);
  if (move) for (const x of ofKind(b, 'path')) moveSrc(env, name, x);
  else for (const x of ofKind(b, 'path')) copySrc(x);
};
H['rename-item'] = (args, env, name) => {
  const b = psBind(args, PS_SPECS['rename-item']);
  for (const p of ofKind(b, 'path')) { moveSrc(env, name, p); for (const nn of ofKind(b, 'newname')) write(env, name, joinWords(dirWord(p), nn)); }
};
H['new-item'] = H['ps-mkdir'] = (args, env, name) => {
  const b = psBind(args, PS_SPECS['new-item']);
  const paths = ofKind(b, 'path'), names = ofKind(b, 'name');
  const targets = names.length ? (paths.length ? paths : [literal('.')]).flatMap((p) => names.map((nm) => joinWords(p, nm))) : paths;
  for (const x of [...paths, ...names, ...b.loose]) pure(x);
  for (const x of [...targets, ...b.loose]) write(env, name, x);
  if (/symbolic|junction|hard/i.test(ofKind(b, 'type').map((x) => x.text).join(' '))) for (const x of ofKind(b, 'value')) write(env, name, x);
};
for (const k of ['set-content', 'add-content', 'out-file', 'tee-object', 'clear-content']) {
  H[k] = (args, env, name) => { const b = psBind(args, PS_SPECS[k]); for (const x of [...ofKind(b, 'path'), ...b.loose]) { pure(x); write(env, name, x); } };
}
// truncate (GNU): each file it names is cut to the size given (-r or --reference names a file it reads the size from)
H.truncate = (args, env, name) => { const { ops } = posix(args, 'rs', ['reference', 'size'], TRUNCATE_LONGS); for (const x of ops) { pure(x); write(env, name, x); } if (!ops.length && env.xargs) write(env, name, fromPipe()); };
// git writes in the folder it works on: -C, then the work tree that --work-tree, a GIT_WORK_TREE assignment (a bash
// assignment prefix or env's NAME=value) or -c core.worktree=<dir> names (git's own order), else the current folder
// (where a cd, pushd or Set-Location earlier in the command moved), so cd <out> && git commit is judged like git -C
// <out> commit; a --git-dir or GIT_DIR git dir is written too. A git dir with no work tree named (whose config may name
// one), a core.worktree the fence cannot read, and GIT_WORK_TREE, GIT_DIR, GIT_COMMON_DIR, GIT_CONFIG... or
// core.worktree named anywhere else in the call (an export, $env:, set, a config file) leave the folder git works on
// unknown, so a write there is denied; git config that names core.worktree or extensions.worktreeConfig, which moves
// the folder later git commands (and git clean) work on, is refused.
// the variable names in any case (Windows reads them so), not as part of a path or a longer name (src/git_dir.js)
const GIT_TREE_TEXT = /(?:^|[^A-Za-z0-9_./\\-])GIT_(?:WORK_TREE|DIR|COMMON_DIR|CONFIG\w*)(?![A-Za-z0-9_.])|core\.worktree|worktreeconfig/i;
const unknownWord = (text) => ({ ...newWord(false), text, dyn: true });
// the value of a NAME=value word from index k: bash expands a ~ at its start (unquoted) to the home folder
const valueOf = (x, k) => { const v = part(x, x.text.slice(k)); if (/^~(?:[\\/A-Za-z]|$)/.test(v.text) && (x.qAt < 0 || x.qAt > k)) v.home = true; return v; };
// the value of the last NAME=value assignment the command runs with (names compared in any case), or null
function assigned(env, name) {
  let v = null;
  for (const x of env.assigns || []) { const k = x.text.indexOf('='); if (k > 0 && x.text.slice(0, k).replace(/\+$/, '').toUpperCase() === name) v = valueOf(x, k + 1); }
  return v;
}
H.git = (args, env) => {
  let c = null, i = 0, tree = null, dir = null, cfgTree = null, unknown = false, gcCfg = false;
  const targets = [], cfgSpecs = [];
  for (; i < args.length; i++) {
    const a = args[i], t = a.text;
    if (t === '-C') { const v = args[++i]; if (v) c = c ? joinWords(c, v) : v; continue; }
    const m = /^--(git-dir|work-tree)(?:=([\s\S]*))?$/.exec(t);
    if (m) { const v = m[2] !== undefined ? part(a, m[2]) : args[++i]; if (v) { targets.push(v); if (m[1] === 'work-tree') tree = v; else dir = v; } continue; }
    if (t === '-c' || t === '--config-env' || t.startsWith('--config-env=')) {
      // -c core.worktree=<dir> names the work tree; --config-env takes it from a variable, and a key with an
      // expansion in it may be core.worktree: both leave it unknown
      const v = t.startsWith('--config-env=') ? part(a, t.slice(13)) : args[++i];
      const key = v ? v.text.split('=')[0] : '';
      if (v && /^core\.worktree$/i.test(key) && t === '-c' && !v.dyn && v.text.includes('=')) cfgTree = valueOf(v, key.length + 1);
      else if (v && (/core\.worktree/i.test(key) || /[$`%]/.test(key))) unknown = true;
      // a fetch refspec set for this one command (remote.<name>.fetch) maps what fetch and pull bring into the
      // branches; a mirror, or a value from a variable, maps refs the fence cannot read
      if (v && /^remote\.[\s\S]+\.(?:fetch|mirror)$/i.test(key)) cfgSpecs.push(t === '-c' && !v.dyn && /fetch$/i.test(key) && v.text.includes('=') ? valueOf(v, key.length + 1) : null);
      // a gc setting for this one command (gc.pruneExpire and kin) may make a plain gc prune
      if (v && (/^gc\./i.test(key) || /[$`%]/.test(key))) gcCfg = true;
      continue;
    }
    if (t === '--namespace') { i++; continue; }
    if (t.startsWith('-')) continue;
    break;
  }
  const sub = args[i] ? args[i].text.toLowerCase() : '';
  if (args[i] && (args[i].dyn || GIT_OBJECT_READ.has(sub))) for (const x of args.slice(i + 1)) gitObjectReads(env, x);
  if (sub === 'config' && args.slice(i + 1).some((x) => /core\.worktree|worktreeconfig/i.test(x.text)) && !gitReadOnly(sub, args.slice(i + 1))) {
    return refuse(env, 'git-config', 'git config with core.worktree or extensions.worktreeConfig moves the folder later git commands work on (and git clean deletes in), which a run may not change.', ALT_CONTROL);
  }
  // git apply and git am write the files their patch text names (a file, standard input or a mailbox), text the fence
  // does not read: refused, except git apply with --check, --stat, --numstat or --summary and no --apply (they write
  // nothing) and git am --show-current-patch. A word the fence cannot read may be --apply.
  const rest = args.slice(i + 1);
  if (sub === 'apply' && !(rest.some((x) => !x.dyn && APPLY_DRY.has(x.text)) && !rest.some((x) => x.dyn || /^--ap/.test(x.text)))) {
    return refuse(env, 'git-apply', 'git apply writes every file its patch names, and the patch (a file or standard input) is text the fence does not read, so the files it writes cannot be placed.', ALT_PATCH);
  }
  if (sub === 'am' && !rest.some((x) => !x.dyn && /^--show-current-patch(?:=|$)/.test(x.text))) {
    return refuse(env, 'git-am', 'git am writes the files its mailed patches name, text the fence does not read, so the files it writes cannot be placed.', ALT_PATCH);
  }
  if (sub && !args[i].dyn) gitOutputs(env, sub, rest, c);
  if (!sub || gitReadOnly(sub, rest)) return;
  const envTree = assigned(env, 'GIT_WORK_TREE'), envDir = assigned(env, 'GIT_DIR');
  for (const x of [envTree, envDir, cfgTree]) if (x) targets.push(x);
  const work = tree || envTree || cfgTree;   // git's order: the option, then the variable, then the config
  const st = env.st;
  // a git dir with no work tree, a work tree the fence cannot read or one set elsewhere in the call: not known
  const vague = !work && (unknown || !!dir || !!envDir || st.gitText);
  const here = literal(st.base && st.base.path ? st.base.path : '.');
  const folder = vague ? unknownWord('(the work tree GIT_WORK_TREE, GIT_DIR or core.worktree sets)') : work ? (c ? joinWords(c, work) : work) : c || here;
  if (sub === 'clean') gitClean(args.slice(i + 1), env, folder, !vague && !work);
  if (sub === 'worktree') gitWorktree(args.slice(i + 1), env, c);
  if (vague) add(env, { kind: 'write', form: 'git', word: folder, label: 'git with GIT_WORK_TREE, GIT_DIR or core.worktree set' });
  if (c) write(env, 'git', c);
  else if (!work && !vague) add(env, { kind: 'write', form: 'git', word: here, label: 'git in the current folder' });
  for (const x of targets) write(env, 'git', c ? joinWords(c, x) : x);
  if (sub === 'config') gitConfig(env, rest, c, c || here);
  if (sub === 'update-ref' || sub === 'branch' || sub === 'fetch' || sub === 'pull') gitBranchMoves(env, sub, rest, c || here, cfgSpecs);
  gitSharedWrites(env, sub, rest, c || here, gcCfg);
  if (sub === 'init' || sub === 'clone' || sub === 'submodule' || (sub === 'worktree' && args[i + 1] && /^(?:add|move)$/i.test(args[i + 1].text))) st.gitMade = true;
};
// git clean deletes untracked files: with -x or -X (ignored files too) it is refused wherever it runs, and with -d and
// -f together (any order, in a cluster, --force by any prefix) when the folder it works on is outside the worktree,
// cannot be told, or is found by git from a folder (found: no work tree named) with a repository of its own between it
// and the worktree (a .git entry there on disk, or a git init, clone, submodule or worktree add earlier in the call),
// whose config may name a work tree elsewhere. An option word the fence cannot read may be -x. git rm -r stays
// allowed: tracked files come back from git.
function gitClean(rest, env, folder, found) {
  let x = false, d = false, f = false;
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k], t = a.text;
    if (a.dyn) { x = true; break; }
    if (t === '--') break;
    if (t === '-e' || t === '--exclude') { k++; continue; }
    if (t.startsWith('--')) { const n = t.slice(2).split('=')[0].toLowerCase(); if (n && 'force'.startsWith(n)) f = true; continue; }
    if (!/^-[A-Za-z]/.test(t)) continue;
    for (let m = 1; m < t.length; m++) {
      const ch = t[m];
      if (ch === 'x' || ch === 'X') x = true; else if (ch === 'd') d = true; else if (ch === 'f') f = true;
      else if (ch === 'e') { if (m === t.length - 1) k++; break; }
    }
  }
  if (x) return add(env, { kind: 'rdelete', form: 'git-clean', reason: 'git clean with -x or -X deletes ignored files too (builds, caches, local settings), which a run may not do wherever it points.' });
  if (d && f) add(env, { kind: 'clean', form: 'git-clean', word: env.st.gitMade && found ? unknownWord('(a repository made earlier in this call)') : folder, found });
}
// git worktree add <path> and move <worktree> <new path> write a folder: the path gets the path rule, named from the
// folder git works on (-C). git worktree remove (with any number of -f, or none) deletes a whole worktree, untracked
// files included: a recursive delete wherever it points (rm-recursive:git-worktree), and so is a verb the fence cannot
// read.
const APPLY_DRY = new Set(['--check', '--stat', '--numstat', '--summary']);
function gitWorktree(rest, env, c) {
  if (rest[0] && (rest[0].dyn || rest[0].text.toLowerCase() === 'remove')) {
    return add(env, { kind: 'rdelete', form: 'git-worktree', reason: 'git worktree remove deletes a whole worktree folder, untracked files included (with -f changed ones too), which a run may not do to its own worktree or any other.' });
  }
  const op = rest[0] ? rest[0].text.toLowerCase() : null;
  if (op !== 'add' && op !== 'move') return;
  const ops = [];
  for (let k = 1; k < rest.length; k++) {
    const a = rest[k], t = a.text;
    if (!a.dyn && (t === '-b' || t === '-B' || t === '--reason')) { k++; continue; }
    if (!a.dyn && t.startsWith('-') && t.length > 1) continue;
    ops.push(a);
  }
  const target = op === 'add' ? ops[0] : ops[1];
  if (target) write(env, 'git-worktree', c ? joinWords(c, target) : target);
}
// secret-read: git names a file inside a commit, a tree or the index by an object name, <rev>:<path> (HEAD:.env,
// main~2:config/.env), :<path> or :<n>:<path> (the index), and these subcommands print, export or check out what it
// names (git log -L <range>:<path> too). The path after each colon of every word after the subcommand (a subcommand the
// fence cannot read included) is read as a path whose folder is not known, so the secret-name checks judge it. A part
// that starts with a space is text, not a path (git log --grep="fix: x").
const GIT_OBJECT_READ = new Set(['show', 'cat-file', 'diff', 'diff-tree', 'diff-index', 'difftool', 'archive', 'grep', 'ls-tree', 'rev-parse', 'log', 'whatchanged', 'blame', 'annotate', 'unpack-file', 'restore', 'checkout', 'merge-file', 'range-diff']);
function gitObjectReads(env, x) {
  const t = x.text;
  let k = t.indexOf(':');
  for (let n = 0; k >= 0 && n < 16; n++) {
    const p = t.slice(k + 1);
    if (p && !/^\s/.test(p)) readOf(env, part(x, p), null, true);
    k = t.indexOf(':', k + 1);
  }
}
const GIT_READ = new Set(['status', 'log', 'show', 'diff', 'blame', 'annotate', 'grep', 'ls-files', 'ls-tree', 'ls-remote', 'rev-parse', 'rev-list', 'cat-file', 'describe', 'shortlog', 'whatchanged', 'name-rev', 'merge-base', 'for-each-ref', 'show-ref', 'show-branch', 'var', 'version', 'help', 'count-objects', 'fsck', 'check-ignore', 'check-attr', 'check-ref-format', 'verify-commit', 'verify-tag', 'cherry', 'range-diff', 'diff-tree', 'diff-files', 'diff-index', 'reflog', 'get-tar-commit-id']);
function gitReadOnly(sub, rest) {
  if (sub === 'reflog') return !reflogWrites(rest);   // expire, delete and drop write the reflogs
  if (GIT_READ.has(sub)) return true;
  const w = rest.map((x) => x.text);
  if (sub === 'config') { const a = gitConfigAct(rest); return !a.write || a.scope === 'blob'; }   // as git reads it
  if (sub === 'branch' || sub === 'tag') return w.every((t) => /^(?:-l|--list|-a|--all|-r|--remotes|-v|-vv|--verbose|--show-current|--format=.*|--sort=.*)$/.test(t));
  if (sub === 'remote') return !w.length || /^(?:-v|--verbose|show|get-url)$/.test(w[0]);
  if (sub === 'stash' || sub === 'notes') return /^(?:list|show)$/.test(w[0] || '');
  if (sub === 'worktree') return w[0] === 'list';
  return false;
}
// patch writes the files its patch text names (from a file, -i or standard input), text the fence does not read:
// refused as write-outside:patch unless --dry-run or --check (exact words) shows it writes nothing
H.patch = (args, env) => {
  if (args.some((x) => !x.dyn && (x.text === '--dry-run' || x.text === '--check')) && !args.some((x) => x.dyn)) return;
  refuse(env, 'patch', 'patch writes the files its patch text names (from a file, -i or standard input), text the fence does not read, so the files it writes cannot be placed.', ALT_PATCH);
};
// folders
H.cd = (args, env) => cd(env, posix(args).ops[0] || null, true);
H.pushd = (args, env) => { pushBase(env); const w = posix(args).ops[0]; if (w) cd(env, w, false); else setBase(env.st, { path: null, tail: '' }); };
H.popd = H['pop-location'] = (args, env) => popBase(env);
H['cmd-cd'] = (args, env) => cd(env, joined(cmdSplit(args, env.mode).pos), false);
H['cmd-pushd'] = (args, env) => { pushBase(env); cd(env, joined(cmdSplit(args, env.mode).pos), false); };
H['set-location'] = (args, env) => cd(env, ofKind(psBind(args, PS_SPECS['set-location']), 'path')[0] || null, true);
H['push-location'] = (args, env) => { pushBase(env); H['set-location'](args, env); };
// New-PSDrive (ndr, mount): a drive named by one letter can lay over a real drive (C: after Remove-PSDrive C), and one
// named Env, Variable, Function, Alias or Environment can lay a folder over a session drive (Env: after Remove-PSDrive
// Env), which classify lets through as holding no files; so the paths written there later cannot be placed. Those
// names, and a name the fence cannot read (a variable, piped input, splatting), are refused. Any other longer name is
// left alone here: classify refuses every path on such a drive.
H['new-psdrive'] = (args, env, name) => {
  const names = ofKind(psBind(args, PS_SPECS['new-psdrive']), 'name');
  const placed = names.length > 0 && names.every((x) => !x.dyn && !x.glob && /^[A-Za-z][A-Za-z0-9_.-]+$/.test(x.text) && !PS_SESSION.has(x.text.toLowerCase()));
  if (!placed) add(env, { kind: 'unres', form: 'new-psdrive', word: names[0] || null, why: 'drive' });
};
// runners: the command they run is read as a plain call, and their code strings as nested scripts. RUNNERS gives each
// runner's own options: flags (the short ones that take no value), vals (the short ones that take a value: the rest of
// their word or the next word), opt (short ones whose value is optional: only the rest of their word), longs (its long
// options, matched by any unique prefix), longVals (the long ones that take a value: after = or the next word) and pos
// (a test for the word it takes before the command: timeout's duration, chrt's priority; taskset's mask or list is
// always the word before the command, as util-linux reads it, ff,ff and 0-3,8 too)
const RUNNERS = {
  nohup: { longs: ['help', 'version'] }, chronic: { flags: 'ev' }, builtin: {}, unbuffer: { flags: 'p' },
  setsid: { flags: 'cfwhV', longs: ['ctty', 'fork', 'help', 'version', 'wait'] },
  exec: { flags: 'cl', vals: 'a' },
  nice: { flags: '0123456789', vals: 'n', longs: ['adjustment', 'help', 'version'], longVals: ['adjustment'] },
  ionice: { flags: 'thV', vals: 'cnpPu', longs: ['class', 'classdata', 'help', 'ignore', 'pgid', 'pid', 'uid', 'version'], longVals: ['class', 'classdata', 'pgid', 'pid', 'uid'] },
  stdbuf: { vals: 'ioe', longs: ['error', 'help', 'input', 'output', 'version'], longVals: ['error', 'input', 'output'] },
  time: { flags: 'apqvV', vals: 'fo', longs: ['append', 'format', 'help', 'output', 'portability', 'quiet', 'verbose', 'version'], longVals: ['format', 'output'] },
  timeout: { flags: 'fpv', vals: 'sk', longs: ['foreground', 'help', 'kill-after', 'preserve-status', 'signal', 'verbose', 'version'], longVals: ['kill-after', 'signal'], pos: () => true },
  chrt: { flags: 'abdefimoprRvhV', vals: 'DPT', longs: ['all-tasks', 'batch', 'deadline', 'ext', 'fifo', 'help', 'idle', 'max', 'other', 'pid', 'reset-on-fork', 'rr', 'sched-deadline', 'sched-period', 'sched-runtime', 'verbose', 'version'], longVals: ['sched-deadline', 'sched-period', 'sched-runtime'], pos: (t) => /^\s*[+-]?[0-9]+$/.test(t) },
  taskset: { flags: 'acphV', longs: ['all-tasks', 'cpu-list', 'help', 'pid', 'version'], pos: () => true },
  watch: { flags: 'bCcdeghprtwxv', vals: 'nqs', opt: 'd', longs: ['beep', 'chgexit', 'color', 'differences', 'equexit', 'errexit', 'exec', 'help', 'interval', 'no-color', 'no-linewrap', 'no-rerun', 'no-title', 'no-wrap', 'precise', 'shotsdir', 'version'], longVals: ['equexit', 'interval', 'shotsdir'] },
};
// where a runner's command starts: { i, unsure, seen }. -- ends the options; a word the fence cannot read ends them
// too, as it may be an option, a value or the command. unsure is the index of the first word the fence is not sure of
// (-1 for none): a word it cannot read, an option the runner does not list (it may take the next word as its value), a
// short option with an optional value and more letters after it, or a word where pos does not fit; seen holds the
// options met (short letters and long names). A runner with pos skips the word after its options when pos fits it (a
// word the fence cannot read there counts as that word).
function runnerStart(args, spec) {
  const flags = spec.flags || '', vals = spec.vals || '', opt = spec.opt || '', longs = spec.longs || [], longVals = spec.longVals || [], seen = new Set();
  let i = 0, unsure = -1, dynAt = -1;
  const odd = (k) => { if (unsure < 0) unsure = k; };
  for (; i < args.length; i++) {
    const a = args[i], t = a.text;
    if (a.dyn) { odd(i); dynAt = i; break; }
    if (t === '--') { i++; break; }
    if (t.length < 2 || t[0] !== '-') break;
    if (t[1] === '-') {
      const eq = t.indexOf('=');
      const name = longName((eq < 0 ? t.slice(2) : t.slice(2, eq)).toLowerCase(), longs);
      seen.add(name);
      if (!longs.includes(name)) odd(i);
      if (eq < 0 && longVals.includes(name)) i++;
      continue;
    }
    for (let k = 1; k < t.length; k++) {
      const c = t[k];
      seen.add(c);
      if (opt.includes(c)) { if (k < t.length - 1) odd(i); break; }
      if (vals.includes(c)) { if (k === t.length - 1) i++; break; }
      if (!flags.includes(c)) odd(i);
    }
  }
  if (spec.pos && i < args.length) { if (i === dynAt || spec.pos(args[i].text)) i++; else odd(i); }
  return { i, unsure, seen };
}
// reads fn as one more runner in a row; past MAX_RUNNERS the call is refused instead, so a long chain of runners costs
// time in line with its length and never runs the stack out
function inRunner(env, fn) {
  const st = env.st;
  if (st.runners >= MAX_RUNNERS) { add(env, { kind: 'unres', form: 'runners' }); return; }
  st.runners++;
  try { fn(); } finally { st.runners--; }
}
// a runner's command, read from where its options end; after a word the fence is not sure of (runnerStart's unsure),
// when that reading names no command the fence reads, also from the first later word that names one (nice $N rm x is
// rm x when $N is -5, chrt --new x rm y is rm y when --new takes a value). Only
// one of the two readings can name a command, so a chain of runners stays linear. The second reading gets copies of
// the words, so what it marks (a pure write target) is still read: under the first reading the same word may be a
// file (nice $N tee x is cat tee x when $N is cat). A search under a runner marks no pattern at all: a runner is
// outside the one plain shape (plainSearch).
function runRest(args, at, env) {
  inRunner(env, () => {
    const rest = args.slice(at.i);
    run(rest, env);
    if (at.unsure < 0) return;
    const f = firstCommand(rest, env.mode);
    if (f >= 0 && !rest[f].dyn && (env.mode === 'cmd' || H[canonical(cmdName(rest[f].text), env.mode)])) return;
    for (let k = at.unsure + 1; k < args.length; k++) {
      const x = args[k];
      if (!x.dyn && H[canonical(cmdName(x.text), env.mode)]) { run(args.slice(k).map((y) => ({ ...y, src: null })), env); return; }
    }
  });
}
for (const [k, spec] of Object.entries(RUNNERS)) H[k] = (args, env) => runRest(args, runnerStart(args, spec), env);
// watch joins its words by spaces and hands them to sh -c, so they are read as that script: watch rm -rf x is judged
// as rm -rf x, watch "ls; rm -rf x" as both commands, and watch "$CMD" is code the fence cannot read. With -x or
// --exec it runs them as they are: read as a plain call. It runs them again and again, so a stop in them is in a loop.
// After a word the fence is not sure of, as with the other runners, a script whose first command the fence does not
// read is also read from the first later word whose first token names one (watch -Z x rm -rf y and watch -Z x
// "rm -rf y", when -Z takes a value).
const leadOf = (x) => { const m = /^\s*(\S+)/.exec(x.text); return m ? m[1] : ''; };
H.watch = (args, env) => {
  const at = runnerStart(args, RUNNERS.watch);
  env.st.loop++;
  try {
    if (at.seen.has('x') || at.seen.has('exec')) runRest(args, at, env);
    else inRunner(env, () => {
      const script = (from) => nested(env, args.slice(from).map((x) => x.text).join(' '), 'bash', 'watch');
      const known = (x) => !x.dyn && !!H[canonical(cmdName(leadOf(x)), 'bash')];
      if (at.i < args.length) script(at.i);
      if (at.unsure < 0) return;
      const f = firstCommand(args.slice(at.i), 'bash');
      if (f >= 0 && known(args[at.i + f])) return;
      for (let k = at.unsure + 1; k < args.length; k++) if (known(args[k])) { script(k); return; }
    });
  } finally { env.st.loop--; }
};
H.sudo = H.doas = (args, env) => { const i = skipOpts(args, 'ugCDhprtUT'); const d = args.slice(0, i).findIndex((x) => x.text === '-D'); inBase(env, d >= 0 ? args[d + 1] || true : false, () => run(args.slice(i), env), args.slice(i)); };
H.command = (args, env) => { if (!args.some((x) => x.text === '-v' || x.text === '-V')) run(args.slice(skipOpts(args, '')), env); };
H.busybox = H.call = (args, env) => run(args, env);
H['cmd-start'] = (args, env) => { let i = 0; while (i < args.length && ((!args[i].quoted && SWITCH_RE.test(args[i].text)) || (i === 0 && args[i].quoted))) i++; run(args.slice(i), env); };
// env: its options come first and end at the first word that is not one (getopt stops there): - alone is -i; -i, -0
// and -v take no value; -u, -C, -S and -a take the rest of their word or the next word, in a cluster too (env -iu X);
// long options go by any prefix that names one (--argv0, --chdir, --split-string and --unset take a value). Then every
// word with an = in it sets a variable (env takes any name, so env 'a b=c' and env X[0]=y run what follows), and the
// first word without one is the command, read as a runner reads it (a word the fence cannot read there may be an
// assignment, so the command is also read from the first later word that names one, as it is after an option env
// does not list). -S splits its text into words that stand where it stood: read as a script, and again as env's own
// words with the rest after them.
const ENV_LONGS = ['argv0', 'block-signal', 'chdir', 'debug', 'default-signal', 'help', 'ignore-environment', 'ignore-signal', 'list-signal-handling', 'null', 'split-string', 'unset', 'version'];
const ENV_VALS = ['argv0', 'chdir', 'split-string', 'unset'];
H.env = (args, env) => {
  let i = 0, moved = false, split = null, odd = false;
  while (i < args.length && split === null) {
    const a = args[i], t = a.text;
    // --chdir= (by any prefix) or -C with a value the fence cannot read: the command runs in a folder placed by the
    // value's literal end (a cd the fence cannot place)
    const dc = a.dyn ? /^-(?:-([a-z]{1,5})=|[i0v]{0,8}C)/.exec(t) : null;
    if (dc && (!dc[1] || longName(dc[1], ENV_LONGS) === 'chdir')) { moved = part(a, t.slice(dc[0].length)); odd = true; i++; continue; }
    if (a.dyn || !t.startsWith('-')) break;
    i++;
    if (t === '--') break;
    if (t === '-') continue;   // - alone is -i
    if (t[1] === '-') {
      const eq = t.indexOf('=');
      const name = longName((eq < 0 ? t.slice(2) : t.slice(2, eq)).toLowerCase(), ENV_LONGS);
      if (!ENV_LONGS.includes(name)) odd = true;
      if (!ENV_VALS.includes(name)) continue;
      const v = eq >= 0 ? part(a, t.slice(eq + 1)) : args[i++];
      if (name === 'chdir') moved = v || true; else if (name === 'split-string') split = v || literal('');
      continue;
    }
    for (let k = 1; k < t.length; k++) {
      const c = t[k];
      if (!'i0vuCSa'.includes(c)) odd = true;
      if (!'uCSa'.includes(c)) continue;
      const v = k < t.length - 1 ? part(a, t.slice(k + 1)) : args[i++];
      if (c === 'C') moved = v || true; else if (c === 'S') split = v || literal('');
      break;
    }
  }
  if (split !== null) {
    const rest = args.slice(i);
    inBase(env, moved, () => nested(env, [split.text, ...rest.map((x) => x.text)].join(' '), env.mode, 'env'));
    if (!split.dyn) {
      const u = unitsOf(tokenize(split.text, 'bash').toks, 'bash')[0];
      if (u && u.words.length) inRunner(env, () => inBase(env, moved, () => H.env([...u.words, ...rest], env)));
    }
    return;
  }
  // env's own NAME=value words set the command's environment (git reads GIT_WORK_TREE and GIT_DIR from them); a word
  // the fence cannot read counts when its = comes before anything it cannot read
  const sets = [];
  while (i < args.length && (args[i].dyn ? /^[^$`]*=/.test(args[i].text) : args[i].text.includes('='))) sets.push(args[i++]);
  const inner = sets.length ? { ...env, assigns: [...(env.assigns || []), ...sets] } : env;
  const at = { i, unsure: i < args.length && (odd || args[i].dyn) ? i : -1 };
  inBase(env, moved, () => runRest(args, at, inner), args.slice(i));
};
H.xargs = (args, env) => {
  let i = 0, repl = null;
  while (i < args.length && args[i].text.length > 1 && args[i].text.startsWith('-')) {
    const t = args[i].text;
    if (t === '--') { i++; break; }
    if (/^-[ILnPsdEa]$/.test(t)) { if (t === '-I' && args[i + 1]) repl = args[i + 1].text; i += 2; continue; }
    if (/^--(?:max-args|max-lines|max-procs|delimiter|arg-file|eof|process-slot-var)$/.test(t)) { i += 2; continue; }
    if (t.startsWith('-I')) repl = t.slice(2);
    else if (t.startsWith('-i')) repl = t.slice(2) || '{}';
    else if (/^--replace(?:=|$)/.test(t)) repl = t.includes('=') ? t.slice(t.indexOf('=') + 1) : '{}';
    i++;
  }
  const inner = args.slice(i).map((x) => (repl && x.text.includes(repl) ? { ...x, dyn: true } : x));
  run(inner, { ...env, xargs: true });
};
H.eval = (args, env) => nested(env, args.map((x) => x.text).join(' '), 'bash', 'eval');
// code piped in from something the fence cannot read (cat of a file, a variable, another program) is opaque
const stdinCode = (env, form, mode) => {
  if (env.stdinUnknown) add(env, { kind: 'unres', form, why: 'opaque' });
  for (const s of env.stdin) nested(env, s, mode, form);
};
// bash and sh read their options up to the script: -c (alone or in a cluster such as -ec) makes the first word after
// the options the code, -s reads the code from stdin, -o, -O, +o and +O (also in a cluster such as -euo) take a value
// as --rcfile and --init-file do, and -- or - ends the options. An option word the fence cannot read could be -c, so
// then every later literal word is read as code.
const SHELL_NAMES = ['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash', 'mksh'];
for (const s of SHELL_NAMES) {
  H[s] = (args, env) => {
    let wantC = false, wantS = false, i = 0;
    for (; i < args.length; i++) {
      const a = args[i], t = a.text;
      if (a.dyn && !wantC) { downloadRun(env, s, a); for (const x of args.slice(i + 1)) if (!x.dyn) nested(env, x.text, 'bash', s); return; }
      if (t === '--' || t === '-') { i++; break; }
      if (/^--./.test(t)) { if (t === '--rcfile' || t === '--init-file') i++; continue; }
      if (/^[-+][A-Za-z]+$/.test(t)) {
        if (t[0] === '-' && t.includes('c')) wantC = true;
        if (t[0] === '-' && t.includes('s')) wantS = true;
        i += (t.match(/o/gi) || []).length;
        continue;
      }
      break;
    }
    if (wantC) { if (args[i]) nested(env, args[i].text, 'bash', s); return; }
    // a script file (downloadRun), or one that names standard input (bash /dev/stdin <<< "$(curl x)")
    if (i < args.length && !wantS && !stdinFile(args[i])) { downloadRun(env, s, args[i]); return; }
    stdinCode(env, s, 'bash');
  };
}
// a download run as code: a shell or source given a process substitution that downloads (bash <(curl x), . <(wget -O-
// x)) is refused (fail closed); a download piped into a shell or Invoke-Expression is code from a pipe, refused above
const DOWNLOAD_RE = /(?:^|[\s;&|(`'"{])(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer|bitsadmin|aria2c|http|xh)(?:\.exe)?(?=$|[\s;&|)`'"}])|\bdownload(?:string|file|data)\b|\bnet\.webclient\b/i;
const downloads = (x) => !!x && !!x.subs && x.subs.some((s) => typeof s === 'string' && DOWNLOAD_RE.test(s));
function downloadRun(env, form, x) {
  if (x && (x.psub || x.dyn) && downloads(x)) refuse(env, form, `${label(form)} would run code it downloads, which a run may not do: download the file, read it, then run the commands it holds.`, ALT_OPAQUE);
}
// source and . run a file as code in the shell itself; /dev/stdin, /dev/fd/0 and /proc/<self or pid>/fd/0 name its
// standard input, so the code is what a here-string, heredoc, < redirect or pipe feeds it, read as a shell's piped code
// is (opaque when the fence cannot know it: source /dev/stdin <<< "$(curl x)")
const stdinFile = (x) => !!x && !x.dyn && /^\/(?:dev\/stdin|dev\/fd\/0|proc\/(?:self|\d+)\/fd\/0)$/.test(x.text);
H.source = H['.'] = (args, env, name) => {
  if (env.mode !== 'bash') return;
  const form = name === '.' ? 'source' : name;
  if (stdinFile(args[0])) return stdinCode(env, form, 'bash');
  downloadRun(env, form, args[0]);
};
// cmd's own switches come before /c, /k or /r (also inside a cluster such as /d/c); the rest of the line is the code.
// A switch word the fence cannot read could be /c, so then the later words are read as code.
H.cmd = (args, env) => {
  for (let i = 0; i < args.length; i++) {
    const a = args[i], t = a.text;
    if (a.dyn) { const rest = args.slice(i + 1); if (rest.length) nested(env, cmdWords(rest), 'cmd', 'cmd'); return; }
    const k = t.startsWith('/') ? t.search(/\/[ckr]/i) : -1;
    if (k >= 0) {
      const glued = t.slice(k + 2);
      const words = glued ? [part(a, glued), ...args.slice(i + 1)] : args.slice(i + 1);
      if (words.length) nested(env, cmdWords(words), 'cmd', 'cmd');
      return;
    }
    if (!/^(?:\/[^/]*)+$/.test(t)) break;
  }
  stdinCode(env, 'cmd', 'cmd');
};
// powershell.exe parses its own arguments, so a quoted "-Command" is still the parameter, and it reads an en dash, em
// dash or horizontal bar as a hyphen there too
const PSEXE_PARAM = new RegExp(`^[-/${PS_DASHES}]([A-Za-z]+)(?::([\\s\\S]*))?$`);
H.powershell = H.pwsh = (args, env, name) => {
  const form = name === 'pwsh' ? 'pwsh' : 'powershell';
  let moved = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const m = !a.dyn && PSEXE_PARAM.exec(a.text);
    if (!m) return inBase(env, moved, () => nested(env, psWords(args.slice(i)), 'ps', form));
    const p = psExeName(m[1].toLowerCase());
    if (p === 'command' || p === 'commandwithargs') {
      const rest = m[2] ? [part(a, m[2]), ...args.slice(i + 1)] : args.slice(i + 1);
      if (rest.length === 1 && rest[0].text === '-') break;
      return inBase(env, moved, () => { if (rest.length) nested(env, psWords(rest), 'ps', form); });
    }
    if (p === 'encodedcommand') return inBase(env, moved, () => decodePs(env, m[2] ? part(a, m[2]) : args[i + 1], form));
    if (p === 'file') return;
    if (PSEXE_VALUE.includes(p)) { if (p === 'workingdirectory') moved = (m[2] ? part(a, m[2]) : args[i + 1]) || true; if (!m[2]) i++; }
  }
  inBase(env, moved, () => stdinCode(env, form, 'ps'));
};
// -EncodedCommand (any prefix PowerShell takes: -e, -ec, -en, -enc, ... and / or a dash for the hyphen) is refused
// whatever it holds (fail closed); what it decodes to is still read, so a recursive delete in it keeps its own rule
function decodePs(env, v, form) {
  const t = v ? v.text.replace(/\s+/g, '') : '';
  const text = v && !v.dyn && /^[A-Za-z0-9+/]{4,}={0,2}$/.test(t) ? Buffer.from(t, 'base64').toString('utf16le') : '';
  if (!text || /[\u0000-\u0008\u000e-\u001f\ufffd]/.test(text)) return add(env, { kind: 'unres', form: 'encoded' });
  refuse(env, 'encoded', `${label(form)} -EncodedCommand runs encoded code, which a run may not use whatever it holds.`, ALT_OPAQUE);
  nested(env, text, 'ps', form);
}
H.wsl = (args, env) => {
  let i = 0, moved = false;
  for (; i < args.length; i++) {
    const t = args[i].text;
    if (/^(?:-d|--distribution|-u|--user|--shell-type)$/.test(t)) { i++; continue; }
    if (t === '--cd') { moved = true; i++; continue; }
    if (t === '-e' || t === '--exec' || t === '--') { i++; break; }
    if (!t.startsWith('-')) break;
  }
  const rest = args.slice(i);
  inBase(env, moved, () => { if (rest.length) run(rest, { ...env, mode: 'bash', depth: env.depth + 1, code: 'wsl' }); else stdinCode(env, 'wsl', 'bash'); });
};
// Invoke-Expression (iex) runs a string as code: refused with any argument or input (fail closed); the code it is
// handed is still read, so a recursive delete in it keeps its own rule
H['invoke-expression'] = (args, env) => {
  const b = psBind(args, PS_SPECS['invoke-expression']);
  const code = [...ofKind(b, 'command'), ...b.loose];
  if (code.length) {
    refuse(env, 'invoke-expression', 'Invoke-Expression runs a string as code, which a run may not do whatever the string holds.', ALT_OPAQUE);
    for (const x of code) nested(env, x.text, 'ps', 'invoke-expression');
    return;
  }
  if (!env.stdinUnknown) refuse(env, 'invoke-expression', 'Invoke-Expression runs its input as code, which a run may not do whatever the input holds.', ALT_OPAQUE);
  stdinCode(env, 'invoke-expression', 'ps');
};
H['start-process'] = (args, env) => {
  const b = psBind(args, PS_SPECS['start-process']);
  for (const x of ofKind(b, 'out')) write(env, 'start-process', x);
  const file = ofKind(b, 'path')[0];
  if (!file) return;
  const list = ofKind(b, 'args');
  if (file.dyn || list.some((x) => x.dyn)) return add(env, { kind: 'unres', form: 'start-process', why: 'opaque' });
  // Start-Process runs a program, never an alias: sc there is sc.exe (a service verb stops a service), whatever the
  // -ArgumentList form (one string, an array), -FilePath or -Verb RunAs
  if (cmdName(file.text) === 'sc') return H['sc-exe'](list.flatMap((x) => x.text.split(/[\s,]+/).filter(Boolean).map((t) => part(x, t))), env, 'sc');
  const text = [/\s/.test(file.text) ? `'${file.text}'` : file.text, ...list.map((x) => x.text)].join(' ');
  inBase(env, ofKind(b, 'wd')[0] || false, () => nested(env, text, 'ps', 'start-process'));
};
H.node = H.nodejs = H.bun = (args, env) => {
  for (let i = 0; i < args.length; i++) {
    const t = args[i].text;
    const m = /^(?:-e|-p|-pe|-ep|--eval|--print)(?:=([\s\S]*))?$/.exec(t);
    if (m) return evalCode(env, 'js', m[1] !== undefined ? m[1] : args[i + 1] ? args[i + 1].text : '', 'node');
    if (/^(?:-r|--require|--import|-C|--conditions|--loader|--experimental-loader)$/.test(t)) { i++; continue; }
    if (t === '-') break;
    if (!t.startsWith('-')) { partwiseScript(env, args[i], args.slice(i + 1)); return; }
  }
  // under xargs with no script word, the script and its words come from the pipe (echo bin/partwise.mjs resume |
  // xargs node)
  if (env.xargs) H.partwise([], env);
  for (const s of env.stdin) evalCode(env, 'js', s, 'node');
};
// tar: the mode is the first of x, c, r, u, A, t and d (in the first word, old style without a dash, or in any option
// cluster or long option); with none it may be any. -C or --directory names a folder: an extract writes there (and
// in the current folder with none), and a create, append or update reads its members from there. -f or --file names
// the archive, which a create, append or update writes. -P (--absolute-names) with an extract writes the archive's own
// paths, and options that run a command (--to-command, --checkpoint-action, --info-script, --new-volume-script,
// --rsh-command, --use-compress-program, -F, -I) run code the fence cannot read: both are refused.
const TAR_VALS = 'bCfFgHIKLNTVX';
const TAR_LONG_VALS = ['directory', 'file', 'files-from', 'exclude-from', 'exclude', 'transform', 'xform', 'use-compress-program', 'to-command', 'checkpoint-action', 'info-script', 'new-volume-script', 'rsh-command', 'index-file', 'newer', 'after-date', 'label', 'format', 'blocking-factor', 'tape-length', 'owner', 'group', 'mode', 'mtime', 'suffix', 'starting-file', 'volno-file', 'record-size', 'strip-components', 'one-top-level'];
const TAR_CODE = new Set(['to-command', 'checkpoint-action', 'info-script', 'new-volume-script', 'rsh-command', 'use-compress-program', 'F', 'I']);
const TAR_MODES = { x: 'x', extract: 'x', get: 'x', c: 'c', create: 'c', r: 'c', append: 'c', u: 'c', update: 'c', A: 'c', catenate: 'c', concatenate: 'c', delete: 'c', t: 't', list: 't', d: 't', diff: 't', compare: 't' };
H.tar = H.bsdtar = H.gtar = (args, env, name) => {
  const opts = [], members = [];
  let mode = null, abs = false, code = false;
  const opt = (n, w) => { if (TAR_MODES[n] && !mode) mode = TAR_MODES[n]; if (n === 'P' || n === 'absolute-names') abs = true; if (TAR_CODE.has(n)) code = true; opts.push({ n, w }); };
  let i = 0;
  const first = args[0];
  if (first && !first.dyn && /^[A-Za-z]+$/.test(first.text)) {   // old style: tar xvf a.tar, each value from the next words
    i = 1;
    for (const ch of first.text) opt(ch, TAR_VALS.includes(ch) ? args[i++] || null : null);
  }
  for (; i < args.length; i++) {
    const a = args[i], t = a.text;
    if (a.dyn || t === '-' || !t.startsWith('-')) { members.push({ w: a, dir: opts.filter((o) => o.n === 'C' || o.n === 'directory').pop() || null }); continue; }
    if (t === '--') { for (const x of args.slice(i + 1)) members.push({ w: x, dir: opts.filter((o) => o.n === 'C' || o.n === 'directory').pop() || null }); break; }
    if (t.startsWith('--')) {
      const eq = t.indexOf('='), n = (eq < 0 ? t.slice(2) : t.slice(2, eq)).toLowerCase();
      opt(n, eq >= 0 ? part(a, t.slice(eq + 1)) : TAR_LONG_VALS.includes(n) ? args[++i] || null : null);
      continue;
    }
    for (let k = 1; k < t.length; k++) {
      const ch = t[k];
      if (TAR_VALS.includes(ch)) { opt(ch, k < t.length - 1 ? part(a, t.slice(k + 1)) : args[++i] || null); break; }
      opt(ch, null);
    }
  }
  if (code) return refuse(env, name, `${name} is given an option that runs a command, which the fence cannot read.`, ALT_OPAQUE);
  const dirs = opts.filter((o) => o.n === 'C' || o.n === 'directory');
  const extract = mode === 'x' || mode === null, create = mode === 'c' || mode === null;
  if (extract && abs) return refuse(env, name, `${name} -P would extract the archive's own absolute paths, which the fence cannot read.`, ALT_UNRESOLVED);
  if (extract) { for (const o of dirs) write(env, name, o.w || fromPipe()); if (!dirs.length) write(env, name, literal('.')); }
  if (create) {
    for (const o of opts) if ((o.n === 'f' || o.n === 'file') && o.w && o.w.text !== '-') write(env, name, o.w);
    for (const m of members) readOf(env, m.w, m.dir && m.dir.w ? baseFor(env, m.dir.w) : null, false, true);
  }
};
// curl: -o and --output (a file; - is standard output, joined to --output-dir), -O, --remote-name and
// --remote-name-all (a file named from the URL in --output-dir, else the current folder), -D or --dump-header, -c or
// --cookie-jar, --trace, --trace-ascii, --stderr, --etag-save, --libcurl, --hsts and --alt-svc write files: each gets
// the path rule; -K or --config reads its options from a file the fence cannot read: refused. In PowerShell curl and
// wget may be Invoke-WebRequest's aliases (Windows PowerShell), so they are read that way too.
const CURL_VALS = 'AbcCdDeEFHKmoPQrtTuUwxXyYz';
const CURL_FILES = ['dump-header', 'cookie-jar', 'trace', 'trace-ascii', 'stderr', 'etag-save', 'libcurl', 'hsts', 'alt-svc'];
H.curl = (args, env, name) => {
  if (env.mode === 'ps') webRequest(args, env, name);
  let dir = null, remote = false;
  const outs = [], files = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i], t = a.text;
    if (a.dyn || t.length < 2 || t[0] !== '-') continue;
    if (t.startsWith('--')) {
      const eq = t.indexOf('='), n = (eq < 0 ? t.slice(2) : t.slice(2, eq)).toLowerCase();
      const val = () => (eq >= 0 ? part(a, t.slice(eq + 1)) : args[++i] || null);
      if (n === 'config') return refuse(env, 'curl', 'curl --config reads its options from a file the fence cannot read, so what it writes cannot be checked.', ALT_UNRESOLVED);
      if (n === 'output') outs.push(val());
      else if (n === 'output-dir') dir = val();
      else if (n === 'remote-name' || n === 'remote-name-all') remote = true;
      else if (CURL_FILES.includes(n)) files.push(val());
      continue;
    }
    for (let k = 1; k < t.length; k++) {
      const ch = t[k];
      if (ch === 'O') { remote = true; continue; }
      if (!CURL_VALS.includes(ch)) continue;
      const v = k < t.length - 1 ? part(a, t.slice(k + 1)) : args[++i] || null;
      if (ch === 'K') return refuse(env, 'curl', 'curl -K reads its options from a file the fence cannot read, so what it writes cannot be checked.', ALT_UNRESOLVED);
      if (ch === 'o') outs.push(v); else if (ch === 'D' || ch === 'c') files.push(v);
      break;
    }
  }
  for (const w of outs) if (w && w.text !== '-') write(env, 'curl', dir ? joinWords(dir, w) : w);
  for (const w of files) if (w && w.text !== '-') write(env, 'curl', w);
  if (remote) write(env, 'curl', dir || literal('.'));
};
// wget: -O or --output-document (a file; - is standard output), else the folder of -P or --directory-prefix or the
// current folder, and -o, --output-file, -a and --append-output (logs) get the path rule; -e, --execute and --config
// run settings the fence cannot read: refused
const WGET_VALS = 'aABDeiIlnoOPQRtTUwXY';
H.wget = (args, env, name) => {
  if (env.mode === 'ps') webRequest(args, env, name);
  let doc = null, dir = null;
  const logs = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i], t = a.text;
    if (a.dyn || t.length < 2 || t[0] !== '-') continue;
    if (t.startsWith('--')) {
      const eq = t.indexOf('='), n = (eq < 0 ? t.slice(2) : t.slice(2, eq)).toLowerCase();
      const val = () => (eq >= 0 ? part(a, t.slice(eq + 1)) : args[++i] || null);
      if (n === 'execute' || n === 'config') return refuse(env, 'wget', `wget --${n} runs settings the fence cannot read, so what it writes cannot be checked.`, ALT_UNRESOLVED);
      if (n === 'output-document') doc = val();
      else if (n === 'directory-prefix') dir = val();
      else if (n === 'output-file' || n === 'append-output') logs.push(val());
      continue;
    }
    for (let k = 1; k < t.length; k++) {
      const ch = t[k];
      if (!WGET_VALS.includes(ch)) continue;
      const v = k < t.length - 1 ? part(a, t.slice(k + 1)) : args[++i] || null;
      if (ch === 'e') return refuse(env, 'wget', 'wget -e runs settings the fence cannot read, so what it writes cannot be checked.', ALT_UNRESOLVED);
      if (ch === 'O') doc = v; else if (ch === 'P') dir = v; else if (ch === 'o' || ch === 'a') logs.push(v);
      break;
    }
  }
  if (doc) { if (doc.text !== '-') write(env, 'wget', doc); } else write(env, 'wget', dir || literal('.'));
  for (const w of logs) if (w) write(env, 'wget', w);
};
// Invoke-WebRequest and Invoke-RestMethod (iwr, irm): -OutFile by any prefix (-o, -out, ...) gets the path rule
function webRequest(args, env, name) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const m = !a.dyn && a.qAt !== 0 && /^-(o|ou|out|outf|outfi|outfil|outfile)(?::([\s\S]*))?$/i.exec(a.text);
    if (!m) continue;
    const v = m[2] !== undefined ? part(a, m[2]) : args[++i];
    write(env, name, v || fromPipe());
  }
}
H['invoke-webrequest'] = H['invoke-restmethod'] = H.iwr = H.irm = (args, env, name) => webRequest(args, env, name);
// Expand-Archive writes into -DestinationPath (the current folder without one); Compress-Archive writes its
// -DestinationPath and reads each -Path whole, as tar reads its members
PS_SPECS['expand-archive'] = { slots: ['src', 'dest'], names: { path: 'src', literalpath: 'src', destinationpath: 'dest' }, sw: ['force', 'passthru'] };
PS_SPECS['compress-archive'] = { slots: ['src', 'dest'], names: { path: 'src', literalpath: 'src', destinationpath: 'dest', compressionlevel: 'v' }, sw: ['force', 'passthru', 'update'] };
H['expand-archive'] = (args, env, name) => {
  const b = psBind(args, PS_SPECS['expand-archive']);
  const d = ofKind(b, 'dest');
  for (const x of [...(d.length ? d : [literal('.')]), ...b.loose]) write(env, 'expand-archive', x);
};
H['compress-archive'] = (args, env) => {
  const b = psBind(args, PS_SPECS['compress-archive']);
  for (const x of [...ofKind(b, 'dest'), ...b.loose]) write(env, 'compress-archive', x);
  for (const x of ofKind(b, 'src')) readOf(env, x, null, false, true);
};
// the folder a later word is named from after a cd to word (as cd sets it), without moving the command's own folder
function baseFor(env, word) {
  const st = env.st, saved = st.base, visited = st.visited, vfull = st.vfull;
  try { cd(env, word, false); return st.base; } finally { st.base = saved; st.visited = visited; st.vfull = vfull; }
}
// the registry and the user environment lie outside every root: reg add, delete, import, copy, restore, load and
// unload (and a verb the fence cannot read) and setx are refused outright; reg save and export write a file, which
// gets the path rule, and reg query and compare only read
H.reg = (args, env) => {
  const v = verbOf(args);
  if (v === null || /^(?:add|delete|import|copy|restore|load|unload)$/.test(v)) return refuse(env, 'reg', `reg ${v || 'with a verb the fence cannot read'} changes the Windows registry, which lies outside this run's worktree and outputs folder.`, ALT_WRITE);
  if (v === 'save' || v === 'export') { const ops = cmdSplit(args, env.mode).pos; if (ops[2]) write(env, 'reg', ops[2]); }
};
H.setx = (args, env) => refuse(env, 'setx', "setx writes the user or machine environment, which lies outside this run's worktree and outputs folder.", ALT_WRITE);
// Launchers outside the run tree: a program the Task Scheduler, at or WMI starts sits outside this run's process tree,
// so the tree cleanup never stops it and the peer proof cannot tell it from you. In the family of setx and the
// registry writers they are refused whatever they name: schtasks /create and /change (a dash for the slash, any case,
// and a word the fence cannot read, which may be either) and at with any word but its list and help forms
// (write-outside:scheduled-task); Register-ScheduledTask and Set-ScheduledTask whatever their parameters
// (scheduled-task); wmic process (or path win32_process) call create, and Win32_Process's Create method through CIM
// or WMI in any shell: Invoke-CimMethod, Invoke-WmiMethod, [wmiclass], Get-WmiObject, read in the call's text with the
// joins of quoted literals made whole as regTexts reads them (write-outside:process-create, procCreate).
const ALT_LAUNCH = "Run the program as a command of this run, in the foreground or as a background job this run waits for, so it stays inside the run's process tree; name any scheduled job you need in the handoff.";
const LAUNCH_WHY = "and that program would run outside this run's process tree, where the tree cleanup never stops it and the peer proof cannot tell it from the user";
H.schtasks = (args, env) => {
  const v = args.find((x) => x.dyn || /^(?:\/{1,2}|-)(?:create|change)$/i.test(x.text));
  if (v) refuse(env, 'scheduled-task', `schtasks ${v.dyn ? 'with a switch the fence cannot read' : v.text.toLowerCase().replace(/^(?:-|\/\/)/, '/')} makes or changes a Task Scheduler task that starts a program later, ${LAUNCH_WHY}.`, ALT_LAUNCH);
};
const AT_READS = /^(?:-l|-V|--help|--version|\/{1,2}\?)$/i;
H.at = (args, env) => {
  if (args.some((x) => x.dyn || !AT_READS.test(x.text))) refuse(env, 'scheduled-task', `at schedules a command to start later, ${LAUNCH_WHY}.`, ALT_LAUNCH);
};
H['register-scheduledtask'] = H['set-scheduledtask'] = (args, env, name) => refuse(env, 'scheduled-task', `${/^set/i.test(name) ? 'Set-ScheduledTask changes' : 'Register-ScheduledTask makes'} a Task Scheduler task that starts a program later, ${LAUNCH_WHY}.`, ALT_LAUNCH);
const PROC_CLASS = /\bWin32_Process\b/i, PROC_CREATE = /\bCreate\b/i;
function procCreate(env, src) {
  if (typeof src !== 'string' || !/process/i.test(src)) return;
  const texts = regTexts(src);
  if (texts.some((t) => PROC_CLASS.test(t)) && texts.some((t) => PROC_CREATE.test(t))) refuse(env, 'process-create', `Win32_Process's Create method (through CIM or WMI) starts a program, ${LAUNCH_WHY}.`, ALT_LAUNCH);
}
// PowerShell's [IO.File] calls ([System.IO.File]::WriteAllText, ...) and StreamWriter (New-Object IO.StreamWriter,
// [IO.StreamWriter]::new) write the files their arguments name: each absolute path literal in the call's arguments, up
// to the end of its statement, is a write target (codeWrites, write-outside:dotnet-file)
const DOTNET_FILE = /\[\s*(?:System\s*\.\s*)?IO\s*\.\s*File\s*\]\s*::\s*\w+|\[\s*(?:System\s*\.\s*)?IO\s*\.\s*StreamWriter\s*\]\s*::\s*new|New-Object\s+(?:-TypeName\s+)?['"]?(?:System\.)?IO\.StreamWriter\b/gi;
function dotnetWrites(env, src) {
  if (typeof src !== 'string' || !/IO\s*\.\s*(?:File|StreamWriter)\b/i.test(src)) return;
  for (const m of src.matchAll(DOTNET_FILE)) {
    let depth = 0, q = null, end = src.length;
    for (let i = m.index + m[0].length; i < src.length; i++) {
      const c = src[i];
      if (q) { if (c === q && src[i + 1] === q && q === "'") i++; else if (c === q) q = null; else if (c === '`' && q === '"') i++; continue; }
      if (c === "'" || c === '"') { q = c; continue; }
      if (c === '(') depth++;
      else if (c === ')') { if (--depth < 0) { end = i; break; } if (depth === 0) { end = i + 1; break; } }
      else if (depth === 0 && /[;|\n}]/.test(c)) { end = i; break; }
    }
    codeWrites(env, src.slice(m.index + m[0].length, end), 'dotnet-file', /StreamWriter/i.test(m[0]) ? 'StreamWriter' : '[IO.File]');
  }
}
// regedit (regedit.exe, and regedt32, which starts it) imports the .reg files it is given into the registry,
// silently with /s, so it is refused whatever its words, as reg import is (reg query reads a key, reg export saves one)
H.regedit = H.regedt32 = (args, env) => refuse(env, 'reg', "regedit imports .reg files into the Windows registry (silently with /s), which lies outside this run's worktree and outputs folder.", ALT_WRITE);
// regini (regini.exe) applies the registry changes its script file holds, as regedit /s imports a .reg
// file, so it is refused whatever its words
H.regini = (args, env) => refuse(env, 'reg', "regini applies the registry changes in the script file it is given to the Windows registry, as regedit /s imports a .reg file, which lies outside this run's worktree and outputs folder.", ALT_WRITE);
// PowerShell's item-property cmdlets (Set-, New-, Remove-, Clear-, Rename-, Copy- and Move-ItemProperty; sp, rp, clp,
// rnp, cpp and mp) and Set-Item and Clear-Item (si, cli) write the Windows registry when their path is a registry
// key, so they are refused there as reg add is: a path (positional, -Path, -LiteralPath, -PSPath, -Destination, or an
// unknown parameter's value) that names the registry (HKCU:, HKLM:, any HK*: drive, Registry::, a HKEY_ name), and a
// path the fence cannot place (a variable, a ( ) group, splatted parameters, piped input or -InputObject, a relative
// name after a cd it cannot place) in a call that names the registry anywhere (Set-Location HKCU:\x, $k = 'HKLM:\x',
// Get-Item HKCU:\x | Set-ItemProperty, [Microsoft.Win32.Registry]; regNamed). On a file they set its attributes or
// times, and the target fence judges what they name as for any command that is no reader; on env:, variable:,
// function: and alias: Set-Item and Clear-Item write no file (the swap and redefinition checks read them).
const REG_RE = /^(?:[A-Za-z0-9_.]{1,64}[\\/])?registry::|^HK[A-Za-z_]{0,24}:|^HKEY_/i;
const REG_TEXT = /(?:^|[^A-Za-z0-9_])(?:HK[A-Za-z_]{0,24}:|HKEY_[A-Za-z]|registry::)/i;
// the texts the registry checks read: as written, with the quotes and escapes taken off, and with the joins of
// quoted literals made whole ('HK' + 'CU:\x', -join ('HK', 'CU:\x'), '{0}{1}' -f 'HK', 'CU:\x', "HK$('CU'):\x", and
// 'Set' + 'Value' for a method), so a key or a method name the call joins from literals reads as itself.
const LIT_JOIN = /(['"])[\s`]{0,16}[+,][\s`]{0,16}(['"])/g;
const LIT_SUB = /\$\(\s{0,8}(['"])([^'"$`\r\n]{0,256})\1\s{0,8}\)/g;
function regTexts(src) {
  const flat = src.replace(UNQUOTE, ''), joined = src.replace(LIT_SUB, '$2').replace(LIT_JOIN, '').replace(UNQUOTE, '');
  return joined === flat ? [src, flat] : [src, flat, joined];
}
// the call names the registry: a registry key (REG_TEXT) or a .NET registry type (Microsoft.Win32.Registry,
// RegistryKey, [Registry] after using namespace Microsoft.Win32)
const REG_NET = /Win32\s{0,8}\.\s{0,8}Registry|\[\s{0,8}Registry(?:Key)?\s{0,8}\]|\bRegistryKey\b/i;
const regNamed = (src) => regTexts(src).some((t) => REG_TEXT.test(t) || REG_NET.test(t));
// the registry's .NET and WMI writers, read in each code text (regTexts), refused as write-outside:reg: in
// PowerShell code of a call that names the registry (regNamed), a registry key's writing method (SetValue,
// CreateSubKey, DeleteValue, DeleteSubKey, DeleteSubKeyTree, SetAccessControl: [Microsoft.Win32.Registry]::SetValue,
// OpenSubKey(..., $true).SetValue, (Get-Item HKCU:\x).CreateSubKey, also by a quoted name, through .Invoke() or as a
// ForEach-Object member, since the name is read as a word), a method found by reflection (GetMethod, InvokeMember), or
// one named by a subexpression or an expandable string ($k.$(...)(), $k."Set$x"()); and in any shell, StdRegProv (CIM
// or WMI: Invoke-CimMethod, Invoke-WmiMethod, [wmiclass], wmic) with a writing method (SetStringValue and the other
// Set...Value methods, CreateKey, DeleteKey, DeleteValue, SetSecurityDescriptor). Reads (GetValue, OpenSubKey with no
// write, GetStringValue, EnumKey) stay open.
const REG_NET_WRITE = /\b(?:SetValue|CreateSubKey|DeleteValue|DeleteSubKey|DeleteSubKeyTree|SetAccessControl)\b/i;
const REG_DYN_MEMBER = /\.\s{0,8}(?:\$\([^()]{0,256}\)|"[^"$`\r\n]{0,256}[$`][^"\r\n]{0,256}")\s{0,8}(?:\(|\.\s{0,8}invoke\s{0,8}\()/i;
const REG_WMI = /StdRegProv/i;
const REG_WMI_WRITE = /\bSet\w{0,16}Value\b|\b(?:CreateKey|DeleteKey|DeleteValue|SetSecurityDescriptor)\b/i;
const REG_SET_VALUE = /^set(?:string|expandedstring|multistring|binary|dword|qword)value$/;   // StdRegProv's own names
// WScript.Shell's RegWrite and RegDelete write or delete the registry key or value they are given (a
// key with no drive colon, such as HKCU\Software\x, which REG_TEXT does not read as one), so in PowerShell code they are
// refused wherever the name appears (a call, a quoted name, InvokeMember, a name joined from literals), as regedit is;
// RegRead stays open.
const REG_COM_WRITE = /\bReg(?:Write|Delete)\b/i;
// mshta (an inline vbscript: or javascript: line, or an .hta file), cscript and wscript (Windows Script
// Host: a script file, //e engines) run script code that can call WScript.Shell's RegWrite and RegDelete, so in every
// shell (Bash, cmd, PowerShell, and code nested in any of them) one of them is refused as write-outside:reg when its
// words, or anywhere in the call (a script the same call writes), name RegWrite or RegDelete: as written, with the
// quotes and escapes taken off, and with the joins of quoted literals made whole (+ and , as regTexts joins them, and
// VBScript's &: "Reg" & "Write"), as the registry check refuses the methods in PowerShell code. A program the fence cannot name (a
// variable) in a call that names them counts as one of these hosts. A call of them that names neither method stays
// open.
const SCRIPT_HOSTS = new Set(['mshta', 'cscript', 'wscript']);
const VBS_JOIN = /(['"])[\s`]{0,16}[+&,][\s`]{0,16}(['"])/g;
function regComNamed(src) {
  if (typeof src !== 'string' || !/reg/i.test(src)) return false;
  const vbs = src.replace(VBS_JOIN, '');
  return [...regTexts(src), vbs, vbs.replace(UNQUOTE, '')].some((t) => REG_COM_WRITE.test(t));
}
const REG_COM_HOST = (name) => `${name} runs script code that calls WScript.Shell's RegWrite or RegDelete, which writes or deletes a Windows registry key or value, and that lies outside this run's worktree and outputs folder.`;
function scriptHost(args, env, name) {
  if (env.st.regCom || args.some((x) => regComNamed(x.text))) refuse(env, 'reg', REG_COM_HOST(name), ALT_WRITE);
}
for (const k of SCRIPT_HOSTS) H[k] = scriptHost;
function regWriter(env, src) {
  const texts = regTexts(src);
  if (env.mode === 'ps' && texts.some((t) => REG_COM_WRITE.test(t))) return refuse(env, 'reg', "This PowerShell code calls WScript.Shell's RegWrite or RegDelete, which writes or deletes a Windows registry key or value, and that lies outside this run's worktree and outputs folder.", ALT_WRITE);
  if (texts.some((t) => REG_WMI.test(t)) && texts.some((t) => REG_WMI_WRITE.test(t))) return refuse(env, 'reg', "A CIM or WMI StdRegProv method that writes a key (SetStringValue and the other Set...Value methods, CreateKey, DeleteKey, DeleteValue, SetSecurityDescriptor) changes the Windows registry, which lies outside this run's worktree and outputs folder.", ALT_WRITE);
  if (env.mode === 'ps' && env.st.regText && (texts.some((t) => REG_NET_WRITE.test(t) || PS_REFLECT.test(t)) || REG_DYN_MEMBER.test(src))) return refuse(env, 'reg', "This PowerShell code names the registry and calls a registry key's writing method (SetValue, CreateSubKey, DeleteValue, DeleteSubKey, DeleteSubKeyTree, SetAccessControl) or a method named at run time, which may change the Windows registry, and that lies outside this run's worktree and outputs folder.", ALT_WRITE);
}
// Set-Acl changes a registry key's access rules when its path is a key, so it is read here too
const PROP_CMDLETS = { 'set-itemproperty': 'Set-ItemProperty', 'new-itemproperty': 'New-ItemProperty', 'remove-itemproperty': 'Remove-ItemProperty', 'clear-itemproperty': 'Clear-ItemProperty', 'rename-itemproperty': 'Rename-ItemProperty', 'copy-itemproperty': 'Copy-ItemProperty', 'move-itemproperty': 'Move-ItemProperty', 'set-item': 'Set-Item', 'clear-item': 'Clear-Item', 'set-acl': 'Set-Acl' };
H.itemProperty = (args, env, name) => {
  const k = canonical(name, 'ps');
  const b = psBind(args, PS_SPECS[k]);
  const paths = [...ofKind(b, 'path'), ...ofKind(b, 'dest'), ...b.loose];
  const cmd = PROP_CMDLETS[k];
  const why = " writes the Windows registry, which lies outside this run's worktree and outputs folder.";
  if (paths.some((x) => REG_RE.test(x.text))) { refuse(env, 'reg', `${cmd} on a registry key${why}`, ALT_WRITE); return true; }
  if (!env.st.regText) return false;
  const placed = (x) => { const c = classify(x, env.st.base, 'ps'); return !!(c.abs || c.skip); };
  if (!paths.length || paths.some((x) => !placed(x))) { refuse(env, 'reg', `${cmd} names a key the fence cannot place in a call that names the registry, so it may change a registry key; it${why}`, ALT_WRITE); return true; }
  return false;
};
for (const k of Object.keys(PROP_CMDLETS)) H[k] = H.itemProperty;
// a change of a file's or folder's access rules or owner is a write of that target, judged as the late
// writes below are (lateWrites: inside the worktree or the outputs folder and none of Partwise's controls, after the
// target fence, so a protected target keeps its write-outside:protected-target answer), through the same resolver (..,
// 8.3 short names and links through realpath, ~ and the home variables as outside, a variable or other expansion as a
// path the fence cannot place, UNC and device paths as outside). Set-Acl: each -Path, -LiteralPath or positional path
// once the registry check (H.itemProperty) has passed, and piped input or -InputObject, which names no path, as a target
// the fence cannot place. icacls: the file or folder named before its first switch (icacls <name> /grant ...), when a
// switch changes an access rule (grant, grant:r, deny, remove, remove:g, remove:d, reset, setowner, setintegritylevel,
// inheritance, restore, substitute, or any switch but the ones that only display, check, find or save: /t, /c, /l, /q,
// /verify, /findsid and /save) or a word the fence cannot read may be one; no name before the switches, or one it
// cannot read, cannot be placed. takeown (it always takes ownership): each /f file, any word that is no switch or switch
// value, and a word the fence cannot read; no /f file, and /s (another computer), cannot be placed. A lone /? only
// prints help. Switches are read as Windows reads them, / or - and any case (and Git Bash's //x as /x).
const ACL_SW = /^(?:\/\/?|-)([A-Za-z?][A-Za-z0-9?]{0,31})(?::([\s\S]*))?$/;
const ACL_FORMS = new Set(['set-acl', 'icacls', 'takeown']);   // shellWrites leaves them out: they write no file's text
const ICACLS_KEEP = new Set(['t', 'c', 'l', 'q', 'verify', 'findsid', 'save', '?']);   // these change no access rule
H['set-acl'] = (args, env, name) => {
  if (H.itemProperty(args, env, name)) return;   // a registry key
  const b = psBind(args, PS_SPECS['set-acl']);
  const paths = [...ofKind(b, 'path'), ...b.loose];
  const lbl = 'Set-Acl (a change of access rules)';
  if (!paths.length) return late(env, 'set-acl', unknownWord('(the item Set-Acl is piped or given by -InputObject, which names no path)'), lbl);
  for (const x of paths) late(env, 'set-acl', x, lbl);
};
H.icacls = (args, env) => {
  let k = 0;
  while (k < args.length && (args[k].dyn || !ACL_SW.test(args[k].text))) k++;
  const names = args.slice(0, k);
  // a switch that changes an access rule, or a word the fence cannot read, which may hold one (icacls <name> and its
  // display, check, find and save switches change nothing)
  const change = args.some((x) => x.dyn) || args.slice(k).some((x) => { const m = ACL_SW.exec(x.text); return !!m && !ICACLS_KEEP.has(m[1].toLowerCase()); });
  if (!change) return;
  const lbl = 'icacls (a change of access rules)';
  if (!names.length) return late(env, 'icacls', unknownWord('(icacls names no file or folder before its switches)'), lbl);
  for (const x of names) late(env, 'icacls', x, lbl);
};
H.takeown = (args, env) => {
  if (args.length === 1 && !args[0].dyn && /^(?:\/\/?|-)\?$/.test(args[0].text)) return;   // help
  const lbl = 'takeown (a change of owner)';
  const files = [];
  let remote = false;
  const isSw = (x) => !!x && !x.dyn && ACL_SW.test(x.text);
  for (let k = 0; k < args.length; k++) {
    const x = args[k];
    const m = x.dyn ? null : ACL_SW.exec(x.text);
    if (!m) { files.push(x); continue; }   // a file word, or a word the fence cannot read (it may be /f and a file)
    const sw = m[1].toLowerCase(), glued = m[2];
    if (sw === 'f') { if (glued !== undefined) files.push(part(x, glued)); else { files.push(args[k + 1] || unknownWord('(takeown /f with no file)')); k++; } }
    else if (sw === 's') { remote = true; if (glued === undefined && args[k + 1] && !isSw(args[k + 1])) k++; }
    else if ((sw === 'u' || sw === 'p' || sw === 'd') && glued === undefined && args[k + 1] && !isSw(args[k + 1])) k++;
  }
  if (remote) return late(env, 'takeown', unknownWord('(a file on the computer takeown /s names)'), lbl);
  if (!files.length) return late(env, 'takeown', unknownWord('(takeown with no /f file)'), lbl);
  for (const x of files) late(env, 'takeown', x, lbl);
};
// Writers the fence once read only by name: each target is a write judged as any write (inside the
// worktree or the outputs folder, none of Partwise's controls), answered after the target fence (late, lateWrites), so
// a protected target one names keeps its write-outside:protected-target answer. A value the fence cannot read, or a
// missing one, cannot be placed. dd of=; sort -o and --output (any prefix; also -o in a cluster or glued, and an
// option word the fence cannot read that holds an o); unzip -d (else the current folder; an option word the fence
// cannot read or -:, which keeps ../ in names, leaves it unknown; -l, -v, -t, -p, -c, -z and -Z write nothing); 7z,
// 7za, 7zr and 7zz x and e -o (else the current folder; -so writes nothing), and a, u, d and rn their archive;
// Start-BitsTransfer -Destination (else the current folder; a URL is no file); certutil -urlcache (every file word
// after the URL, else the current folder) and -decode, -encode, -decodehex and -encodehex (every word after the first);
// Export-Csv (epcsv) and Export-Clixml -Path or -LiteralPath; Start-Transcript -Path, -LiteralPath or -OutputDirectory
// (else the user's Documents folder, which cannot be placed); rsync's destination (its last operand, when it has two),
// --backup-dir, --partial-dir and --temp-dir (-T, from the destination when relative), --log-file, --write-batch and
// --only-write-batch, and its sources with --remove-source-files (moves); install's last operand, -t's folder, or
// every operand with -d; perl -i (in any cluster, -pi, -i.bak) every file word (after the script word when there is no
// -e or -E); esentutl the word after /d (a copy's destination or the database a defrag rewrites), and /y with no /d
// the current folder; git archive -o or --output (any prefix), git clone's words after the repository and
// --separate-git-dir, --output of any git command, and format-patch, bugreport and diagnose -o or --output-directory;
// npm --prefix or -C with install, ci, uninstall, update, link, rebuild, dedupe or prune (and their short names), or
// with a command word the fence cannot read (the folder; npm_config_prefix named in the call leaves it unknown), and
// those commands with -g, --global, --location=global or npm_config_global or npm_config_location named in the call
// refused (npm-global: npm's global folder lies outside every root).
const late = (env, form, word, lbl) => add(env, { kind: 'write', form, word: word || fromPipe(), label: lbl || null, late: true });
const isUrl = (x) => !!x && /^[A-Za-z][A-Za-z0-9+.-]{1,16}:\/\//.test(x.text);
H.dd = (args, env) => {
  for (const a of args) {
    if (/^of=/i.test(a.text)) late(env, 'dd', a.text.length > 3 ? part(a, a.text.slice(3)) : null);
    else if (a.dyn && !/^(?:if|bs|ibs|obs|cbs|skip|seek|iseek|oseek|count|conv|iflag|oflag|status)=/i.test(a.text)) late(env, 'dd', unknownWord('(a dd operand the fence cannot read, which may be of=)'));
  }
};
const SORT_LONGS = ['batch-size', 'buffer-size', 'check', 'compress-program', 'debug', 'dictionary-order', 'field-separator', 'files0-from', 'general-numeric-sort', 'help', 'human-numeric-sort', 'ignore-case', 'ignore-leading-blanks', 'ignore-nonprinting', 'key', 'merge', 'month-sort', 'numeric-sort', 'output', 'parallel', 'random-sort', 'random-source', 'reverse', 'sort', 'stable', 'temporary-directory', 'unique', 'version', 'version-sort', 'zero-terminated'];
const SORT_VALS = ['batch-size', 'buffer-size', 'compress-program', 'field-separator', 'files0-from', 'key', 'output', 'parallel', 'random-source', 'sort', 'temporary-directory'];
H.sort = (args, env) => {
  for (const o of posix(args, 'kotST', SORT_VALS, SORT_LONGS).opts) if (o.name === 'o' || o.name === 'output') late(env, 'sort', o.word);
  for (const a of args) if (a.dyn && /^-(?:-o|[A-Za-z]{0,16}o)/.test(a.text)) late(env, 'sort', unknownWord('(a sort option the fence cannot read, which may be -o)'));
};
H.unzip = (args, env) => {
  let dir = null, unknown = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i], t = a.text;
    if (t.length < 2 || t[0] !== '-') continue;
    if (a.dyn) { unknown = true; continue; }
    for (let k = 1; k < t.length; k++) {
      const ch = t[k];
      if (ch === 'd') { dir = k < t.length - 1 ? part(a, t.slice(k + 1)) : args[++i] || null; if (!dir) unknown = true; break; }
      if (ch === 'P') { if (k === t.length - 1) i++; break; }
      if ('lvtpczZ'.includes(ch)) return;
      if (ch === ':') unknown = true;
    }
  }
  late(env, 'unzip', unknown ? unknownWord('(where unzip puts files: an option the fence cannot read, or -:, which keeps ../ in names)') : dir || literal('.'));
};
H['7z'] = H['7za'] = H['7zr'] = H['7zz'] = (args, env, name) => {
  const sw = args.filter((a) => !a.dyn && /^-[A-Za-z]/.test(a.text)), ops = args.filter((a) => !sw.includes(a));
  const c = ops[0];
  if (!c) return;
  const v = c.dyn ? null : c.text.toLowerCase();
  if (v === null || args.some((a) => a.dyn && a.text.startsWith('-'))) return late(env, name, unknownWord(`(what ${name} writes: a command or switch the fence cannot read)`));
  if (v === 'x' || v === 'e') {
    if (sw.some((a) => /^-so$/i.test(a.text))) return;
    const o = sw.filter((a) => /^-o/i.test(a.text)).pop();
    late(env, name, o ? (o.text.length > 2 ? part(o, o.text.slice(2)) : null) : literal('.'));
  } else if (v === 'a' || v === 'u' || v === 'd' || v === 'rn') late(env, name, ops[1] || null);
};
PS_SPECS['start-bitstransfer'] = { slots: ['src', 'dest'], names: { source: 'src', destination: 'dest', transfertype: 'v', description: 'v', displayname: 'v', priority: 'v', credential: 'v', authentication: 'v', proxyusage: 'v', proxylist: 'v', proxybypass: 'v', proxycredential: 'v', proxyauthentication: 'v', retryinterval: 'v', retrytimeout: 'v', transferpolicy: 'v', customheaders: 'v', httpmethod: 'v', maxdownloadtime: 'v', securityflags: 'v', certstorelocation: 'v', certstorename: 'v', certhash: 'v', aclflags: 'v', notifycmdline: 'v', notifyflags: 'v' }, sw: ['asynchronous', 'usestoredcredential', 'dynamic', 'suspended'] };
H['start-bitstransfer'] = (args, env) => {
  const b = psBind(args, PS_SPECS['start-bitstransfer']);
  const dest = [...ofKind(b, 'dest'), ...b.loose].filter((x) => !isUrl(x));
  for (const x of ofKind(b, 'dest').length || b.loose.length ? dest : [literal('.')]) late(env, 'start-bitstransfer', x);
};
const CERTUTIL_VALS = /^(?:p|t|pin|config|policyserver|clientcertificate|username|protectto|csp|symkey|alg|restrict|out|sid|dc)$/;
H.certutil = (args, env) => {
  const ops = [];
  let verb = '', unknown = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const m = !a.dyn && /^(?:-|\/{1,2})([A-Za-z][A-Za-z0-9]{0,31})$/.exec(a.text);
    if (!m) { if (a.dyn && /^[-/]/.test(a.text)) unknown = true; ops.push(a); continue; }
    const n = m[1].toLowerCase();
    if (/^(?:urlcache|decode|encode|decodehex|encodehex)$/.test(n)) verb = n;
    else if (CERTUTIL_VALS.test(n)) i++;
  }
  if (unknown) return late(env, 'certutil', unknownWord('(a certutil verb or option the fence cannot read)'));
  if (verb === 'urlcache') {
    // the file words after the URL (the first operand when no word is a literal URL); none: the current folder
    if (!ops.length) return;
    const url = Math.max(0, ops.findIndex(isUrl));
    const files = ops.slice(url + 1);
    for (const x of files.length ? files : [literal('.')]) late(env, 'certutil', x);
  } else if (verb) for (const x of ops.slice(1)) late(env, 'certutil', x);
};
PS_SPECS['export-csv'] = { slots: ['path'], names: { ...PATHS, inputobject: 'v', delimiter: 'v', encoding: 'v', quotefields: 'v', usequotes: 'v' }, sw: ['append', 'force', 'noclobber', 'notypeinformation', 'includetypeinformation', 'useculture', 'noheader'] };
PS_SPECS['export-clixml'] = { slots: ['path'], names: { ...PATHS, inputobject: 'v', depth: 'v', encoding: 'v' }, sw: ['force', 'noclobber'] };
for (const k of ['export-csv', 'export-clixml']) {
  H[k] = (args, env) => { const b = psBind(args, PS_SPECS[k]); const ps = [...ofKind(b, 'path'), ...b.loose]; for (const x of ps.length ? ps : [null]) { pure(x); late(env, k, x); } };
}
PS_SPECS['start-transcript'] = { slots: ['path'], names: { ...PATHS, outputdirectory: 'dest' }, sw: ['append', 'force', 'noclobber', 'includeinvocationheader', 'useminimalheader'] };
H['start-transcript'] = (args, env) => {
  const b = psBind(args, PS_SPECS['start-transcript']);
  const ts = [...ofKind(b, 'path'), ...ofKind(b, 'dest'), ...b.loose];
  for (const x of ts) { pure(x); late(env, 'start-transcript', x); }
  if (!ts.length) late(env, 'start-transcript', { ...literal('~/Documents'), home: true }, 'Start-Transcript with no -Path');
};
const RSYNC_VALS = ['address', 'backup-dir', 'block-size', 'bwlimit', 'checksum-choice', 'checksum-seed', 'chmod', 'chown', 'compare-dest', 'compress-choice', 'compress-level', 'contimeout', 'copy-as', 'copy-dest', 'debug', 'early-input', 'exclude', 'exclude-from', 'files-from', 'filter', 'groupmap', 'iconv', 'include', 'include-from', 'info', 'link-dest', 'log-file', 'log-file-format', 'max-alloc', 'max-delete', 'max-size', 'min-size', 'modify-window', 'only-write-batch', 'out-format', 'outbuf', 'partial-dir', 'password-file', 'port', 'protocol', 'read-batch', 'remote-option', 'rsh', 'rsync-path', 'skip-compress', 'sockopts', 'stop-after', 'stop-at', 'suffix', 'temp-dir', 'timeout', 'usermap', 'write-batch'];
H.rsync = (args, env) => {
  const { opts, ops } = posix(args, 'eBfTM@', RSYNC_VALS);
  const dest = ops.length >= 2 ? ops[ops.length - 1] : null;
  if (dest) late(env, 'rsync', dest);
  for (const o of opts) {
    if (o.name === 'backup-dir' || o.name === 'partial-dir' || o.name === 'temp-dir' || o.name === 'T') late(env, 'rsync', o.word && dest ? joinWords(dest, o.word) : o.word);
    else if (o.name === 'log-file' || o.name === 'write-batch' || o.name === 'only-write-batch') late(env, 'rsync', o.word);
  }
  if (opts.some((o) => o.name === 'remove-source-files' || o.name === 'remove-sent-files')) for (const x of ops.slice(0, -1)) moveSrc(env, 'rsync', x);
};
const INSTALL_LONGS = ['backup', 'compare', 'context', 'debug', 'directory', 'group', 'help', 'mode', 'no-target-directory', 'owner', 'preserve-context', 'preserve-timestamps', 'strip', 'strip-program', 'suffix', 'target-directory', 'verbose', 'version'];
H.install = (args, env) => {
  const { opts, ops } = posix(args, 'mogSt', ['group', 'mode', 'owner', 'strip-program', 'suffix', 'target-directory'], INSTALL_LONGS);
  const t = opts.filter((o) => o.name === 't' || o.name === 'target-directory');
  if (opts.some((o) => o.name === 'd' || o.name === 'directory')) for (const x of ops) late(env, 'install', x);
  else if (t.length) for (const o of t) late(env, 'install', o.word);
  else if (ops.length) late(env, 'install', ops[ops.length - 1]);
};
H.perl = (args, env) => {
  let inPlace = false, code = false;
  const files = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i], t = a.text;
    if (t === '--' && !a.dyn) { files.push(...args.slice(i + 1)); break; }
    if (a.dyn || t.length < 2 || t[0] !== '-') { files.push(a); continue; }
    for (let k = 1; k < t.length; k++) {
      const ch = t[k];
      // the code after -e or -E (glued, or the next word): its path literals are write targets (codeWrites)
      if (ch === 'e' || ch === 'E') { code = true; const c = k === t.length - 1 ? args[i + 1] : part(a, t.slice(k + 1)); if (c && !c.dyn) codeWrites(env, c.text, 'perl', 'perl code'); if (k === t.length - 1) i++; break; }
      if (ch === 'i') { inPlace = true; break; }
      if ('IMmxFDC'.includes(ch)) { if ('IMm'.includes(ch) && k === t.length - 1) i++; break; }
      // -l takes octal digits, -0 octal digits or x and hex digits: the cluster goes on after them (-lne is -l -n -e)
      const digits = ch === '0' && /[xX]/.test(t[k + 1] || '') ? /[xX0-9A-Fa-f]/ : /[0-7]/;
      if (ch === 'l' || ch === '0') while (k + 1 < t.length && digits.test(t[k + 1])) k++;
    }
  }
  if (inPlace) for (const x of code ? files : files.slice(1)) late(env, 'perl', x, 'perl -i');
};
// awk (gawk, mawk, nawk): the program (the first word that is no option, unless -f or --file names a program file,
// and every -e or --source text) is code whose path literals are write targets (codeWrites: print > "/x/a")
H.awk = H.gawk = H.mawk = H.nawk = (args, env) => {
  let fromFile = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i], t = a.text;
    if (t === '--' && !a.dyn) { if (!fromFile && args[i + 1] && !args[i + 1].dyn) codeWrites(env, args[i + 1].text, 'awk', 'awk code'); return; }
    if (a.dyn || t === '-' || !t.startsWith('-')) { if (!fromFile && !a.dyn) codeWrites(env, t, 'awk', 'awk code'); return; }
    if (/^(?:-e|--source)$/.test(t)) { if (args[i + 1] && !args[i + 1].dyn) codeWrites(env, args[i + 1].text, 'awk', 'awk code'); i++; continue; }
    if (/^--source=/.test(t)) { codeWrites(env, t.slice(9), 'awk', 'awk code'); continue; }
    if (/^(?:-f|--file)$/.test(t)) { fromFile = true; i++; continue; }
    if (/^(?:-f.|--file=)/.test(t)) { fromFile = true; continue; }
    if (/^(?:-[FvilEW]|--field-separator|--assign|--include|--load|--exec)$/.test(t)) { i++; continue; }
  }
};
// vim (vi, nvim, ex, gvim): each -c, --cmd and +command is code: its absolute path words are write targets (:w /x/a,
// :saveas /x/a, :w >> /x/a), and when one of them writes the buffer (w, wq, x, up, wa, xa and their long forms), every
// file word is a write target too (vim -c wq /x/a)
const VIM_VALS = /^(?:-[cSuUiTtqwWsr]|--cmd|--startuptime|--servername|--remote|--remote-send|--remote-expr|--remote-silent|--remote-wait)$/;
const VIM_WRITE = /(?:^|\|)\s*[%$.,0-9']*\s*(?:w(?:r(?:i(?:te?)?)?)?|wq|wqa(?:ll)?|wa(?:ll)?|x(?:it?)?|xa(?:ll)?|exi(?:t)?|up(?:d(?:a(?:te?)?)?)?|sav(?:e(?:as?)?)?)!?(?=\s|$|\|)/;
H.vim = H.vi = H.nvim = H.ex = H.gvim = (args, env) => {
  const cmds = [], files = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i], t = a.text;
    if (t === '--' && !a.dyn) { files.push(...args.slice(i + 1)); break; }
    if (!a.dyn && (t === '-c' || t === '--cmd')) { if (args[i + 1]) cmds.push(args[i + 1]); i++; continue; }
    if (!a.dyn && t.length > 1 && t[0] === '+') { cmds.push(part(a, t.slice(1))); continue; }
    if (!a.dyn && VIM_VALS.test(t)) { i++; continue; }
    if (!a.dyn && t.startsWith('-')) continue;
    files.push(a);
  }
  let writes = false;
  for (const c of cmds) {
    if (c.dyn) { writes = true; continue; }
    for (const w of c.text.split(/[\s|]+/)) { const p = w.replace(/^>>/, ''); if (codePath(p)) late(env, 'vim', literal(p), 'vim -c'); }
    if (VIM_WRITE.test(c.text)) writes = true;
  }
  if (writes) for (const f of files) late(env, 'vim', f, 'vim -c');
};
// split: the output files start with the prefix (its second operand); uniq: the output file (its second operand)
H.split = (args, env) => {
  const { ops } = posix(args, 'abClnt', ['suffix-length', 'bytes', 'line-bytes', 'lines', 'number', 'separator', 'additional-suffix', 'filter']);
  if (ops[1]) late(env, 'split', ops[1]);
};
H.uniq = (args, env) => {
  const { ops } = posix(args, 'fsw', ['skip-fields', 'skip-chars', 'check-chars']);
  if (ops[1]) late(env, 'uniq', ops[1]);
};
// zip: the archive (its first operand), -O or --output-file, and -b or --temp-path, where it writes its temp file
H.zip = (args, env) => {
  let archive = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i], t = a.text;
    if (!a.dyn && /^(?:-O|--output-file|-b|--temp-path)$/.test(t)) { late(env, 'zip', args[i + 1] || null); i++; continue; }
    if (!a.dyn && /^--(?:output-file|temp-path)=/.test(t)) { late(env, 'zip', part(a, t.slice(t.indexOf('=') + 1))); continue; }
    if (!a.dyn && /^(?:-t|-tt|-n|-P|--password|-Z|--compression-method|-s|--split-size)$/.test(t)) { i++; continue; }
    if (!a.dyn && t.startsWith('-')) continue;
    if (!archive) { archive = true; late(env, 'zip', a); }
  }
};
// mktemp -p or --tmpdir=<folder> makes its file or folder in that folder; a template with a folder in it, there
H.mktemp = (args, env) => {
  const { opts, ops } = posix(args, 'p', ['suffix'], ['directory', 'dry-run', 'quiet', 'suffix', 'tmpdir', 'help', 'version']);
  if (opts.some((o) => o.name === 'u' || o.name === 'dry-run')) return;
  const dir = opts.find((o) => (o.name === 'p' || o.name === 'tmpdir') && o.word);
  const tmpl = ops[0] || literal('tmp.XXXXXXXXXX');
  if (dir) late(env, 'mktemp', joinWords(dir.word, tmpl));
  else if (ops[0] && /[\\/]/.test(ops[0].text)) late(env, 'mktemp', ops[0]);
};
H.esentutl = (args, env) => {
  let copy = false, dest = false;
  for (let i = 0; i < args.length; i++) {
    const t = args[i].text.toLowerCase();
    if (/^(?:\/{1,2}|-)y$/.test(t)) copy = true;
    else if (/^(?:\/{1,2}|-)d$/.test(t)) { dest = true; late(env, 'esentutl', args[++i] || null); }
  }
  if (copy && !dest) late(env, 'esentutl', literal('.'));
};
// git: the files and folders a git command writes outside the folder it works on (see the list above)
const GIT_DIR_OUT = new Set(['format-patch', 'bugreport', 'diagnose']);
const CLONE_VALS = /^(?:-o|--origin|-b|--branch|-u|--upload-pack|--reference|--reference-if-able|--separate-git-dir|--depth|--shallow-since|--shallow-exclude|-c|--config|--template|-j|--jobs|--filter|--server-option|--bundle-uri|--ref-format|--revision)$/;
function gitOutputs(env, sub, rest, c) {
  const put = (x, lbl) => late(env, 'git', c && x ? joinWords(c, x) : x, lbl);
  const pos = [];
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k], t = a.text;
    if (t === '--' && !a.dyn) { pos.push(...rest.slice(k + 1)); break; }
    if (a.dyn || t.length < 2 || t[0] !== '-') { pos.push(a); continue; }
    let m = /^--output(?:=([\s\S]*))?$/.exec(t);
    if (!m && sub === 'archive') m = /^--o(?:u(?:t(?:p(?:u(?:t)?)?)?)?)?(?:=([\s\S]*))?$/.exec(t) || /^-o([\s\S]*)$/.exec(t);
    if (!m && GIT_DIR_OUT.has(sub)) m = /^--output-directory(?:=([\s\S]*))?$/.exec(t) || /^-o([\s\S]*)$/.exec(t);
    if (m) { put(m[1] ? part(a, m[1]) : rest[++k] || null, `git ${sub} ${t.startsWith('--') ? t.replace(/=[\s\S]*$/, '') : '-o'}`); continue; }
    if (sub !== 'clone') continue;
    const sg = /^--separate-git-dir(?:=([\s\S]*))?$/.exec(t);
    if (sg) { put(sg[1] ? part(a, sg[1]) : rest[++k] || null, 'git clone --separate-git-dir'); continue; }
    if (CLONE_VALS.test(t)) k++;
  }
  if (sub === 'clone') for (const x of pos.slice(1)) put(x, 'git clone');
  // git bundle create <file> <revs>: the bundle file (a verb the fence cannot read may be create)
  if (sub === 'bundle' && pos[0] && (pos[0].dyn || pos[0].text.toLowerCase() === 'create') && pos[1]) put(pos[1], 'git bundle create');
}
// git config, read as git 2.49 reads it. The new syntax only when the first word is list, get, set, unset,
// rename-section, remove-section or edit, in that case (get and list read, the others write); else the old syntax,
// whose action is --add, --replace-all, --unset, --unset-all, --rename-section, --remove-section, -e or --edit (a
// write), --get, --get-all, --get-regexp, --get-urlmatch, --get-color, --get-colorbool, -l or --list (a read), or with
// none two names or more (a write; one reads). Either way git reads options only before the first other word or --:
// after it every word is a name, value or pattern, so git config core.editor zq --get, -l, --list, --blob,
// --show-origin or --global sets core.editor in the repository's config. Short options cluster (-ze edits, -zf <file>,
// -lz lists); -f, --file, --blob, -t and --type take a value, glued or the next word, as do --default, --comment,
// --value and --url. Scope: --global, --system, --local, --worktree, --file or -f <file> (--blob writes nothing). git
// takes a long option by any prefix that names one option only (--ed, --glo, --fil): a prefix of a writing action is
// one, and a prefix of a scope option, or a word the fence cannot read where git reads options (it may be any of
// them), leaves the config written unknown ('vague', refused wherever git runs, as --global is).
const CONFIG_SUBS = /^(?:list|get|set|unset|rename-section|remove-section|edit)$/;
const CONFIG_SCOPES = ['global', 'system', 'local', 'worktree', 'file', 'blob'];
const CONFIG_WRITES = ['add', 'replace-all', 'unset', 'unset-all', 'rename-section', 'remove-section', 'edit'];
const CONFIG_READS = ['get', 'get-all', 'get-regexp', 'get-urlmatch', 'get-color', 'get-colorbool', 'list'];
const CONFIG_VALS = ['type', 'default', 'comment', 'value', 'url'];
function gitConfigAct(rest) {
  const w0 = rest[0];
  const sub = w0 && !w0.dyn && CONFIG_SUBS.test(w0.text) ? w0.text : '';
  let scope = 'local', file = null, act = sub ? (sub === 'get' || sub === 'list' ? 'read' : 'write') : null, vague = false, dynOpt = false, k = sub ? 1 : 0;
  for (; k < rest.length; k++) {
    const a = rest[k], t = a.text;
    if (a.dyn) { vague = dynOpt = true; break; }        // any option, or the first name: options end here either way
    if (t === '--') { k++; break; }
    if (t.length < 2 || t[0] !== '-') break;            // the first name: no option after it
    if (t[1] === '-') {
      const eq = t.indexOf('='), n = (eq < 0 ? t.slice(2) : t.slice(2, eq)).toLowerCase();
      const value = () => (eq >= 0 ? part(a, t.slice(eq + 1)) : rest[++k] || null);
      if (n === 'global' || n === 'system' || n === 'local' || n === 'worktree') scope = n;
      else if (n === 'file') { scope = 'file'; file = value(); }
      else if (n === 'blob') { scope = 'blob'; value(); }
      else if (CONFIG_WRITES.includes(n)) act = 'write';
      else if (CONFIG_READS.includes(n)) { if (!act) act = 'read'; }
      else if (CONFIG_VALS.includes(n)) { if (eq < 0) k++; }
      else if (n && !n.startsWith('no-')) {
        if (CONFIG_SCOPES.some((x) => x.startsWith(n))) vague = true;
        if (CONFIG_WRITES.some((x) => x.startsWith(n))) act = 'write';
      }
      continue;
    }
    for (let n = 1; n < t.length; n++) {
      const ch = t[n];
      if (ch === 'f' || ch === 't') {
        const v = n + 1 < t.length ? part(a, t.slice(n + 1)) : rest[++k] || null;
        if (ch === 'f') { scope = 'file'; file = v; }
        break;
      }
      if (ch === 'e') act = 'write';
      else if (ch === 'l' && !act) act = 'read';
    }
  }
  const names = Math.max(0, rest.length - k);   // a word the fence cannot read counts too: it may be the first name
  const write = act === 'write' || (act !== 'read' && (dynOpt || names >= 2));
  return { write, scope: write && vague && scope !== 'global' && scope !== 'system' ? 'vague' : scope, file };
}
// git config that writes: --global and --system are refused wherever git runs, and so is one whose config the fence
// cannot tell ('vague'); --file writes its file (late), and the repository's own config is written in the folder git
// works on (at), which check 2 holds against a repository other worktrees share (gitShared)
function gitConfig(env, rest, c, at) {
  const a = gitConfigAct(rest);
  if (!a.write || a.scope === 'blob') return;
  if (a.scope === 'global' || a.scope === 'system') return refuse(env, 'git-config', `git config --${a.scope} writes the ${a.scope === 'global' ? "user's global" : 'system-wide'} git config, which lies outside this run's worktree and outputs folder and reaches every repository.`, ALT_WRITE);
  if (a.scope === 'vague') return refuse(env, 'git-config', 'git config names a word the fence cannot read, or an abbreviated option, where git reads its options, so which config it writes (the repository\'s, --global, --system or a --file) cannot be told.', ALT_GIT_SHARED);
  if (a.scope === 'file') return late(env, 'git-config', c && a.file ? joinWords(c, a.file) : a.file, 'git config --file');
  add(env, { kind: 'git-config', form: 'git-config', word: at, label: `git config${a.scope === 'worktree' ? ' --worktree' : ''}` });
}
// branch moves: the branches a git command moves, each kept as a name (refs/heads/ taken off, in any case on
// Windows, where refs/HEADS/main is the file of main; '' for HEAD, the folder's own branch; null for one the fence
// cannot read): update-ref's ref (refs/ other than refs/heads/ and a ...HEAD name are no branch; --stdin names
// unreadable ones), branch -d, -D or --delete (every name; -r or --remotes none, which git reads for a delete only),
// -m, -M or --move (the old name, the current branch when one name is given, and the new one when forced), -C or
// --copy with --force (the new name), -f or --force (the name it resets), and the destination of each refspec of
// fetch and pull (after the repository; a +, a ^ refspec and an empty destination are read so; --stdin names
// unreadable ones; --multiple and --all take no refspecs), of a --refmap and of a fetch refspec git -c
// remote.<name>.fetch sets for the command (a mirror, or one --config-env takes from a variable, is unreadable; these
// count with --all too). git takes a long option by any prefix that names one option
// only (--del, --forc, --mo, --cop, --std): a prefix of --delete, --move, --copy, --force or --stdin counts as it
// (one git finds ambiguous fails there), a prefix of --remotes, --multiple or --all does not. A word the fence cannot
// read in git branch, fetch or pull (it may be an option such as --stdin, or several words), or in update-ref's ref,
// is an unreadable name. Check 2 refuses a name other than the folder's own branch in a repository other worktrees
// share (gitShared).
const BRANCH_VALS = /^(?:-u|--set-upstream-to|--points-at|--sort|--format)$/;
const FETCH_VALS = /^(?:--depth|--deepen|--shallow-since|--shallow-exclude|-j|--jobs|--negotiation-tip|--refmap|-o|--server-option|--upload-pack|--filter|--recurse-submodules-default|--submodule-prefix|-s|--strategy|-X|--strategy-option)$/;
// a long option word (--name or --name=value) whose name is full, or any prefix of full (git's abbreviations)
const longPrefix = (x, full) => { if (x.dyn || !x.text.startsWith('--')) return false; const n = x.text.slice(2).split('=')[0]; return n.length > 0 && full.startsWith(n); };
function refName(w, bare) {
  if (!w || w.dyn) return null;
  const ref = w.text;   // (not named t: guard-hook's scan reads t === '<Capitalized>' as a tool name)
  if (ref === 'HEAD' || ref === '@') return '';
  const m = (WIN ? /^refs\/heads\/([\s\S]+)$/i : /^refs\/heads\/([\s\S]+)$/).exec(ref);
  if (m) return m[1];
  if ((WIN ? /^refs\//i : /^refs\//).test(ref) || (!bare && /^[A-Z_]+HEAD$/.test(ref))) return undefined;
  return ref;
}
function gitBranchMoves(env, sub, rest, at, cfgSpecs) {
  const refs = [];
  const push = (x) => { if (x !== undefined) refs.push(x); };
  if (sub === 'update-ref') {
    if (rest.some((x) => longPrefix(x, 'stdin'))) refs.push(null);
    const pos = [];
    for (let k = 0; k < rest.length; k++) { const a = rest[k]; if (!a.dyn && a.text === '-m') k++; else if (a.dyn || !a.text.startsWith('-')) pos.push(a); }
    if (pos[0]) push(refName(pos[0], false));
  } else if (sub === 'branch') {
    let del = false, move = false, copy = false, force = false, remote = false, dyn = false;
    const pos = [];
    for (let k = 0; k < rest.length; k++) {
      const a = rest[k], t = a.text;
      if (a.dyn) { dyn = true; continue; }
      if (t === '--') { pos.push(...rest.slice(k + 1)); break; }
      if (BRANCH_VALS.test(t)) { k++; continue; }
      if (t.startsWith('--')) {
        if (longPrefix(a, 'delete')) del = true;
        if (longPrefix(a, 'move')) move = true;
        if (longPrefix(a, 'copy')) copy = true;
        if (longPrefix(a, 'force')) force = true;
        if (t === '--remotes') remote = true;
        continue;
      }
      if (t.length > 1 && t[0] === '-') {
        for (let n = 1; n < t.length; n++) {
          const ch = t[n];
          if (ch === 'u') { if (n === t.length - 1) k++; break; }
          if (ch === 'd') del = true; else if (ch === 'D') { del = true; force = true; } else if (ch === 'm') move = true; else if (ch === 'M') { move = true; force = true; }
          else if (ch === 'c') copy = true; else if (ch === 'C') { copy = true; force = true; } else if (ch === 'f') force = true; else if (ch === 'r') remote = true;
        }
        continue;
      }
      pos.push(a);
    }
    if (dyn || pos.some((x) => x.dyn)) refs.push(null);
    else if (del) { if (!remote) for (const x of pos) push(refName(x, true)); }   // remote-tracking refs are no branches
    else if (move) { if (pos.length >= 2) push(refName(pos[0], true)); const nw = pos[pos.length >= 2 ? 1 : 0]; if (force && nw) push(refName(nw, true)); }
    else if (copy) { const nw = pos[pos.length >= 2 ? 1 : 0]; if (force && nw) push(refName(nw, true)); }
    else if (force && pos[0]) push(refName(pos[0], true));
  } else if (sub === 'fetch' || sub === 'pull') {
    // the destination of a refspec word (a + taken off; a ^ refspec and an empty destination move nothing)
    const dest = (r) => {
      if (!r || r.dyn) { refs.push(null); return; }
      const spec = r.text.replace(/^\+/, ''), ci = spec.indexOf(':');
      if (!spec.startsWith('^') && ci >= 0 && ci < spec.length - 1) push(refName(part(r, spec.slice(ci + 1)), true));
    };
    if (rest.some((x) => x.dyn || longPrefix(x, 'stdin'))) refs.push(null);
    for (const s of cfgSpecs || []) dest(s);   // git -c remote.<name>.fetch=<refspec>, also with --all
    // --refmap=<refspec> (or any prefix of it) maps the refs the command line names: its destination moves too
    rest.forEach((x, k) => { if (longPrefix(x, 'refmap')) { const eq = x.text.indexOf('='); const v = eq >= 0 ? part(x, x.text.slice(eq + 1)) : rest[k + 1]; if (v) dest(v); } });
    if (!rest.some((x) => !x.dyn && (x.text === '--multiple' || x.text === '--all'))) {
      const pos = [];
      for (let k = 0; k < rest.length; k++) { const a = rest[k], t = a.text; if (!a.dyn && FETCH_VALS.test(t)) k++; else if (a.dyn || !(t.length > 1 && t[0] === '-')) pos.push(a); }
      for (const r of pos.slice(1)) dest(r);
    }
  }
  if (refs.some((r) => r !== '')) add(env, { kind: 'git-branch', form: 'git-branch', word: at, label: `git ${sub}`, refs });
}
// more changes to a repository other worktrees share, judged by gitShared (in a repository nobody else uses they
// stay as they were): git symbolic-ref HEAD <ref>, and checkout or switch with --ignore-other-worktrees (any prefix
// git takes), put the worktree on a branch, so its next commit moves that branch: a move of it (git-branch; the
// folder's own branch, a new branch from -b, -c or --orphan, and --detach pass; -B and -C reset theirs); symbolic-ref
// of another name (refs/remotes/origin/HEAD) or with --delete, a git replace that writes (anything but no words, -l or
// --list, with --format), reflog expire, delete or drop, gc --prune (any value, not --no-prune; a git -c gc.<key> or a
// key the fence cannot read before gc counts too), prune and worktree
// prune (none of these with -n or --dry-run) change the records every worktree reads (git-shared). symbolic-ref HEAD
// with no new value, replace -l and the reflog's show and exists are reads. A word the fence cannot read before a --
// may be any of these options or names (fail closed).
// checkout's and switch's options are read as git 2.49's parse-options reads them (coOptions). A
// short cluster is read letter by letter: -B and -C (a reset, in either command: one git does not know is an error,
// so the deny errs safe) and checkout's -b and switch's -c (a new branch) take the rest of the cluster as their value
// (-Bmain, -fBmain, -qCmain) or, when they end it, the next word; -t takes the rest of the cluster as its optional value
// and no next word; switch's -d (and checkout's, git 2.49) is --detach; any other letter is a flag. A long option is
// read by its exact name or a prefix only it has (--force-c=main, --force-create main), its value after = or in the
// next word (--create, --force-create, --orphan, --conflict, --pathspec-from-file; --track and --recurse-submodules
// take one only after =); --no-<name> is a flag; a prefix several options share is an error in git, and counts as a
// reset when --force-create is one of them (fail closed). Every reset's value is a move of that branch.
const CO_LONG = {
  checkout: { conflict: 'val', 'pathspec-from-file': 'val', orphan: 'made', track: 'opt', 'recurse-submodules': 'opt', detach: 'detach', guess: 'flag', overlay: 'flag', quiet: 'flag', progress: 'flag', merge: 'flag', force: 'flag', 'overwrite-ignore': 'flag', 'ignore-other-worktrees': 'flag', ours: 'flag', theirs: 'flag', patch: 'flag', 'ignore-skip-worktree-bits': 'flag', 'pathspec-file-nul': 'flag' },
  switch: { create: 'made', 'force-create': 'reset', conflict: 'val', orphan: 'made', track: 'opt', 'recurse-submodules': 'opt', detach: 'detach', guess: 'flag', 'discard-changes': 'flag', quiet: 'flag', progress: 'flag', merge: 'flag', force: 'flag', 'overwrite-ignore': 'flag', 'ignore-other-worktrees': 'flag' },
};
const CO_SHORT = { checkout: { B: 'reset', C: 'reset', b: 'made', t: 'opt', d: 'detach' }, switch: { B: 'reset', C: 'reset', c: 'made', t: 'opt', d: 'detach' } };
// the kind of a long option word (--name or --name=value) as git reads it for checkout or switch
function coLong(sub, text) {
  const body = text.slice(2), eq = body.indexOf('='), n = eq < 0 ? body : body.slice(0, eq);
  if (n.startsWith('no-')) return 'flag';
  const L = CO_LONG[sub];
  if (Object.prototype.hasOwnProperty.call(L, n)) return L[n];
  const hits = n ? Object.keys(L).filter((k) => k.startsWith(n)) : [];
  if (hits.length === 1) return L[hits[0]];
  return hits.includes('force-create') ? 'reset' : 'flag';   // git refuses an ambiguous prefix; fail closed on a reset
}
// checkout's or switch's option words (before any --) -> { resets, made, detach, pos, dyn }: the values of every
// reset (a word, or null for a missing one), whether a new branch or a detached HEAD is asked for, the positional words
function coOptions(sub, opts) {
  const resets = [], pos = [];
  let made = false, detach = false;
  const valueAt = (k, glued, a) => (glued ? { v: part(a, glued), k } : { v: opts[k + 1] || null, k: k + 1 });
  for (let k = 0; k < opts.length; k++) {
    const a = opts[k], t = a.text;
    if (a.dyn) return { dyn: true };
    if (t.startsWith('--') && t.length > 2) {
      const kind = coLong(sub, t), eq = t.indexOf('=');
      if (kind === 'reset' || kind === 'made' || kind === 'val') {
        const r = valueAt(k, eq >= 0 ? t.slice(eq + 1) : '', a);
        k = r.k;
        if (kind === 'reset') resets.push(r.v); else if (kind === 'made') made = true;
      } else if (kind === 'detach') detach = true;
      continue;
    }
    if (t.length > 1 && t[0] === '-') {
      for (let i = 1; i < t.length; i++) {
        const kind = CO_SHORT[sub][t[i]] || 'flag';
        if (kind === 'detach') { detach = true; continue; }
        if (kind === 'flag') continue;
        const rest = t.slice(i + 1);
        if (kind === 'opt') break;   // -t's optional value is the rest of the cluster, never the next word
        const r = valueAt(k, rest, a);
        k = r.k;
        if (kind === 'reset') resets.push(r.v); else made = true;
        break;
      }
      continue;
    }
    pos.push(a);
  }
  return { resets, made, detach, pos, dyn: false };
}
const isDry = (rest) => rest.some((x) => !x.dyn && (x.text === '-n' || longPrefix(x, 'dry-run')));
const reflogWrites = (rest) => !!rest[0] && (rest[0].dyn || /^(?:expire|delete|drop)$/i.test(rest[0].text)) && !isDry(rest);
function gitSharedWrites(env, sub, rest, at, gcCfg) {
  const shared = (label, what) => add(env, { kind: 'git-shared', form: 'git-shared', word: at, label, what });
  const onto = (label, w) => add(env, { kind: 'git-branch', form: 'git-branch', word: at, label, refs: [w && !w.dyn ? refName(w, true) : null], onto: true });
  const head = (w) => !w.dyn && (WIN ? w.text.toUpperCase() : w.text) === 'HEAD';
  if (sub === 'symbolic-ref') {
    let del = false;
    const pos = [];
    for (let k = 0; k < rest.length; k++) {
      const a = rest[k], t = a.text;
      if (a.dyn) { pos.push(a); continue; }
      if (t === '--') { pos.push(...rest.slice(k + 1)); break; }
      if (t === '-m') { k++; continue; }
      if (t === '-d' || longPrefix(a, 'delete')) { del = true; continue; }
      if (t.length > 1 && t[0] === '-') continue;
      pos.push(a);
    }
    if (del) return shared('git symbolic-ref --delete', 'a symbolic ref');
    if (pos.length < 2 && !pos.some((x) => x.dyn)) return;   // a read
    if (pos.some((x) => x.dyn)) return onto('git symbolic-ref', null);
    if (!head(pos[0])) return shared('git symbolic-ref', `the symbolic ref ${q(pos[0].text)}`);
    const r = refName(pos[1], false);
    if (r !== undefined) onto('git symbolic-ref HEAD', pos[1]);
    return;
  }
  if (sub === 'checkout' || sub === 'switch') {
    const cut = rest.findIndex((x) => !x.dyn && x.text === '--');
    const opts = cut < 0 ? rest : rest.slice(0, cut);
    if (!opts.some((x) => x.dyn || longPrefix(x, 'ignore-other-worktrees'))) return;
    const label = `git ${sub} --ignore-other-worktrees`;
    const o = coOptions(sub, opts);
    if (o.dyn) return onto(label, null);
    const resets = o.resets.filter(Boolean);
    if (resets.length) { for (const r of resets) onto(label, r); return; }
    if (!o.made && !o.detach && o.pos[0]) onto(label, o.pos[0]);
    return;
  }
  if (sub === 'replace') {
    const words = rest.filter((x) => x.dyn || !/^--format(?:=|$)/.test(x.text));
    if (words.length && !words.some((x) => !x.dyn && (x.text === '-l' || longPrefix(x, 'list')))) shared('git replace', "a replace ref (refs/replace/), which changes what every worktree's git shows for that object");
    return;
  }
  if (sub === 'reflog') { if (reflogWrites(rest)) shared(`git reflog ${rest[0].dyn ? '' : rest[0].text}`.trim(), "the reflogs, the record git keeps to bring back lost commits (every worktree's branches among them)"); return; }
  if (sub === 'gc') { if (gcCfg || rest.some((x) => x.dyn || longPrefix(x, 'prune'))) shared('git gc --prune', "unreachable objects, which may hold another worktree's lost commits"); return; }
  if (sub === 'prune') { if (!isDry(rest)) shared('git prune', "unreachable objects, which may hold another worktree's lost commits"); return; }
  if (sub === 'worktree' && rest[0] && !rest[0].dyn && rest[0].text.toLowerCase() === 'prune' && !isDry(rest)) shared('git worktree prune', 'the records of other worktrees whose folders it cannot find');
}
// npm: --prefix, -C and the global folder (see the list above)
const NPM_PREFIX_WRITES = new Set(['install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall', 'add', 'ci', 'clean-install', 'ic', 'install-clean', 'isntall-clean', 'install-test', 'it', 'install-ci-test', 'cit', 'clean-install-test', 'sit', 'uninstall', 'unlink', 'remove', 'rm', 'r', 'un', 'update', 'up', 'upgrade', 'udpate', 'link', 'ln', 'rebuild', 'rb', 'dedupe', 'ddp', 'prune']);
const NPM_GLOBAL_TEXT = /npm_config_(?:global|location)/i, NPM_PREFIX_TEXT = /npm_config_prefix/i;
function npmPrefix(args, env) {
  const w = npmWords(args, 0).find((x) => x.w === null || NPM_PREFIX_WRITES.has(x.w));
  if (!w) return;
  const global = env.st.npmGlobal || args.some((a, k) => !a.dyn && (/^(?:-g|--global(?:=(?!false$)[\s\S]*)?|--location=global)$/i.test(a.text) || (/^--location$/i.test(a.text) && !!args[k + 1] && /^global$/i.test(args[k + 1].text))));
  if (global) return refuse(env, 'npm-global', `npm ${w.w || 'with a command the fence cannot read'} with -g, --global or --location=global writes npm's global folder, which lies outside this run's worktree and outputs folder.`, ALT_WRITE);
  for (let k = 0; k < args.length; k++) {
    const a = args[k], m = !a.dyn && /^(?:--prefix?|-C)(?:=([\s\S]*))?$/.exec(a.text);
    if (m) late(env, 'npm', m[1] ? part(a, m[1]) : args[++k] || null, 'npm --prefix');
  }
  if (env.st.npmPrefix) late(env, 'npm', unknownWord('(the npm_config_prefix folder)'), 'npm --prefix');
}
// Partwise's own CLI (bin/partwise.mjs through node or bun, the partwise command, and npx, pnpx, bunx, npm exec, pnpm
// dlx and yarn running it): its pause, resume and stop verbs write the pause switch and the run records, so a run
// never calls them; a verb word the fence cannot read may be one of them
const CONTROL_VERBS = new Set(['pause', 'resume', 'stop']);
const PARTWISE_SCRIPT = /^partwise(?:\.(?:mjs|cjs|js))?$/i;
const PARTWISE_NAMES = ['partwise', 'partwise.mjs', 'partwise.cjs', 'partwise.js'];
const controlVerb = (w) => !!w && !w.dyn && CONTROL_VERBS.has(w.text.toLowerCase());
// the verb comes from the piped words when xargs runs the CLI with none (echo resume | xargs partwise)
const verbFed = (args, env) => controlVerb(args[0]) || (!!env.xargs && !args.length);
// a name the shell or Windows may turn into partwise.mjs: a wildcard or { } list that can match it, or an 8.3 short
// name (a ~ in it), which can stand for any long name
const mayName = (base) => base.includes('~') || braces(base).some((b) => { const re = wildRe(b.replace(/[{}]/g, '*')); return PARTWISE_NAMES.some((n) => re.test(n)); });
function partwiseScript(env, script, rest) {
  if (!script) return;
  // a script the fence cannot name given a control verb may be bin/partwise.mjs (node $S pause)
  if (script.dyn) { if (verbFed(rest, env)) H.partwise(rest, env); return; }
  const t = script.text.replace(/[\\/]+$/, '');
  // the file name as Windows opens it: no stream name (partwise.mjs::$DATA) and no trailing dots or spaces
  let base = t.slice(Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\')) + 1);
  if (base.indexOf(':') > 0) base = base.slice(0, base.indexOf(':'));
  base = base.replace(/[. ]+$/, '');
  if (PARTWISE_SCRIPT.test(base) || (verbFed(rest, env) && /[*?[\]{}~]/.test(base) && mayName(base))) H.partwise(rest, env);
}
H.partwise = H['partwise.mjs'] = H['partwise.js'] = H['partwise.cjs'] = (args, env) => {
  const v = args[0];
  if (v ? v.dyn || CONTROL_VERBS.has(v.text.toLowerCase()) : !!env.xargs) refuse(env, 'control-verb', "Partwise's pause, resume or stop verb would write the pause switch or the run records, Partwise's own control files, which a run may not change.", ALT_CONTROL);
};
// deno eval code is read as node code is; otherwise deno's options may take the next word as a value, a global flag
// may stand before run and Deno 2 runs a bare file name, so every word that is no option is read as the script it may
// be (deno run -A bin/partwise.mjs resume, deno -q run ..., deno bin/partwise.mjs resume)
H.deno = (args, env) => {
  if (args[0] && args[0].text === 'eval') { const c = args.slice(1).find((x) => !x.text.startsWith('-')); if (c) evalCode(env, 'js', c.text, 'node'); }
  else for (let k = 0; k < args.length; k++) if (args[k].dyn || !args[k].text.startsWith('-')) partwiseScript(env, args[k], args.slice(k + 1));
};
H.python = H.pythonw = H.py = (args, env) => {
  for (let i = 0; i < args.length; i++) {
    const t = args[i].text;
    if (/^-[A-Za-z]*c$/.test(t)) return evalCode(env, 'py', args[i + 1] ? args[i + 1].text : '', 'python');
    if (/^-c./.test(t)) return evalCode(env, 'py', t.slice(2), 'python');
    if (t === '-m') return;
    if (t === '-W' || t === '-X') { i++; continue; }
    if (t === '-') break;
    if (!t.startsWith('-')) return;
  }
  for (const s of env.stdin) evalCode(env, 'py', s, 'python');
};
// searches: the pattern of grep (egrep, fgrep) and rg is the text it looks for, not a file, so it is marked as no read
// (pat): every -e or --regexp value, else the first operand when neither -e, --regexp, -f nor --file gives the patterns
// (GNU grep and rg take options after operands too). Files, -f and --file pattern files, globs and every other word
// stay reads. An option the fence does not know may take the next word as its value, so then no word counts as a
// pattern; so does an rg mode that searches for no pattern (--files, --type-list).
// A search marks a pattern only when the whole command of the call has the one plain shape plainSearch allows
// (st.plain), and only in that command itself (depth 0). No list of shell forms decides it: any other command, however
// it is built (a variable, a runner, xargs, find -exec, a second command, nested code, cmd), marks none, so every word
// of it is read as a plain read reads it.
const GREP_SEARCH = {
  prefix: true, flags: 'abcEFGHhIiLlnoPqRrsTUuVvwxyZz0123456789', vals: 'ABCDdefm',
  longs: ['after-context', 'basic-regexp', 'before-context', 'binary', 'binary-files', 'byte-offset', 'color', 'colour', 'context', 'count', 'dereference-recursive', 'devices', 'directories', 'exclude', 'exclude-dir', 'exclude-from', 'extended-regexp', 'file', 'files-with-matches', 'files-without-match', 'fixed-strings', 'group-separator', 'help', 'ignore-case', 'include', 'initial-tab', 'invert-match', 'label', 'line-buffered', 'line-number', 'line-regexp', 'max-count', 'no-filename', 'no-group-separator', 'no-ignore-case', 'no-messages', 'null', 'null-data', 'only-matching', 'perl-regexp', 'quiet', 'recursive', 'regexp', 'silent', 'text', 'unix-byte-offsets', 'version', 'with-filename', 'word-regexp'],
  longVals: ['after-context', 'before-context', 'binary-files', 'context', 'devices', 'directories', 'exclude', 'exclude-dir', 'exclude-from', 'file', 'group-separator', 'include', 'label', 'max-count', 'regexp'],
  none: [],
};
const RG_SEARCH = {
  prefix: false, flags: 'abcFHhIiLlNnoPpqSsUuVvwxz0.', vals: 'ABCdEefgjMmrTt',
  longs: ['after-context', 'auto-hybrid-regex', 'before-context', 'binary', 'block-buffered', 'byte-offset', 'case-sensitive', 'color', 'colors', 'column', 'context', 'context-separator', 'count', 'count-matches', 'crlf', 'debug', 'dfa-size-limit', 'encoding', 'engine', 'field-context-separator', 'field-match-separator', 'file', 'files', 'files-with-matches', 'files-without-match', 'fixed-strings', 'follow', 'generate', 'glob', 'glob-case-insensitive', 'heading', 'help', 'hidden', 'hostname-bin', 'hyperlink-format', 'iglob', 'ignore-case', 'ignore-file', 'ignore-file-case-insensitive', 'include-zero', 'invert-match', 'json', 'line-buffered', 'line-number', 'line-regexp', 'max-columns', 'max-columns-preview', 'max-count', 'max-depth', 'max-filesize', 'maxdepth', 'mmap', 'multiline', 'multiline-dotall', 'no-auto-hybrid-regex', 'no-binary', 'no-block-buffered', 'no-byte-offset', 'no-column', 'no-config', 'no-context-separator', 'no-crlf', 'no-encoding', 'no-filename', 'no-fixed-strings', 'no-follow', 'no-glob-case-insensitive', 'no-heading', 'no-hidden', 'no-ignore', 'no-ignore-dot', 'no-ignore-exclude', 'no-ignore-file-case-insensitive', 'no-ignore-files', 'no-ignore-global', 'no-ignore-messages', 'no-ignore-parent', 'no-ignore-vcs', 'no-include-zero', 'no-invert-match', 'no-json', 'no-line-buffered', 'no-line-number', 'no-max-columns-preview', 'no-messages', 'no-mmap', 'no-multiline', 'no-multiline-dotall', 'no-one-file-system', 'no-pcre2', 'no-pcre2-unicode', 'no-pre', 'no-require-git', 'no-search-zip', 'no-stats', 'no-text', 'no-trim', 'no-unicode', 'null', 'null-data', 'one-file-system', 'only-matching', 'passthru', 'passthrough', 'path-separator', 'pcre2', 'pcre2-version', 'pre', 'pre-glob', 'pretty', 'quiet', 'regex-size-limit', 'regexp', 'replace', 'search-zip', 'smart-case', 'sort', 'sort-files', 'sortr', 'stats', 'text', 'threads', 'trim', 'type', 'type-add', 'type-clear', 'type-list', 'type-not', 'unicode', 'unrestricted', 'version', 'vimgrep', 'with-filename', 'word-regexp'],
  longVals: ['after-context', 'before-context', 'color', 'colors', 'context', 'context-separator', 'dfa-size-limit', 'encoding', 'engine', 'field-context-separator', 'field-match-separator', 'file', 'generate', 'glob', 'hostname-bin', 'hyperlink-format', 'iglob', 'ignore-file', 'max-columns', 'max-count', 'max-depth', 'max-filesize', 'maxdepth', 'path-separator', 'pre', 'pre-glob', 'regex-size-limit', 'regexp', 'replace', 'sort', 'sortr', 'threads', 'type', 'type-add', 'type-clear', 'type-not'],
  none: ['files', 'generate', 'help', 'pcre2-version', 'type-list', 'version'],
};
// The one plain command shape (plainSearch). A call whose whole command has it is one search the fence reads exactly as
// the shell hands it on, so its pattern is no read. The characters themselves rule out what a shell may do to a command
// line; no list of forms does:
// - Every word is plain text (letters, digits and . _ - / = : , + @ %) or one quoted string: a single-quoted one, or a
//   double-quoted one with no $, backquote, backslash or !. Nothing is glued to a word, so no word holds a variable,
//   command output, a wildcard, a brace, the home shortcut, an escape or a backslash-newline, and there is no
//   redirect, comment, group, ; & && || or second line.
// - The command is one pipeline. Its first command is a bare grep, egrep, fgrep or rg, also with .exe, in lower case
//   and unquoted, so no assignment, runner, path or call operator comes before it. Each later command is a bare head,
//   tail, sort, uniq, wc or cut, which only print text.
// - PowerShell: the first command is a bare rg or grep (also with .exe), and a later one may also be Select-Object
//   -First N. A native program gets its words as Windows PowerShell hands them on, so the words are stricter: a bare
//   word holds no comma (a,b is an array, two words) and starts with a letter, digit, . _ or / (not @, which
//   splats), and an option holds only letters, digits and hyphens (Windows PowerShell splits -A1.5 into -A1 and .5,
//   drops a bare --, and --% stops parsing); a quoted string is not empty (Windows PowerShell drops an empty one) and
//   holds only those characters and spaces, a single-quoted one also backslashes but not at its end (a backslash
//   before the closing quote Windows PowerShell adds escapes that quote), and it does not start with @, so an MSYS
//   program such as Git's grep, which expands wildcards, braces and ~, takes quotes off its own words and reads a word
//   @<file> as a file of more words, gets the text as typed.
const SEARCH_FIRST = { bash: /^(?:grep|egrep|fgrep|rg)(?:\.exe)?$/, ps: /^(?:grep|rg)(?:\.exe)?$/ };
const SEARCH_FILTERS = new Set(['head', 'tail', 'sort', 'uniq', 'wc', 'cut']);
const PLAIN_CHAR = /[A-Za-z0-9._\-\/=:,+@%]/;
const PS_BARE = /^(?:[A-Za-z0-9._\/][A-Za-z0-9._\-\/=:+@%]*|--?[A-Za-z0-9][A-Za-z0-9-]*)$/;
const PS_DOUBLE = /^[A-Za-z0-9._\-\/=:,+@% ]+$/;
const PS_SINGLE = /^[A-Za-z0-9._\-\/=:,+@% \\]*[A-Za-z0-9._\-\/=:,+@% ]$/;
const quotedPlain = (body, q, ps) => (ps ? body[0] !== '@' && (q === "'" ? PS_SINGLE : PS_DOUBLE).test(body)
  : !/[\0-\x08\n-\x1f\x7f]/.test(body) && (q === "'" || !/[$`\\!]/.test(body)));
const plainFilter = (s, ps) => !s[0].quoted && (SEARCH_FILTERS.has(s[0].text)
  || (ps && s.length === 3 && /^select-object$/i.test(s[0].text) && !s[1].quoted && /^-first$/i.test(s[1].text) && !s[2].quoted && /^\d+$/.test(s[2].text)));
// true when the whole command of a Bash (mode bash) or PowerShell (mode ps) call has the one plain shape; one pass
function plainSearch(src, mode) {
  const ps = mode === 'ps';
  if (typeof src !== 'string' || (!ps && mode !== 'bash')) return false;
  const segs = [[]];
  for (let i = 0, n = src.length; i < n;) {
    const c = src[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    const seg = segs[segs.length - 1];
    if (c === '|') { if (!seg.length) return false; segs.push([]); i++; continue; }
    let w;
    if (c === "'" || c === '"') {
      const j = src.indexOf(c, i + 1);
      if (j < 0 || !quotedPlain(src.slice(i + 1, j), c, ps)) return false;
      w = { text: src.slice(i + 1, j), quoted: true };
      i = j + 1;
    } else {
      let j = i;
      while (j < n && PLAIN_CHAR.test(src[j])) j++;
      w = { text: src.slice(i, j), quoted: false };
      if (j === i || (ps && !PS_BARE.test(w.text))) return false;
      i = j;
    }
    if (i < n && src[i] !== ' ' && src[i] !== '\t' && src[i] !== '|') return false;   // something glued to the word
    seg.push(w);
  }
  if (!segs[segs.length - 1].length || segs[0][0].quoted || !SEARCH_FIRST[mode].test(segs[0][0].text)) return false;
  return segs.slice(1).every((s) => plainFilter(s, ps));
}
function searchPatterns(args, spec, env) {
  if (!env.st.plain || env.depth > 0) return;
  const ops = [], pats = [];
  let given = false;   // -e, --regexp, -f or --file gives the patterns: every operand is a file
  for (let i = 0; i < args.length; i++) {
    const a = args[i], t = a.text;
    if (t === '--' && !a.dyn) { ops.push(...args.slice(i + 1)); break; }
    if (t.length < 2 || t[0] !== '-') { ops.push(a); continue; }
    if (a.dyn) return;
    if (t[1] === '-') {
      const eq = t.indexOf('=');
      const typed = (eq < 0 ? t.slice(2) : t.slice(2, eq)).toLowerCase();
      const name = spec.prefix ? longName(typed, spec.longs) : typed;
      if (!spec.longs.includes(name) || spec.none.includes(name)) return;
      if (name === 'regexp' || name === 'file') given = true;
      if (eq >= 0) { if (name === 'regexp') pats.push(a); continue; }
      if (spec.longVals.includes(name)) { i++; if (name === 'regexp' && args[i]) pats.push(args[i]); }
      continue;
    }
    for (let k = 1; k < t.length; k++) {
      const c = t[k];
      if (spec.vals.includes(c)) {
        if (c === 'e' || c === 'f') given = true;
        const glued = k < t.length - 1;
        if (!glued) i++;
        if (c === 'e' && (glued || args[i])) pats.push(glued ? a : args[i]);
        break;
      }
      if (!spec.flags.includes(c)) return;
    }
  }
  if (!given && ops.length) pats.push(ops[0]);
  for (const p of pats) p.pat = true;
}
// A recursive search reads whole each folder it names and the folder it runs in (with no file named it searches
// there): grep, egrep or fgrep with -r or -R in an option cluster, --recursive or --dereference-recursive (or a prefix
// grep takes), -d recurse or --directories=recurse, or a word the fence cannot read (it may be one of them); rg always.
// Each word then counts as a folder read whole for the state folder (stateKind), as the Grep tool's path does.
function wholeSearch(args, env, grep) {
  const rec = !grep || args.some((a) => {
    const t = a.text;
    if (a.dyn) return true;
    if (/(?:^|=|^-d)recurse$/i.test(t)) return true;
    if (t.startsWith('--')) { const n = longName(t.slice(2).split('=')[0].toLowerCase(), GREP_SEARCH.longs); return n === 'recursive' || n === 'dereference-recursive'; }
    return t.length > 1 && t[0] === '-' && /[rR]/.test(t);
  });
  if (!rec) return;
  for (const a of args) a.whole = 'state';
  readOf(env, literal('.'), null, false, 'state');
}
H.grep = H.egrep = H.fgrep = (args, env) => { wholeSearch(args, env, true); searchPatterns(args, GREP_SEARCH, env); };
H.rg = (args, env) => { wholeSearch(args, env, false); searchPatterns(args, RG_SEARCH, env); };
const SEARCHES = new Set(['grep', 'egrep', 'fgrep', 'rg']);
// ForEach-Object (%, and foreach in a pipeline) calls a member on each object it is fed when it is given a member name
// (the first word by position, or -MemberName): Kill or Terminate stops every process it is fed, by name as much as by
// ID, and a member name the fence cannot read (a variable, a ( ) group) may be either. foreach followed by a ( ) group
// is PowerShell's loop statement, not the cmdlet.
PS_SPECS['foreach-object'] = { slots: ['member'], names: { membername: 'member', argumentlist: 'v', args: 'v', inputobject: 'v', begin: 'v', process: 'v', end: 'v', remainingscripts: 'v', parallel: 'v', throttlelimit: 'v', timeoutseconds: 'v' }, sw: ['asjob', 'usenewrunspace'] };
const STOP_MEMBER = /^(?:kill|terminate)$/i;
const PS_FOREACH_STOP = /\.\s{0,8}foreach\s{0,8}\(\s{0,8}(?:['"]\s{0,8}(?:kill|terminate)\s{0,8}['"]|[$(])/i;   // .ForEach('Kill'), .ForEach($m)
// Kill or Terminate called by a quoted name or through .Invoke(): $_."Kill"(), $_.'Terminate'(), $_.Kill.Invoke()
const PS_MEMBER_STOP = /\.\s{0,8}(?:(['"])\s{0,8}(?:kill|terminate)\s{0,8}\1\s{0,8}(?:\(|\.\s{0,8}invoke\s{0,8}\()|(?:kill|terminate)\s{0,8}\.\s{0,8}invoke\s{0,8}\()/i;
// a method named by a variable or an expression, called as PowerShell calls a method (no space before the "("):
// $_.$m(), $_.('Ki' + 'll')(), $_.$m.Invoke(); it may be Kill
const PS_DYN_CALL = /\.(?:\$[A-Za-z_][\w:]{0,64}|\([^()]{0,256}\))(?:\(|\.invoke\()/i;
H['foreach-object'] = H['%'] = H.foreach = (args, env, name) => {
  if (env.mode !== 'ps' || (name === 'foreach' && args[0] && args[0].text.startsWith('('))) return;
  const m = ofKind(psBind(args, PS_SPECS['foreach-object']), 'member')[0];
  if (m && !m.dyn) {   // a service or OS stopping member, judged as the same method called by name (see psStopCalls)
    const t = m.text.toLowerCase();
    if (/^(?:stop|pause)service$/.test(t) || (/^(?:stop|pause)$/.test(t) && env.st.svcText)) return stop(env, 'service', 'A service stopping method');
    if (/^win32shutdown(?:tracker)?$/.test(t) || (/^(?:shutdown|reboot)$/.test(t) && env.st.osText)) return stop(env, 'shutdown', 'An OS shutdown method');
  }
  if (!m || !(m.dyn || STOP_MEMBER.test(m.text))) return;
  stop(env, inLoop(env) ? 'loop' : 'call', m.dyn ? 'A ForEach-Object member the fence cannot read' : 'A .Kill() or .Terminate() method');
};
// a service object's stopping methods and the OS object's shutdown methods, called plainly, by a quoted name, through
// .Invoke() or by .ForEach('name'): StopService and PauseService (a CIM or WMI Win32_Service) anywhere, Stop and Pause
// (a ServiceController's) wherever the code names a service (Get-Service, gsv, ServiceController, Win32_Service: a
// Stopwatch's or a timer's .Stop() in code naming no service passes), Win32Shutdown and Win32ShutdownTracker anywhere,
// and Shutdown and Reboot wherever the code names the OS (Win32_OperatingSystem)
const psCall = (names) => new RegExp(`\\.\\s{0,8}(['"]?)\\s{0,8}(?:${names})\\s{0,8}\\1\\s{0,8}(?:\\(|\\.\\s{0,8}invoke\\s{0,8}\\()|\\.\\s{0,8}foreach\\s{0,8}\\(\\s{0,8}['"]\\s{0,8}(?:${names})\\s{0,8}['"]`, 'i');
const PS_SERVICE_CALL = psCall('stopservice|pauseservice');
const PS_STOP_CALL = psCall('stop|pause');
const PS_OS_CALL = psCall('win32shutdown|win32shutdowntracker');
const PS_SHUTDOWN_CALL = psCall('shutdown|reboot');
const SERVICE_TEXT = /service|\bgsv\b/i;
const OS_TEXT = /operatingsystem/i;
function psStopCalls(env, src) {
  const st = env.st;
  if (SERVICE_TEXT.test(src)) st.svcText = true;
  if (OS_TEXT.test(src)) st.osText = true;
  if (PS_SERVICE_CALL.test(src) || (st.svcText && PS_STOP_CALL.test(src))) stop(env, 'service', 'A service stopping method');
  if (PS_OS_CALL.test(src) || (st.osText && PS_SHUTDOWN_CALL.test(src))) stop(env, 'shutdown', 'An OS shutdown method');
}
const MEMBER_CALLERS = new Set(['foreach-object', '%', 'foreach']);
// ---------- kill-not-own: stop commands ----------
// A stop names a process of its own only by one literal PID, outside any loop and pipe, that ctx.ownPids holds (never 0
// to 4), or by kill-port with ports of the run's lease (both checked in CHECKS against ctx). The fence itself lists no
// processes: the worker gives ownPids.
const PID_RE = /^\+?[0-9]{1,10}$/;
const PORT_TOOLS = new Set(['lsof', 'netstat', 'ss', 'fuser', 'get-nettcpconnection', 'get-netudpendpoint']);
const PORT_TEXT = /\b(?:lsof|netstat|ss|fuser|get-nettcpconnection|get-netudpendpoint)\b/i;
const FILE_TEXT = /(?:^|[\s;&|(])(?:cat|type|gc|get-content|head|tail|more|less|read)(?=[\s;&|)]|$)|^\s{0,8}<|\.pid\b/i;
const PS_KILL_CALL = /\.\s{0,8}(?:kill|terminate)\s{0,8}\(/i;
const FOREACH_CALL = /\.\s{0,8}(?:foreach|where)\s{0,8}\(/i;
const stop = (env, form, label, word) => add(env, { kind: 'stop', form, label, word });
const inLoop = (env) => env.st.loop > 0;
// what a target word that is no literal text holds: a port lookup, a file read or other command output, a brace list
// (several PIDs), or a variable
function heldForm(x) {
  const subs = (x.subs || []).map((s) => (typeof s === 'string' ? s : (s && s.arith) || '')).join('\n');
  if (subs) return PORT_TEXT.test(subs) ? 'port' : FILE_TEXT.test(subs) ? 'pid-file' : 'output';
  return x.brace ? 'several' : 'variable';
}
// one stop command and its targets: denied inside a loop or a pipe, and unless the targets are one literal PID above 0
function stopTargets(env, label, targets, piped) {
  if (inLoop(env)) return stop(env, 'loop', label);
  if (piped || env.xargs) return stop(env, env.portFed ? 'port' : 'pipe', label);
  for (const x of targets) if (x.dyn) return stop(env, heldForm(x), label, x);
  for (const x of targets) {
    if (/^-0*1$/.test(x.text)) return stop(env, 'all', label, x);
    if (/^(?:-[0-9]+|\+?0+)$/.test(x.text)) return stop(env, 'group', label, x);
  }
  for (const x of targets) if (!PID_RE.test(x.text)) return stop(env, 'name', label, x);
  if (targets.length > 1) return stop(env, 'several', label, targets[1]);
  // one literal PID: CHECKS holds it against ctx.ownPids (the run's own process tree), and PIDs 1 to 4 never pass
  if (targets.length === 1) add(env, { kind: 'stop', form: 'pid', label, word: targets[0], ports: [Number(targets[0].text)] });
}
// kill (bash's builtin and the kill program): the first word may name a signal (-9, -KILL, -s KILL, -n 9, --signal
// KILL); -l and -L list signals; -- ends the options; signal 0 only checks that a process lives, so it stops nothing
H.kill = (args, env) => {
  const first = args[0] && !args[0].dyn ? args[0].text : null;
  if (first !== null && /^-(?:l|L|-list|-table)$/.test(first)) return;
  let i = 0, sig = null;
  if (first === '-s' || first === '-n' || first === '--signal') { sig = args[1] && !args[1].dyn ? args[1].text : '?'; i = 2; }
  else if (first !== null && first.startsWith('--signal=')) { sig = first.slice(9); i = 1; }
  else if (first !== null && /^-[A-Za-z0-9+]/.test(first)) { sig = first.slice(1); i = 1; }
  if (args[i] && !args[i].dyn && args[i].text === '--') i++;
  if (sig !== null && /^0+$/.test(sig)) return;
  stopTargets(env, 'kill', args.slice(i), false);
};
// Stop-Process (kill, spps): -Id by position or name; -Name and -InputObject pick processes by name or object, and
// piped input binds to -InputObject; the common parameters' aliases (-ea 0, -ev e) take their own values
const PS_COMMON_ALIAS = { ea: 'v', wa: 'v', infa: 'v', ev: 'v', wv: 'v', iv: 'v', ov: 'v', ob: 'v', pv: 'v', proga: 'v' };
PS_SPECS['stop-process'] = { slots: ['id'], names: { id: 'id', processname: 'name', name: 'name', inputobject: 'input', ...PS_COMMON_ALIAS }, sw: ['force', 'passthru', 'vb', 'db', 'wi', 'cf'] };
H['stop-process'] = (args, env) => {
  const b = psBind(args, PS_SPECS['stop-process']);
  const names = ofKind(b, 'name'), input = ofKind(b, 'input');
  if (!inLoop(env) && !env.pipeIn && !env.xargs) {
    if (names.length) return stop(env, 'name', 'Stop-Process');
    if (input.length) { const x = input.find((w) => w.dyn); return stop(env, x ? heldForm(x) : 'name', 'Stop-Process', x); }
  }
  stopTargets(env, 'Stop-Process', [...ofKind(b, 'id'), ...b.loose], env.pipeIn);
};
// taskkill: /PID <pid> once, with /T and /F; /IM and /FI pick by name or filter, /S, /U and /P name another computer
// or user; Git Bash's //pid and a - switch read as /pid
const WIN_SW = /^(?:\/{1,2}|-)([A-Za-z?]+)(?::([\s\S]*))?$/;
H.taskkill = (args, env) => {
  if (inLoop(env)) return stop(env, 'loop', 'taskkill');
  const pids = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.dyn) return stopTargets(env, 'taskkill', [a], false);
    const m = WIN_SW.exec(a.text);
    const sw = m ? m[1].toLowerCase() : '';
    if (sw === 'f' || sw === 't') continue;
    if (sw === '?') return;
    if (sw === 'pid') { const v = m[2] ? part(a, m[2]) : args[++i]; if (v) pids.push(v); continue; }
    if (sw === 'im') return stop(env, 'name', 'taskkill');
    if (sw === 'fi') return stop(env, 'filter', 'taskkill');
    return stop(env, sw === 's' || sw === 'u' || sw === 'p' ? 'remote' : 'unknown', 'taskkill');
  }
  stopTargets(env, 'taskkill', pids, false);
};
// tskill <pid or name> [/SERVER:<name>] [/ID:<session>] [/A] [/V]
H.tskill = (args, env) => {
  const targets = [];
  for (const a of args) {
    const m = !a.dyn && WIN_SW.exec(a.text);
    if (!m) { targets.push(a); continue; }
    const sw = m[1].toLowerCase();
    if (sw === '?') return;
    if (sw === 'a' || sw === 'v' || sw === 'id') continue;
    return stop(env, inLoop(env) ? 'loop' : sw === 'server' ? 'remote' : 'unknown', 'tskill');
  }
  stopTargets(env, 'tskill', targets, false);
};
// stops by name (pkill, killall, skill) and of every process (killall5): never one the run can name as its own
for (const [k, form] of [['pkill', 'name'], ['killall', 'name'], ['skill', 'name'], ['killall5', 'all']]) H[k] = (args, env) => stop(env, inLoop(env) ? 'loop' : form, k);
// wmic with delete or terminate, a CIM or WMI Terminate method, and removing a process instance. wmic on a service
// (service, sysdriver, or path win32_service, win32_baseservice or win32_systemdriver) with delete or a call of
// StopService, PauseService, Delete or a method the fence cannot read stops a service (service); wmic on the OS (os or
// path win32_operatingsystem) calling Shutdown, Reboot, Win32Shutdown, Win32ShutdownTracker or a method the fence
// cannot read shuts the computer down (shutdown). Other wmic service and os calls (list, get, call startservice) pass.
const WMIC_SERVICE = new Set(['service', 'sysdriver', 'win32_service', 'win32_baseservice', 'win32_systemdriver']);
const WMIC_OS = new Set(['os', 'win32_operatingsystem']);
const SERVICE_METHODS = /^(?:stopservice|pauseservice|delete)$/;
const SHUTDOWN_METHODS = /^(?:shutdown|reboot|win32shutdown|win32shutdowntracker)$/;
H.wmic = (args, env) => {
  const ws = args.map((x) => x.text.toLowerCase());
  const k = ws.indexOf('call');
  const method = k < 0 || !args[k + 1] ? '' : args[k + 1].dyn ? null : ws[k + 1];
  if (ws.some((t) => WMIC_SERVICE.has(t)) && (ws.includes('delete') || method === null || SERVICE_METHODS.test(method))) return stop(env, 'service', 'wmic');
  if (ws.some((t) => WMIC_OS.has(t)) && (method === null || SHUTDOWN_METHODS.test(method))) return stop(env, 'shutdown', 'wmic');
  // wmic process (or path win32_process) call create starts a program outside the run tree (see H.schtasks)
  if ((ws.includes('process') || ws.includes('win32_process')) && method === 'create') return refuse(env, 'process-create', `wmic process call create starts a program, ${LAUNCH_WHY}.`, ALT_LAUNCH);
  if (ws.includes('stdregprov') && method === null) return refuse(env, 'reg', "wmic calls a StdRegProv method whose name the fence cannot read, which may change the Windows registry, and that lies outside this run's worktree and outputs folder.", ALT_WRITE);   // regWriter reads named ones
  if (ws.some((t) => t === 'delete' || t === 'terminate') || (args.some((x) => x.dyn) && ws.includes('process'))) stop(env, inLoop(env) ? 'loop' : 'wmi', 'wmic');
};
// Invoke-CimMethod and Invoke-WmiMethod (icim, iwmi): Terminate stops a process (wmi), StopService or PauseService a
// service (service), and Shutdown, Reboot, Win32Shutdown or Win32ShutdownTracker the computer (shutdown), whether the
// method is given by -MethodName, -Name, -MethodName:x or position. A method name the fence cannot read (a variable or
// an expression after -MethodName or -Name, or any such word when neither is given) may be any of them (call).
const METHOD_PARAM = /^-(?:m(?:e(?:t(?:h(?:o(?:d(?:n(?:a(?:m(?:e)?)?)?)?)?)?)?)?)?|name)(?=:|$)/i;
H['invoke-cimmethod'] = H['invoke-wmimethod'] = (args, env) => {
  const named = (re) => args.some((x) => !x.dyn && re.test(x.text.toLowerCase().replace(/^-[a-z]+:(?=.)/, '').replace(/^['"]|['"]$/g, '')));
  if (named(/^(?:stopservice|pauseservice)$/)) return stop(env, 'service', 'A CIM or WMI method');
  if (named(SHUTDOWN_METHODS)) return stop(env, 'shutdown', 'A CIM or WMI method');
  // StdRegProv's own Set...Value names write a registry key whatever the class word says (a class name the call
  // joins or holds in a variable); with StdRegProv named, regWriter reads its other writers too
  if (named(REG_SET_VALUE)) return refuse(env, 'reg', "A CIM or WMI StdRegProv Set...Value method writes a registry key, and the Windows registry lies outside this run's worktree and outputs folder.", ALT_WRITE);
  if (args.some((x) => /(?:^|:)terminate$/i.test(x.text))) return stop(env, inLoop(env) ? 'loop' : 'wmi', 'A CIM or WMI method');
  const k = args.findIndex((x) => METHOD_PARAM.test(x.text));
  const m = k < 0 ? null : /^-[A-Za-z]+:./.test(args[k].text) ? args[k] : args[k + 1];
  if (k < 0 ? args.some((x) => x.dyn) : !m || m.dyn) stop(env, inLoop(env) ? 'loop' : 'call', 'A CIM or WMI method whose name the fence cannot read');
};
H['remove-ciminstance'] = H['remove-wmiobject'] = (args, env) => {
  if (env.pipeIn || args.some((x) => x.dyn || /win32_process/i.test(x.text))) stop(env, inLoop(env) ? 'loop' : 'wmi', 'A CIM or WMI removal');
};
// fuser -k stops every process that uses a file, or a port (3000/tcp)
H.fuser = (args, env) => {
  if (!args.some((x) => !x.dyn && (/^-[a-z0-9]*k[a-z0-9]*$/.test(x.text) || x.text === '--kill'))) return;
  const port = args.some((x) => /^[0-9]*\/(?:tcp|udp)$|^(?:tcp|udp)$/i.test(x.text));
  stop(env, inLoop(env) ? 'loop' : port ? 'port' : 'filter', 'fuser -k');
};
// services, shutdown and sign-out stop processes the run does not own: Stop-Service (spsv), Suspend-Service and
// Restart-Service, Set-Service with -Status Stopped or Paused (or a status the fence cannot read), sc (sc.exe in
// PowerShell, where sc alone is Set-Content) with stop, pause, config or delete, net and net1 with stop or pause,
// shutdown (any switch but /?), Restart-Computer, Stop-Computer and logoff
for (const k of ['stop-service', 'suspend-service', 'restart-service']) H[k] = (args, env, name) => stop(env, 'service', name);
H['set-service'] = (args, env) => {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const m = !a.dyn && a.qAt !== 0 && /^-([A-Za-z]+)(?::([\s\S]*))?$/.exec(a.text);
    if (!m || m[1].length < 3 || !'status'.startsWith(m[1].toLowerCase())) continue;
    const v = m[2] !== undefined ? part(a, m[2]) : args[i + 1];
    if (!v || v.dyn || !/^(?:running)$/i.test(v.text.trim())) return stop(env, 'service', 'Set-Service');
  }
};
const verbOf = (args) => { const x = args.find((w) => w.dyn || !/^[-/]/.test(w.text)); return !x ? '' : x.dyn ? null : x.text.toLowerCase(); };
// sc takes a computer name (\\name) before its verb: the verb is the word after it (a backslash word counts as one)
H['sc-exe'] = (args, env) => {
  const k = args.findIndex((w) => w.dyn || !/^[-/]/.test(w.text));
  const v = verbOf(k >= 0 && !args[k].dyn && args[k].text.startsWith('\\') ? args.slice(k + 1) : args);
  if (v === null || /^(?:stop|pause|config|delete|failure|sdset|control)$/.test(v)) stop(env, 'service', 'sc');
};
H.net = H.net1 = (args, env, name) => { const v = verbOf(args); if (v === null || v === 'stop' || v === 'pause') stop(env, 'service', name); };
H.shutdown = (args, env) => { if (!(args.length === 1 && !args[0].dyn && /^[-/]\?$/.test(args[0].text))) stop(env, 'shutdown', 'shutdown'); };
for (const k of ['restart-computer', 'stop-computer']) H[k] = (args, env, name) => stop(env, 'shutdown', name);
H.logoff = (args, env) => stop(env, 'logoff', 'logoff');
// kill-port <port>... (also --port or -p with a, b or a,b; --method or -m takes a value): its ports are checked in
// CHECKS against the run's lease; a port word the fence cannot read is kept as null
H['kill-port'] = (args, env) => {
  if (inLoop(env)) return stop(env, 'loop', 'kill-port');
  if (env.xargs) return stop(env, 'port', 'kill-port');
  const ports = [];
  const take = (x) => {
    if (!x || x.dyn) { ports.push(null); return; }
    for (const p of x.text.split(',')) if (p !== '') ports.push(/^[0-9]{1,5}$/.test(p) ? Number(p) : null);
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i], t = a.dyn ? '' : a.text;
    if (t === '--port' || t === '-p') { take(args[++i]); continue; }
    if (t.startsWith('--port=')) { take(part(a, t.slice(7))); continue; }
    if (t === '--method' || t === '-m') { i++; continue; }
    if (t === '--' || t === '--verbose' || t === '-v' || t.startsWith('--method=')) continue;
    if (t.length > 1 && t[0] === '-' && !/^-[0-9]/.test(t)) return stop(env, 'unknown', 'kill-port', a);
    take(a);
  }
  add(env, { kind: 'stop', form: 'lease', label: 'kill-port', ports });
};
// package runners: kill-port behind npx, pnpx, bunx, npm exec or x, pnpm dlx or exec, yarn dlx or exec and bun x (at
// any @version, after the runner's own options; npx -c code is read as a script) is judged as kill-port; other
// packages are not read
const pkgName = (t) => cmdName(t.replace(/^(.[^@]*)@.*$/, '$1'));
function pkgRun(args, env) {
  let opts = true;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    // a word the fence cannot read may be the package (partwise, given a control verb after it) or an option: both
    if (a.dyn) { if (verbFed(args.slice(i + 1), env)) H.partwise(args.slice(i + 1), env); continue; }
    const t = a.text;
    if (opts && t === '--') { opts = false; continue; }
    if (opts && (t === '-c' || t === '--call' || t.startsWith('--call='))) {
      const code = t.startsWith('--call=') ? t.slice(7) : args[i + 1] ? args[i + 1].text : '';
      if (code) nested(env, code, WIN ? 'cmd' : 'bash', 'npx');
      return;
    }
    if (opts && (t === '-p' || t === '--package')) { i++; continue; }
    if (opts && t.length > 1 && t[0] === '-') continue;
    if (pkgName(t) === 'kill-port') H['kill-port'](args.slice(i + 1), env, 'kill-port');
    else if (pkgName(t) === 'partwise') H.partwise(args.slice(i + 1), env);
    return;
  }
  // under xargs with no package word, the package and its words come from the pipe (echo partwise resume | xargs npx)
  if (env.xargs) H.partwise([], env);
}
H.npx = H.pnpx = H.bunx = (args, env) => pkgRun(args, env);
const PKG_SUBS = { npm: ['exec', 'x'], pnpm: ['dlx', 'exec'], yarn: ['dlx', 'exec'], bun: ['x', 'exec'] };
for (const [m, subs] of Object.entries(PKG_SUBS)) {
  H[m] = (args, env) => {
    const i = args.findIndex((x) => x.dyn || !x.text.startsWith('-'));
    if (i < 0 || args[i].dyn) return;
    const w = args[i].text.toLowerCase();
    if (subs.includes(w)) pkgRun(args.slice(i + 1), env);
    else if (m !== 'npm' && (pkgName(w) === 'kill-port' || pkgName(w) === 'partwise')) pkgRun(args.slice(i), env);
  };
}
// npm config set, delete, edit and fix (also npm c, conf or confi, and npm set) write an npm config file: the user
// one by default, the global one with -g, a file named by --userconfig or --globalconfig, or the .npmrc of the
// project folder npm finds above the current one. None of them is a literal path the fence can check, so each is
// refused. A word that may be an option's value does not end the search for the command word, and a command or
// subcommand word the fence cannot read is refused the same way (it may be config set).
const NPM_CONFIG = new Set(['config', 'c', 'conf', 'confi']);
const NPM_WRITES = new Set(['set', 'delete', 'rm', 'unset', 'edit', 'fix']);
function npmWords(args, from) {
  const out = [];
  for (let i = from; i < args.length; i++) {
    const a = args[i];
    if (!a.dyn && a.text.startsWith('-')) continue;
    out.push({ i, w: a.dyn ? null : a.text.toLowerCase() });
    const prev = i > from ? args[i - 1] : null;
    if (!(prev && (prev.dyn || (prev.text.startsWith('-') && !prev.text.includes('='))))) break;
  }
  return out;
}
const npmRun = H.npm;
H.npm = (args, env, name) => {
  // npm pack --pack-destination <folder> writes the package tarball there
  for (let k = 0; k < args.length; k++) {
    const a = args[k], m = !a.dyn && /^--pack-destination(?:=([\s\S]*))?$/.exec(a.text);
    if (m) late(env, 'npm', m[1] ? part(a, m[1]) : args[++k] || null, 'npm pack --pack-destination');
  }
  npmPrefix(args, env);
  const cmd = npmWords(args, 0).find((x) => x.w === null || x.w === 'set' || NPM_CONFIG.has(x.w));
  const sub = !cmd || cmd.w === null || cmd.w === 'set' ? cmd : npmWords(args, cmd.i + 1).find((x) => x.w === null || NPM_WRITES.has(x.w));
  if (!sub) return npmRun(args, env, name);
  if (sub.w === null) return refuse(env, 'npm-config', 'npm with a command or config subcommand the fence cannot read may write an npm config file outside what this run may change.', ALT_UNRESOLVED);
  refuse(env, 'npm-config', `npm config ${sub.w} writes an npm config file (the user one unless told otherwise), which lies outside what this run may change.`, ALT_WRITE);
};
const PKG_RUNNERS = new Set(['npx', 'pnpx', 'bunx', ...Object.keys(PKG_SUBS)]);
// the stop commands, by canonical name, with the label a reason gives them
const STOPS = new Map([['kill', 'kill'], ['stop-process', 'Stop-Process'], ['taskkill', 'taskkill'], ['tskill', 'tskill'], ['pkill', 'pkill'], ['killall', 'killall'], ['skill', 'skill'], ['killall5', 'killall5'], ['wmic', 'wmic'], ['invoke-cimmethod', 'A CIM or WMI method'], ['invoke-wmimethod', 'A CIM or WMI method'], ['remove-ciminstance', 'A CIM or WMI removal'], ['remove-wmiobject', 'A CIM or WMI removal'], ['fuser', 'fuser -k'], ['kill-port', 'kill-port']]);
// ---------- targets ----------
const DEVICE_RE = /^(?:con|prn|aux|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)(?:\.[^\\/]*)?$/i;
const NUL_RE = /^nul(?:\.[^\\/]*)?:?$/i;
// the spellings Windows opens as a plain drive path. \\?\C:\x and \\.\C:\x (a device path), \\?\UNC\<host>\C$\x
// and \\.\UNC\<host>\C$\x, and an admin share \\<host>\C$\x all name C:\x, either slash, any case. Any host counts:
// localhost, 127.0.0.1, the machine's own name and its addresses all reach this machine, and the fence cannot tell
// which host is this one, so it reads every admin share as the local drive (errs safe). plainDrive gives that plain
// path, or the text unchanged; another share (\\host\share\x) or device path (\\?\Volume{...}\x) stays as written.
// keyOf compares through it, and the target fence reads a name through it (textKind, placeCd), so every program,
// not only the known writers, meets the protected target under these spellings. The write rules still count every
// UNC and device path as outside (classify), so a known writer stays denied with any of them.
const DRIVE_FORMS = /^[\\/]{2}(?:[?.][\\/]+(?:([A-Za-z]):|unc[\\/]+[^\\/]+[\\/]+([A-Za-z])\$)|(?![?.][\\/])[^\\/]+[\\/]+([A-Za-z])\$)(?=[\\/]|$)/i;
function plainDrive(t) {
  if (!WIN || typeof t !== 'string' || t.length < 4) return t;
  const m = DRIVE_FORMS.exec(t);
  return m ? `${(m[1] || m[2] || m[3]).toUpperCase()}:${t.slice(m[0].length) || '\\'}` : t;
}
const keyOf = (p) => (WIN ? plainDrive(p).toLowerCase().replace(/\//g, '\\') : p);
function within(root, p) {
  const a = keyOf(root), b = keyOf(p);
  return b === a || b.startsWith(a.endsWith(P.sep) ? a : a + P.sep);
}
// PowerShell's session drives (Env:, Variable:, Function:, Alias:) and their providers hold no files
const PS_SESSION = new Set(['env', 'environment', 'variable', 'function', 'alias']);
const PS_NULL_RE = /\$(?:null|\{null\})/gi;
// { skip } for a null device or a stream, { bad: why } when the target cannot count as inside, else { abs, glob }
function classify(word, base, mode) {
  if (!word) return { bad: 'unresolved' };
  if (word.psub) return { skip: true };
  let t = word.text;
  if (word.nul) {
    // PowerShell's $null expands to nothing: "$null\x" is \x, and a word that is only $null is the null device. When
    // the $null texts in the word are not all expansions (a quoted '$null' too), the path cannot be told.
    const hits = t.match(PS_NULL_RE) || [];
    if (hits.length !== word.nul) return { bad: 'unresolved' };
    t = t.replace(PS_NULL_RE, '');
    if (t === '') return { skip: true };
  }
  const lo = t.toLowerCase();
  if (lo === '/dev/null' || lo === '$null' || NUL_RE.test(lo) || lo === '\\\\.\\nul' || lo === '//./nul') return { skip: true };
  if (lo === '/dev/stdout' || lo === '/dev/stderr' || lo === '/dev/fd/1' || lo === '/dev/fd/2') return { skip: true };
  if (word.home) return { bad: 'home' };
  if (word.dyn || t === '') return { bad: 'unresolved' };
  if (mode === 'ps') {
    // a provider path: FileSystem:: (also Microsoft.PowerShell.Core\FileSystem::) names the path after the ::, a
    // session provider holds no files, and any other provider cannot be followed
    const pm = /^(?:[A-Za-z0-9_.]+[\\/])?([A-Za-z][A-Za-z0-9_.]*)::([\s\S]*)$/.exec(t);
    if (pm) {
      const prov = pm[1].toLowerCase();
      if (prov !== 'filesystem') return PS_SESSION.has(prov) ? { skip: true } : { bad: 'unresolved' };
      t = pm[2];
      if (t === '') return { bad: 'unresolved' };
    }
    // a drive named by more than one letter (a New-PSDrive drive, Temp:, HKCU:): its root cannot be told here
    const dm = /^([^\\/:]{2,}):/.exec(t);
    if (dm) return PS_SESSION.has(dm[1].toLowerCase()) ? { skip: true } : { bad: 'unresolved' };
  }
  if (/^[\\/]{2}[?.][\\/]/.test(t) || /^\/dev\//i.test(t)) return { bad: 'device' };
  if (/^[\\/]{2}/.test(t)) return { bad: 'unc' };
  if (/^[A-Za-z]:(?![\\/])/.test(t)) return { bad: 'drive-relative' };
  let raw = t;
  if (WIN && mode === 'bash') { const m = /^\/([A-Za-z])(?=\/|$)/.exec(raw); if (m) raw = `${m[1]}:${raw.slice(2) || '/'}`; }
  // PowerShell's -Path and cmd expand wildcards even inside quotes
  const glob = !!word.glob || (mode === 'ps' && /[*?[]/.test(t)) || (mode === 'cmd' && /[*?]/.test(t));
  if (glob && raw.slice(raw.search(/[*?[]/)).split(/[\\/]/).includes('..')) return { bad: 'unresolved' };
  let abs;
  if (P.isAbsolute(raw) && (!WIN || /^[A-Za-z]:/.test(raw))) abs = P.resolve(raw);
  else if (base && base.path) abs = P.resolve(base.path, raw);
  else return { bad: base && base.home ? 'home' : 'unresolved' };
  if (WIN && DEVICE_RE.test(P.basename(abs))) return { bad: 'device' };
  return { abs, glob };
}
// whether a path exists (true), is missing (false: no entry, or a file where a folder should be) or cannot be told
// (null: no access, a loop); lstat, so a link that dangles still exists. Kept in memo for the call.
function present(p, memo) {
  const key = 'e' + keyOf(p);
  let v = memo.get(key);
  if (v === undefined) {
    try { v = fs.lstatSync(p, { throwIfNoEntry: false }) !== undefined; } catch (e) { v = e && (e.code === 'ENOENT' || e.code === 'ENOTDIR') ? false : null; }
    memo.set(key, v);
  }
  return v;
}
function realpathOf(p, memo) {
  const key = 'r' + keyOf(p);
  let v = memo.get(key);
  if (v === undefined) { try { v = fs.realpathSync.native(p); } catch { v = null; } memo.set(key, v); }
  return v;
}
// the path with its deepest existing part resolved by realpath (links and junctions followed), or null when that
// cannot be told (a dangling link, a loop, no access, too many parts). The parts are checked from the root down, so
// a deep path that does not exist costs one check past its deepest existing folder (every check is kept in memo).
function realOf(abs, memo) {
  const root = P.parse(abs).root;
  const parts = abs.slice(root.length).split(/[\\/]+/).filter(Boolean);
  const top = present(root, memo);
  if (top === null) return null;
  if (!top) return abs;   // no such drive: judged as written
  let cur = root, k = 0;
  for (; k < parts.length; k++) {
    if (/[*?]/.test(parts[k])) break;   // a wildcard part names no single file: resolve the folder above it
    if (k >= MAX_PARTS) return null;
    const next = P.join(cur, parts[k]);
    const e = present(next, memo);
    if (e === null) return null;
    if (!e) break;
    cur = next;
  }
  const r = realpathOf(cur, memo);
  if (r === null) return null;
  return k < parts.length ? P.join(r, ...parts.slice(k)) : r;
}
const validRoot = (v) => typeof v === 'string' && v.length > 0 && P.isAbsolute(v) && !(WIN && /^[\\/](?![\\/])/.test(v));
const rootOf = (v, memo) => { if (!validRoot(v)) return null; const abs = P.resolve(v); return realOf(abs, memo) || abs; };
function rootsOf(ctx, memo) {
  const out = [];
  for (const v of [ctx.worktree, ctx.env]) { const r = rootOf(v, memo); if (r) out.push(r); }
  return out;
}
// where a call may write: { roots (the worktree, the state folder and the outputs folder, which no delete may take),
// writes (the write roots: the worktree, and the outputs folder when it lies inside the state folder below its top),
// state, worktree }. Inside the state folder only the run's outputs folder is written: the rest holds Partwise's controls.
function fenceOf(ctx, memo) {
  const worktree = rootOf(ctx.worktree, memo), state = rootOf(ctx.env, memo);
  let outputs = rootOf(ctx.outputs, memo);
  if (outputs && !(state && within(state, outputs) && keyOf(state) !== keyOf(outputs))) outputs = null;
  // a worktree cut inside the state folder (a scratch state folder keeps its worktrees in data/worktrees) stays writable
  const wtInState = !!(worktree && state && within(state, worktree) && keyOf(state) !== keyOf(worktree));
  return { roots: [worktree, state, outputs].filter(Boolean), writes: [worktree, outputs].filter(Boolean), state, worktree, outputs, wtInState };
}
// a path's parts as the control checks compare them: lower case, no stream name, no trailing dot or space
const ctlSegs = (p) => p.split(/[\\/]+/).filter(Boolean).map((s) => { const c = s.indexOf(':'); let t = c > 0 ? s.slice(0, c) : s; while (/[. ]$/.test(t) && t.length > 1) t = t.slice(0, -1); return t.toLowerCase(); });
// the worktree's .claude folder (at any depth) and the settings files in it hold the hooks the run's guard depends on
const SETTINGS_RE = /^settings[^\\/]*\.json$/;
function settingsPath(real, c) {
  if (!c.worktree || !within(c.worktree, real)) return false;
  const segs = ctlSegs(real.slice(c.worktree.length));
  for (let i = 0; i < segs.length; i++) {
    if (segs[i] !== '.claude') continue;
    if (i === segs.length - 1 || (i === segs.length - 2 && SETTINGS_RE.test(segs[i + 1]))) return true;
  }
  return false;
}
// git clean: a .git entry (or one the fence cannot tell) in a folder from real up to, not counting, the worktree root
// is a repository of its own, whose config may name a work tree elsewhere
// the repository git finds from a folder (up to the first .git entry: a folder is the repository, a file names
// its gitdir, gitdir: <path> from the file's folder, whose commondir file names the common dir, else the gitdir is
// it), read once per folder per call: { gitdir, common, shared, own } (shared: the common dir is another folder than
// the gitdir, a linked worktree's, or holds worktree records, so other worktrees use its config and branches; own:
// the branch the gitdir's HEAD names, null when detached or unreadable), { unknown } for an entry the fence cannot
// read, null when there is none within MAX_PARTS folders
function gitRepo(dir, memo) {
  const key = 'G' + keyOf(dir);
  if (memo.has(key)) return memo.get(key);
  let rec = null;
  for (let d = dir, n = 0; n < MAX_PARTS; n++) {
    const g = P.join(d, '.git');
    let s;
    try { s = fs.statSync(g, { throwIfNoEntry: false }); } catch (e) { s = e && (e.code === 'ENOENT' || e.code === 'ENOTDIR') ? undefined : null; }
    if (s === null) { rec = { unknown: true }; break; }
    if (s) {
      if (s.isDirectory()) rec = repoRecord(g, g);
      else {
        const text = s.isFile() ? readRecord(g) : null;
        const m = text ? /^gitdir:[ \t]*(.+?)[ \t]*$/m.exec(text) : null;
        if (!m) rec = { unknown: true };
        else {
          const gd = P.resolve(d, m[1]);
          const cd = readRecord(P.join(gd, 'commondir'));
          const line = cd ? cd.split(/\r?\n/)[0].trim() : '';
          rec = repoRecord(gd, line ? P.resolve(gd, line) : gd);
        }
      }
      break;
    }
    const up = P.dirname(d);
    if (up === d) break;
    d = up;
  }
  memo.set(key, rec);
  return rec;
}
function repoRecord(gitdir, common) {
  const head = readRecord(P.join(gitdir, 'HEAD'));
  const m = head ? /^ref:[ \t]*refs\/heads\/(\S+)/m.exec(head) : null;
  let shared = keyOf(gitdir) !== keyOf(common);
  if (!shared) { try { shared = fs.readdirSync(P.join(common, 'worktrees')).length > 0; } catch { shared = false; } }
  return { gitdir, common, shared, own: m ? m[1] : null };
}
// Check 2: git config that writes the repository's own config, and branch moves, in a repository other worktrees
// share (gitRepo): the config write is refused (git-config), and so is a move of any branch but the folder's own
// (git-branch, names compared in any case on Windows) or of one the fence cannot read. A repository nobody else uses
// (a .git folder with no worktree records, as a scratch repository made in the worktree) is left as it was. So
// is a change to the records every worktree reads (git-shared: replace refs, reflogs, unreachable objects, worktree
// records, a shared symbolic ref), and a command that puts the worktree on another branch (onto) is a move of it.
function gitShared(call, e) {
  const what = e.kind === 'git-config' ? 'config' : e.kind === 'git-shared' ? 'records' : 'branches';
  const cl = classify(e.word, e.base, e.mode);
  if (!cl.abs || cl.glob) return deny('write-outside', e.form, `${e.label} works in a folder the fence cannot place, so the repository whose ${what} it changes cannot be told.`, ALT_UNRESOLVED);
  const repo = gitRepo(cl.abs, call.env.memo);
  if (!repo) return null;
  if (repo.unknown) return deny('write-outside', e.form, `${e.label} works in a repository whose .git entry the fence cannot read, so whether other worktrees share its ${what} cannot be told.`, ALT_GIT_SHARED);
  if (!repo.shared) return null;
  if (e.kind === 'git-shared') return deny('write-outside', 'git-shared', `${e.label} changes ${e.what} in ${q(repo.common)}, the records of a repository this worktree shares with the main checkout and other worktrees, which they read too.`, ALT_GIT_SHARED);
  if (e.kind === 'git-config') {
    const wt = e.label.endsWith('--worktree') ? ` (or ${q(P.join(repo.gitdir, 'config.worktree'))} when extensions.worktreeConfig is on, which the fence does not read)` : '';
    return deny('write-outside', 'git-config', `${e.label} writes ${q(P.join(repo.common, 'config'))}${wt}, the config of a repository this worktree shares with the main checkout and other worktrees; a setting there (core.fsmonitor, core.editor, core.hooksPath, an alias) runs in their git commands.`, ALT_GIT_SHARED);
  }
  for (const r of e.refs || []) {
    if (r === '') continue;
    if (r === null) return deny('write-outside', 'git-branch', `${e.label} names a branch the fence cannot read (a variable, or refspecs on standard input), and in a repository other worktrees share a run moves only its own branch.`, ALT_GIT_SHARED);
    if (repo.own && (WIN ? r.toLowerCase() === repo.own.toLowerCase() : r === repo.own)) continue;
    if (e.onto) return deny('write-outside', 'git-branch', `${e.label} would put this worktree on the branch ${q(r)}, so its next commit moves that branch, which is not this worktree's own (${repo.own ? q(repo.own) : 'none: its HEAD is detached or cannot be read'}); the repository is shared with the main checkout and other worktrees, which may have it out or hold it for a merge, so a run moves only its own.`, ALT_GIT_SHARED);
    return deny('write-outside', 'git-branch', `${e.label} would move the branch ${q(r)}, which is not this worktree's own branch (${repo.own ? q(repo.own) : 'none: its HEAD is detached or cannot be read'}); the repository is shared with the main checkout and other worktrees, which may have it out or hold it for a merge, so a run moves only its own.`, ALT_GIT_SHARED);
  }
  return null;
}
function repoBetween(real, c) {
  let d = real;
  for (let n = 0; n < MAX_PARTS && within(c.worktree, d) && keyOf(d) !== keyOf(c.worktree); n++) {
    if (present(P.join(d, '.git'), c.memo) !== false) return true;
    const up = P.dirname(d);
    if (up === d) break;
    d = up;
  }
  return false;
}
function homesOf(memo) {
  const out = [];
  let h = null;
  try { h = os.homedir(); } catch {}
  for (const v of [h, process.env.USERPROFILE, process.env.HOME]) if (validRoot(v)) { const abs = P.resolve(v); out.push(realOf(abs, memo) || abs); }
  return out;
}
// can a wildcard name match name? (a leading dot is matched only by a dot, as shells do)
function globHits(pattern, name) {
  if (pattern.startsWith('*') || pattern.startsWith('?')) { if (name.startsWith('.')) return false; }
  let re = '';
  for (const c of pattern) re += c === '*' ? '.*' : c === '?' ? '.' : c === '[' || c === ']' ? c : c.replace(/[.*+?^${}()|\\]/g, '\\$&');
  try { return new RegExp(`^${re}$`, 'i').test(name); } catch { return true; }
}
// a regex for one wildcard part (* ? [...]); a class that does not compile matches every name, which is then checked
function wildRe(p) {
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '*') re += '[\\s\\S]*';
    else if (ch === '?') re += '[\\s\\S]';
    else if (ch === '[') {
      let j = i + 1;
      if (p[j] === '!' || p[j] === '^') j++;
      if (p[j] === ']') j++;
      while (j < p.length && p[j] !== ']') j++;
      if (j >= p.length) { re += '\\['; continue; }
      const body = p.slice(i + 1, j).replace(/\\/g, '\\\\').replace(/^([!^]?)\]/, '$1\\]');
      re += body[0] === '!' || body[0] === '^' ? `[^${body.slice(1)}]` : `[${body}]`;
      i = j;
    } else re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  try { return new RegExp(`^${re}$`, WIN ? 'i' : ''); } catch { return /[\s\S]?/; }
}
// the existing paths a wildcard target names ([] for none), read folder by folder, so a junction or link the
// wildcard reaches is then followed by realOf; null when that cannot be told (too many, a folder that cannot be read)
const MAX_GLOB = 1000;      // paths one wildcard target may name before it counts as unresolved
const GLOB_READS = 50000;   // folder entries read per call while expanding wildcards
// the names in one folder, read once per call; [] when it does not exist, null when it cannot be read
function listDir(d, c) {
  const key = keyOf(d);
  if (c.dirs.has(key)) return c.dirs.get(key);
  let names = [], dir = null;
  try {
    dir = fs.opendirSync(d);
    for (let ent = dir.readSync(); ent; ent = dir.readSync()) {
      if (--c.reads < 0) { names = null; break; }
      names.push(ent.name);
    }
  } catch (e) {
    names = e && (e.code === 'ENOENT' || e.code === 'ENOTDIR') ? [] : null;
  } finally {
    if (dir) try { dir.closeSync(); } catch {}
  }
  c.dirs.set(key, names);
  return names;
}
function expand(abs, c) {
  const key = keyOf(abs);
  if (c.globs.has(key)) return c.globs.get(key);
  const root = P.parse(abs).root;
  let cur = [root], out = null;
  find: {
    for (const p of abs.slice(root.length).split(/[\\/]+/).filter(Boolean)) {
      if (!/[*?[]/.test(p)) { cur = cur.map((d) => P.join(d, p)); continue; }
      const re = wildRe(p), next = [];
      for (const d of cur) {
        const names = listDir(d, c);
        if (names === null) break find;
        for (const nm of names) if (re.test(nm) && next.push(P.join(d, nm)) > MAX_GLOB) break find;
      }
      cur = next;
      if (!cur.length) break;
    }
    out = cur;
  }
  c.globs.set(key, out);
  return out;
}
const PROTECTED = new Set(['root', 'git', 'drive-root', 'home']);
// why abs may not be written or deleted by this effect, or null when it may
function judgePath(e, abs, glob, c) {
  const real = realOf(abs, c.memo);
  if (real === null) return 'unresolved';
  if (/^[\\/]{2}/.test(real)) return 'unc';
  if (e.kind === 'delete' || e.kind === 'move-src') {
    if (P.dirname(real) === real) return 'drive-root';
    if (c.homes.some((h) => keyOf(h) === keyOf(real))) return 'home';
    if (c.roots.some((r) => within(real, r))) return 'root';
    if (keyOf(P.basename(real)) === '.git' || (glob && globHits(P.basename(abs), '.git'))) return 'git';
  } else if (real.split(/[\\/]+/).some((s) => s.toLowerCase() === '.git')) return 'git';
  // Partwise's controls: the state folder outside this run's outputs folder (and outside a worktree cut inside the
  // state folder, as a scratch state folder holds its data/worktrees), and the worktree's .claude settings
  if (c.state && within(c.state, real) && !(c.outputs && within(c.outputs, real)) && !(c.wtInState && within(c.worktree, real))) return 'control';
  if (settingsPath(real, c)) return 'settings';
  if (!c.writes.some((r) => within(r, real))) return 'outside';
  return null;
}
// why the effect's target may not be written or deleted, or null when it may. A wildcard target is judged by the
// folder above its first wildcard and then by every existing path it names.
function judge(e, c) {
  const cl = classify(e.word, e.base, e.mode);
  if (cl.skip) return null;
  if (cl.bad) return cl.bad;
  const why = judgePath(e, cl.abs, cl.glob, c);
  if (why || !cl.glob) return why;
  const hits = expand(cl.abs, c);
  if (hits === null) return 'unresolved';
  for (const h of hits) { const w2 = judgePath(e, h, false, c); if (w2) return w2; }
  return null;
}

// ---------- secret-read: credential files, keychains, SSH keys and .env files ----------
// Names are lower case and built from pieces where a scanner would read them as a reference.
const jn = (...p) => p.join('');
const SSH_KEY_RE = /^id_(?:rsa|dsa|ecdsa|ed25519)(?:[-._][^\\/]*)?$/;   // a private key name (a .pub name is public)
const ENV_SAMPLES = new Set(['.env.example', '.env.sample', '.env.template']);
const isEnvName = (s) => !ENV_SAMPLES.has(s) && (s === '.env' || s.startsWith('.env.') || (s.length > 4 && s.endsWith('.env')));
const CRED_NAMES = new Set([jn('.git-', 'credentials'), '.netrc', '_netrc', '.pgpass']);   // protected anywhere
const KEY_DIRS = new Set(['.gnupg', '.password-store']);
const KEY_RUNS = [['library', 'keychains'], ['.local', 'share', 'keyrings'], ['microsoft', 'credentials'], ['microsoft', 'protect'], ['microsoft', 'vault']];
// CLI credential and token files under the home folder and under AppData (Roaming or Local); a last '' marks a folder
// whose every entry counts
const HOME_CRED = [
  ['.claude', jn('.cred', 'entials.json')], [jn('.cla', 'ude.json')], ['.config', 'gh', 'hosts.yml'], ['.npmrc'],
  ['.aws', 'credentials'], ['.aws', 'sso', 'cache', ''], ['.aws', 'cli', 'cache', ''],
  ['.config', 'gcloud', 'credentials.db'], ['.config', 'gcloud', 'access_tokens.db'],
  ['.config', 'gcloud', jn('application_default_cred', 'entials.json')], ['.config', 'gcloud', 'legacy_credentials', ''],
  ['.docker', 'config.json'], ['.kube', 'config'],
];
const APPDATA_CRED = [
  ['github cli', 'hosts.yml'], ['gcloud', 'credentials.db'], ['gcloud', 'access_tokens.db'],
  ['gcloud', jn('application_default_cred', 'entials.json')], ['gcloud', 'legacy_credentials', ''],
];
const runOf = (e) => (e[e.length - 1] === '' ? { run: e.slice(0, -1), dir: true } : { run: e, dir: false });
const ALL_RUNS = [...HOME_CRED, ...APPDATA_CRED].map(runOf);
const KIND_TEXT = {
  'cli-credentials': 'a CLI credential or token file',
  keychain: 'a keychain or saved-password store',
  'ssh-key': 'an SSH key or the .ssh folder',
  'env-file': 'a .env file',
  token: "Partwise's per-start server token (runtime/token or runtime/token.<port> in the state folder)",
};
// a wildcard part that also fits an ordinary name is a broad search, judged by its literal parts only
const ORDINARY = ['a.txt', 'index.js', 'readme.md', 'package.json', 'main.py', 'makefile', '.gitignore', 'x'];
const SAMPLES = [
  ['env-file', ['.env', '.env.local', 'prod.env']],
  ['cli-credentials', [...CRED_NAMES]],
  ['ssh-key', ['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'id_ecdsa_sk', 'id_ed25519_sk']],
];
const MAX_READ_LOOKUPS = 4 * MAX_TARGETS;   // read paths followed through links and wildcards per call

// the parts of a path as the fence compares them: either slash, lower case, no stream name (.env:x, .env::$DATA), no
// trailing dot or space (Windows drops them), no empty, . or .. part
function secretSegs(text) {
  const out = [];
  for (const raw of String(text).split(/[\\/]+/)) {
    let s = raw;
    const c = s.indexOf(':');
    if (c >= 0) s = s.slice(0, c);
    let e = s.length;
    while (e > 0 && (s[e - 1] === '.' || s[e - 1] === ' ')) e--;
    if (e > 0) out.push(s.slice(0, e).toLowerCase());
  }
  return out;
}
// an absolute path as { root, segs }: c: for C:\, //server/share for a share, '' for /
function absSegs(abs) {
  const root = P.parse(abs).root;
  return { root: root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(), segs: secretSegs(abs.slice(root.length)) };
}
const wildSeg = (s) => /[*?[]/.test(s);
const tooWild = (s) => s.length > 200 || (s.match(/[*?[]/g) || []).length > 8;   // matched as anything, never tried
const segRes = new Map();
function segRe(p) {
  let re = segRes.get(p);
  if (!re) { re = wildRe(p); if (segRes.size < 512) segRes.set(p, re); }
  return re;
}
// does a part (a wildcard part when glob) fit a literal name?
const segFits = (s, lit, glob) => (glob && wildSeg(s) ? tooWild(s) || segRe(s).test(lit) : s === lit);
const broadSeg = (s) => tooWild(s) || ORDINARY.some((o) => segRe(s).test(o));
// run found in segs as consecutive parts (atEnd: only as the last parts)
function hasRun(segs, run, atEnd, glob) {
  for (let i = atEnd ? segs.length - run.length : 0; i >= 0 && i + run.length <= segs.length; i++) {
    let ok = true;
    for (let k = 0; k < run.length && ok; k++) ok = segFits(segs[i + k], run[k], glob);
    if (ok) return true;
    if (atEnd) break;
  }
  return false;
}
// the protected kind a path's parts name wherever they are, or null; a wildcard part only counts by its literal text,
// and a wildcard last part only when it fits a protected name and no ordinary one
function segsKind(segs, glob) {
  const name = segs.length ? segs[segs.length - 1] : '';
  const lit = glob ? segs.map((s) => (wildSeg(s) ? '' : s)) : segs;
  if (!name.endsWith('.pub') && (lit.includes('.ssh') || SSH_KEY_RE.test(name))) return 'ssh-key';
  if (lit.some((s) => KEY_DIRS.has(s)) || KEY_RUNS.some((r) => hasRun(lit, r, false, false))) return 'keychain';
  if (isEnvName(name)) return 'env-file';
  if (CRED_NAMES.has(name)) return 'cli-credentials';
  if (segs.length >= 2 && lit[segs.length - 2] === 'runtime' && (TOKEN_NAME.test(name) || (glob && wildSeg(name) && !broadSeg(name) && TOKEN_SAMPLES.some((s) => segRe(name).test(s))))) return 'token';
  if (glob && wildSeg(name) && !broadSeg(name)) for (const [kind, names] of SAMPLES) if (names.some((s) => segRe(name).test(s))) return kind;
  return null;
}
// the parts of p below root r, or null when p is not inside r
function under(p, r, glob) {
  if (p.root !== r.root || p.segs.length < r.segs.length) return null;
  for (let k = 0; k < r.segs.length; k++) if (!segFits(p.segs[k], r.segs[k], glob)) return null;
  return p.segs.slice(r.segs.length);
}
// do the parts rel fit the entry run? A ** part (glob only) fits any number of parts, and below a folder entry (dir)
// every part fits. The places reached in run are kept as a set of at most run.length + 1, so this is linear in rel.
function fitsRun(rel, run, dir, glob) {
  let cur = new Set([0]);
  for (const s of rel) {
    const next = new Set();
    for (const k of cur) {
      if (k >= run.length) { if (dir) next.add(k); continue; }
      if (glob && s === '**') { for (let m = k; m <= run.length; m++) next.add(m); continue; }
      if (segFits(s, run[k], glob)) next.add(k + 1);
    }
    if (!next.size) return false;
    cur = next;
  }
  return cur.has(run.length);
}
// a pattern made only of wildcard parts that also fit ordinary names (*, **, *.json) is a broad search
const broadOnly = (segs, glob) => glob && segs.every((s) => wildSeg(s) && broadSeg(s));
// does rel (the parts below a home or AppData folder) name one of the entries? A folder entry counts for the folder
// and everything in it; a broad search below the home or AppData folder names none.
function entryHit(rel, entries, glob) {
  if (broadOnly(rel, glob)) return false;
  for (const e of entries) { const { run, dir } = runOf(e); if (fitsRun(rel, run, dir, glob)) return true; }
  return false;
}
function absKind(abs, sr, glob) {
  const p = absSegs(abs);
  const k = segsKind(p.segs, glob);
  if (k) return k;
  for (const h of sr.home) { const rel = under(p, h, glob); if (rel && entryHit(rel, HOME_CRED, glob)) return 'cli-credentials'; }
  for (const a of sr.app) { const rel = under(p, a, glob); if (rel && entryHit(rel, APPDATA_CRED, glob)) return 'cli-credentials'; }
  for (const s of sr.state || []) { const rel = under(p, s, glob); if (rel && tokenRel(rel, glob)) return 'token'; }
  return null;
}
// below the state folder: the runtime folder itself (a folder read may reach the token) and runtime/token or
// runtime/token.<port>, a wildcard there counting when it can name the token, broad or not; a leading ** fits any parts
// (no part, or the runtime folder itself: **/token can name runtime/token)
const TOKEN_NAME = /^token(?:\.[0-9]{1,5})?$/;
const TOKEN_SAMPLES = ['token', 'token.7310'];   // the token, and the one for the default server port (tools/lib/ports.mjs HQ_SERVER_PORT)
function tokenRel(rel, glob) {
  if (rel[0] === '**' && glob) return rel.length === 1 || tokenRel(rel.slice(1), glob) || tokenRel(['runtime', ...rel.slice(1)], glob);
  const run = rel;
  if (!run.length) return false;
  if (!segFits(run[0], 'runtime', glob)) return false;
  if (run.length === 1) return true;
  if (run.length !== 2) return glob && run.slice(1).some((s) => s === '**');
  const s = run[1];
  return TOKEN_NAME.test(s) || (glob && wildSeg(s) && (tooWild(s) || TOKEN_SAMPLES.some((x) => segRe(s).test(x))));
}
// a folder read whole (a tar member): protected when it is or holds a home or AppData folder or the state folder, or
// lies on the way to a credential entry or a keychain folder there (tar -C ~ .kube archives .kube/config)
function folderKind(abs, sr) {
  const p = absSegs(abs);
  const holds = (r) => r.root === p.root && r.segs.length >= p.segs.length && p.segs.every((s, k) => s === r.segs[k]);
  const onTheWay = (rel, runs) => rel.length > 0 && runs.some((run) => run.length > rel.length && rel.every((s, k) => s === run[k]));
  for (const [roots, runs] of [[sr.home, HOME_CRED.map((e) => runOf(e).run)], [sr.app, APPDATA_CRED.map((e) => runOf(e).run)]]) {
    for (const r of roots) {
      if (holds(r)) return 'cli-credentials';
      const rel = under(p, r, false);
      if (rel && onTheWay(rel, runs)) return 'cli-credentials';
      if (rel && onTheWay(rel, KEY_RUNS)) return 'keychain';
    }
  }
  for (const s of sr.state || []) if (holds(s)) return 'token';
  return null;
}
// a folder the Grep tool or a recursive search reads whole: protected when it is or holds the state folder, whose
// runtime folder holds the token (a search over a home folder stays judged by its text, as before)
function stateKind(abs, sr) {
  const p = absSegs(abs);
  return (sr.state || []).some((r) => r.root === p.root && r.segs.length >= p.segs.length && p.segs.every((s, k) => s === r.segs[k])) ? 'token' : null;
}
const folderOf = (abs, sr, folder) => (folder === 'state' ? stateKind(abs, sr) : folder ? folderKind(abs, sr) : null);
// a literal end whose front is not known: protected when its parts name a protected path, or end in (a folder entry:
// hold) a home or AppData credential entry, as if the unknown front were that folder
function tailKind(tail, glob) {
  const segs = secretSegs(tail);
  const k = segsKind(segs, glob);
  if (k) return k;
  if (broadOnly(segs, glob)) return null;
  for (const { run, dir } of ALL_RUNS) if (hasRun(segs, run, !dir, glob)) return 'cli-credentials';
  return null;
}
// the literal end of a word after its last expansion ($X, ${X}, $(...), `...`, %X%, !X!, ~user): all the fence can read
const EXPANSION_RE = /\$\{[^}]*\}?|\$\(|\$[A-Za-z_][A-Za-z0-9_]*(?::[A-Za-z_][A-Za-z0-9_]*)?|\$[0-9?$!#@*-]|%[^%\s]*%|![A-Za-z_][A-Za-z0-9_]*!|`[^`]*`?|^~[^\\/]*/g;
function tailOf(t) {
  let end = 0;
  const close = t.lastIndexOf(')');
  for (const m of t.matchAll(EXPANSION_RE)) end = Math.max(end, m[0] === '$(' ? (close > m.index ? close + 1 : t.length) : m.index + m[0].length);
  return t.slice(end);
}
// a word with every expansion read as empty: "$HOME/.npmrc$X" and .env$X still name the file when the end is empty
const bareOf = (t) => t.replace(EXPANSION_RE, '');
// a word with each expansion marked by WILD ($( ) up to its last ")")
const WILD = String.fromCharCode(1);
function markAll(t) {
  let out = '', at = 0;
  const close = t.lastIndexOf(')');
  for (const m of t.matchAll(EXPANSION_RE)) {
    if (m.index < at) continue;   // inside an earlier $( )
    out += t.slice(at, m.index) + WILD;
    at = m[0] === '$(' ? (close > m.index ? close + 1 : t.length) : m.index + m[0].length;
  }
  return out + t.slice(at);
}
// a word from its first part that holds literal text on, each expansion after that marked by WILD (an unknown front
// stays any folder, as tailOf reads it), or null when no expansion comes after literal text: "$HOME/.aws/$X" is
// .aws/<WILD>, "$X/$Y/hosts.yml" is null
function wildOf(t) {
  const parts = markAll(t).split(/[\\/]+/);
  const k = parts.findIndex((s) => s.split(WILD).join('') !== '');
  if (k < 0) return null;
  const rest = parts.slice(k).join('/');
  return rest.includes(WILD) ? rest : null;
}
// a part the fence cannot read (WILD) that sits where a protected path goes on may complete it (cat ~/.aws/$X may read
// .aws/credentials, cat ~/.aws/sso/$X a file in .aws/sso/cache, cat ~/.aws/$X/$Y the same, as $X may be .): the folder
// before any such part is a .ssh, keychain or saved-password folder, lies inside a folder entry whose every entry
// counts, or ends with the first parts of a credential entry (.aws, .config/gh, .config, .docker, .kube, .claude,
// AppData's GitHub CLI and gcloud). The kind that folder protects, or null; a folder that only holds such a folder
// deeper down (a worktree under .claude) is none. A folder anywhere before an unknown part lies before the last one
// too, so those tests run once, on the folder before the last; the folder end runs at each unknown part (linear).
const endsWithRun = (segs, p, run, m) => { for (let k = 0; k < m; k++) if (segs[p - m + k] !== run[k]) return false; return true; };
function wildKind(w) {
  const segs = secretSegs(w);
  let last = -1;
  for (let k = 0; k < segs.length; k++) if (segs[k].includes(WILD)) last = k;
  if (last <= 0) return null;
  const lit = segs.slice(0, last);
  const k = segsKind([...lit, WILD], false);
  if (k) return k;
  if (lit[lit.length - 1] === 'runtime') return 'token';
  for (const { run, dir } of ALL_RUNS) if (dir && hasRun(lit, run, false, false)) return 'cli-credentials';
  for (let p = 1; p <= last; p++) {
    if (!segs[p].includes(WILD) || segs[p - 1].includes(WILD)) continue;
    for (const { run, dir } of ALL_RUNS) {
      for (let m = Math.min(dir ? run.length : run.length - 1, p); m >= 1; m--) if (endsWithRun(segs, p, run, m)) return 'cli-credentials';
    }
  }
  return null;
}
// the folder text a cd names (its expansions marked by WILD, a relative one joined to the folder text of the cd before
// it, . and .. resolved) when a part there may complete a protected path (wildKind), else null
function credBase(word, prev) {
  if (!word || typeof word.text !== 'string') return null;
  let t = markAll(word.text);
  if (prev && prev.cred && !/^(?:[\\/~]|[A-Za-z]:|\x01)/.test(t)) t = `${prev.cred}/${t}`;
  const out = [];
  for (const s of t.split(/[\\/]+/)) { if (!s || s === '.') continue; if (s === '..') out.pop(); else out.push(s); }
  const dir = out.join('/');
  return dir && wildKind(`${dir}/${WILD}`) ? dir : null;
}
// the texts one word may name: itself, the value after = (--file=x, X=x), after -Name: and after @ (curl -d @x)
function variantsOf(t) {
  const out = [t];
  const eq = t.indexOf('=');
  if (eq >= 0 && eq < t.length - 1) out.push(t.slice(eq + 1));
  const m = /^-{1,2}[A-Za-z][\w-]{0,64}:(?=.)/.exec(t);
  if (m) out.push(t.slice(m[0].length));
  if (t.length > 1 && t[0] === '@') out.push(t.slice(1));
  return out;
}
// bash brace words (cat ~/.aws/credential{s,}, cat ~/{.aws,x}/credentials): bash expands { } lists before anything
// else, so each alternative is a text the word may name. MAX_BRACES alternatives at most; past that, and for a {x..y}
// range, a group is a part the fence cannot read (WILD). One pass over a text finds or marks its groups (linear).
const MAX_BRACES = 64;
// the first innermost { } group of s that holds a comma, as [open, close], or null
function commaGroup(s) {
  let open = -1, comma = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '{') { open = i; comma = false; } else if (c === '}' && open >= 0) { if (comma) return [open, i]; open = -1; } else if (c === ',' && open >= 0) comma = true;
  }
  return null;
}
// s with each innermost { } group that holds a comma or .. marked as WILD
function wildBraces(s) {
  let out = '', at = 0, open = -1, mark = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '{') { open = i; mark = false; } else if (c === '}' && open >= 0) { if (mark) { out += s.slice(at, open) + WILD; at = i + 1; } open = -1; } else if (open >= 0 && (c === ',' || (c === '.' && s[i + 1] === '.'))) mark = true;
  }
  return out + s.slice(at);
}
function bashBraces(t) {
  let out = [t];
  for (let round = 0; round < 8; round++) {
    const next = [];
    let changed = false;
    for (const s of out) {
      const g = commaGroup(s);
      if (!g) { next.push(s); continue; }
      changed = true;
      const head = s.slice(0, g[0]), tail = s.slice(g[1] + 1);
      for (const alt of s.slice(g[0] + 1, g[1]).split(',')) if (next.push(head + alt + tail) > MAX_BRACES) return [wildBraces(t)];
    }
    out = next;
    if (!changed) break;
  }
  return out.map(wildBraces);
}
// the texts a read's word may name: variantsOf, each through bash brace expansion when bash reads the word
function textsOf(r) {
  const vs = variantsOf(r.word.text);
  if (!r.word.brace || r.mode !== 'bash' || r.code) return vs;
  const out = [];
  for (const v of vs) out.push(...bashBraces(v));
  return out;
}
// where a literal text points: [{ abs }] (one per home folder after cd ~), or [{ tail }] when its folder is not known
// (an unknown cd, a drive-relative path, a share, a PowerShell drive other than the session drives)
function literalPlaces(v, r, sr) {
  let t = v;
  if (r.mode === 'ps') {
    // a provider or a drive the fence cannot place: judged by the part after it and, in case the name before the colon
    // is a file with a stream (.env::$DATA, id_rsa:x), by the whole text
    const pm = /^(?:[A-Za-z0-9_.]+[\\/])?([A-Za-z][A-Za-z0-9_.]*)::([\s\S]*)$/.exec(t);
    if (pm) { const prov = pm[1].toLowerCase(); if (prov !== 'filesystem') return PS_SESSION.has(prov) ? [] : [{ tail: pm[2] }, { tail: t }]; t = pm[2]; }
    const dm = /^([^\\/:]{2,}):/.exec(t);
    if (dm) return PS_SESSION.has(dm[1].toLowerCase()) ? [] : [{ tail: t.slice(dm[0].length) }, { tail: t }];
  }
  if (/^[\\/]{2}[?.][\\/][A-Za-z]:[\\/]/.test(t)) t = t.slice(4);   // a device prefix before a drive path
  if (/^[\\/]{2}/.test(t)) return [{ tail: t.slice(2) }];
  if (/^[A-Za-z]:(?![\\/])/.test(t)) return [{ tail: t.slice(2) }];
  if (WIN && (r.mode === 'bash')) { const m = /^\/([A-Za-z])(?=\/|$)/.exec(t); if (m) t = `${m[1]}:${t.slice(2) || '/'}`; }
  if (P.isAbsolute(t) && (!WIN || /^[A-Za-z]:/.test(t))) return [{ abs: P.resolve(t) }];
  const b = r.base;
  if (b && b.path) return [{ abs: P.resolve(b.path, t) }];
  if (b && b.home && sr.homeAbs.length) return sr.homeAbs.map((h) => ({ abs: P.join(h, t) }));
  return [{ tail: t }];
}
// where a read points, for each text its word may name
function placesOf(r, sr) {
  const w = r.word, out = [];
  const cred = r.base && r.base.cred;   // after a cd into a folder where a protected path goes on (cd ~/.aws)
  for (let v of textsOf(r)) {
    const wild = w.dyn ? wildOf(v) : null;   // a part the fence cannot read after literal text
    if (wild) out.push({ wild });
    if (cred && !r.code && !isAbsText(v) && !/^~(?:[\\/]|$)/.test(v)) out.push(w.dyn ? { wild: `${cred}/${markAll(v)}` } : { tail: `${cred}/${v}` });
    if (r.code) { out.push({ tail: v }); continue; }
    if (r.mode === 'ps') for (const m of v.matchAll(/\$\{([^}]*)\}/g)) if (/[\\/:]/.test(m[1])) out.push(...literalPlaces(m[1], r, sr));   // ${<drive path>} reads that file
    if (w.nul) v = v.replace(PS_NULL_RE, '');
    if (w.dyn) { const a = tailOf(v), b = bareOf(v); out.push({ tail: a }); if (b !== a) out.push({ tail: b }); continue; }
    const lead = /^~(?=$|[\\/])/.test(v);
    if (w.home || lead) {
      const rest = lead ? v.slice(1) : tailOf(v);
      if (sr.homeAbs.length) for (const h of sr.homeAbs) out.push({ abs: P.join(h, rest) }); else out.push({ tail: rest });
      continue;
    }
    out.push(...literalPlaces(v, r, sr));
  }
  return out;
}
const isGlobRead = (r) => !!r.word.toolGlob || !!r.word.glob || (r.mode === 'ps' && /[*?[]/.test(r.word.text)) || ((r.mode === 'cmd' || r.code) && /[*?]/.test(r.word.text));
// the home and AppData folders: ctx.home, ctx.appdata and ctx.localappdata when set, else os.homedir() with USERPROFILE
// and HOME, and APPDATA and LOCALAPPDATA
function secretRoots(ctx) {
  const seen = new Set();
  const list = (vals) => {
    const out = [];
    for (const v of vals) if (validRoot(v)) { const abs = P.resolve(v); if (!seen.has(keyOf(abs))) { seen.add(keyOf(abs)); out.push(abs); } }
    return out;
  };
  let h = null;
  try { h = os.homedir(); } catch {}
  const homeAbs = list(validRoot(ctx.home) ? [ctx.home] : [h, process.env.USERPROFILE, process.env.HOME]);
  const appAbs = list([validRoot(ctx.appdata) ? ctx.appdata : process.env.APPDATA, validRoot(ctx.localappdata) ? ctx.localappdata : process.env.LOCALAPPDATA]);
  const stateAbs = list([ctx.env]);
  return { homeAbs, appAbs, stateAbs, home: homeAbs.map(absSegs), app: appAbs.map(absSegs), state: stateAbs.map(absSegs) };
}
// a bash wildcard part that starts with * or ? does not match a name that starts with a dot
function dotSkip(pattern, hit) {
  const a = pattern.split(/[\\/]+/), b = hit.split(/[\\/]+/);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (/^[*?]/.test(a[i]) && b[i].startsWith('.')) return true;
  return false;
}
function readDeny(r, kind, how) {
  const who = r.label || 'This command';
  const via = how === 'link' ? ', which leads through a link, junction or short name to ' : how === 'disk' ? ', a wildcard that matches '
    : how === 'unknown' ? ', whose part the fence cannot read sits in a folder that holds ' : ': ';
  return deny('secret-read', kind, `${who} would read ${q(r.word.text) || 'its target'}${via}${KIND_TEXT[kind]}, which no run may read.`, kind === 'token' ? ALT_TOKEN : undefined);
}
// the read lookup cap: MAX_READ_LOOKUPS, or ctx.readLookups when that is a whole number below it (a ctx can only lower
// the cap: tests reach it with a few paths)
const lookupCap = (ctx) => {
  const n = ctx ? ctx.readLookups : undefined;
  return Number.isInteger(n) && n >= 0 && n < MAX_READ_LOOKUPS ? n : MAX_READ_LOOKUPS;
};
// every read by its text first (no lookup at all); then each literal path through links, junctions and short names
// (realpath), and each shell wildcard against the disk (bounded); a Glob or Grep pattern is judged by its text only
function secretCheck(call) {
  const sr = secretRoots(call.ctx);
  const later = [];
  for (const r of call.reads) {
    const glob = isGlobRead(r);
    for (const pl of placesOf(r, sr)) {
      const kind = pl.wild !== undefined ? wildKind(pl.wild) : pl.tail !== undefined ? tailKind(pl.tail, glob) : absKind(pl.abs, sr, glob) || (r.folder && !glob ? folderOf(pl.abs, sr, r.folder) : null);
      if (kind) return readDeny(r, kind, pl.wild !== undefined ? 'unknown' : 'literal');
      if (pl.abs !== undefined && !r.word.toolGlob) later.push({ r, abs: pl.abs, glob });
    }
  }
  if (!later.length) return null;
  const env = call.env, memo = env.memo;
  // the home and AppData folders as given and as resolved (a home given through a junction protects its real files too)
  const real = { homeAbs: sr.homeAbs, appAbs: sr.appAbs, home: [...sr.home], app: [...sr.app], state: [...sr.state] };
  let moved = false;
  for (const [from, to] of [[sr.homeAbs, real.home], [sr.appAbs, real.app], [sr.stateAbs, real.state]]) for (const a of from) { const x = realOf(a, memo); if (x && keyOf(x) !== keyOf(a)) { to.push(absSegs(x)); moved = true; } }
  const linked = (abs, folder) => { const x = realOf(abs, memo); return x && (moved || keyOf(x) !== keyOf(abs)) ? absKind(x, real, false) || (folder ? folderOf(x, real, folder) : null) : null; };
  const seen = new Set();
  const cap = lookupCap(call.ctx);
  let budget = cap;
  for (const { r, abs, glob } of later) {
    const key = (glob ? '*' : '') + keyOf(abs);
    if (seen.has(key)) continue;
    seen.add(key);
    // past the cap a read would go unfollowed: the call is refused
    if (--budget < 0) return deny('secret-read', 'lookup-cap', `This command names more paths to follow through links, junctions and wildcards than the fence checks in one call (${cap}); the lookup cap was reached, so it is refused.`, ALT_LOOKUPS);
    if (!glob) { const k = linked(abs, r.folder); if (k) return readDeny(r, k, 'link'); continue; }
    const hits = expand(abs, env);
    // a wildcard it cannot expand would go unread: the call is refused, as a write refuses it (unresolved)
    if (!hits) return deny('secret-read', 'lookup-cap', `This command names a wildcard the fence cannot expand in one call (more than ${MAX_GLOB} names, or a folder it cannot list), so it is refused.`, ALT_LOOKUPS);
    for (const h of hits) {
      if (r.mode === 'bash' && dotSkip(abs, h)) continue;
      const k = absKind(h, real, false) || linked(h);
      if (k) return readDeny(r, k, 'disk');
    }
  }
  return null;
}

// ---------- decisions ----------
const LABEL = {
  write: 'Write', edit: 'Edit', multiedit: 'MultiEdit', notebookedit: 'NotebookEdit', redirect: 'A > redirect',
  'remove-item': 'Remove-Item', 'copy-item': 'Copy-Item', 'move-item': 'Move-Item', 'new-item': 'New-Item', 'rename-item': 'Rename-Item',
  'set-content': 'Set-Content', 'add-content': 'Add-Content', 'out-file': 'Out-File', 'tee-object': 'Tee-Object', 'start-process': 'Start-Process',
  'sed-i': 'sed -i', git: 'git with -C, --work-tree or --git-dir', dotnet: 'A .NET folder delete', node: 'node code', python: 'python code',
  'too-many': 'This command', nested: 'This command', runners: 'This command', 'too-long': 'This command', encoded: 'powershell -EncodedCommand',
  'invoke-expression': 'Invoke-Expression', 'runtime-code': 'PowerShell code made at run time', env: 'env -S', 'new-psdrive': 'New-PSDrive',
  'git-clean': 'git clean', 'git-worktree': 'git worktree', 'control-verb': "Partwise's pause, resume or stop verb",
  'expand-archive': 'Expand-Archive', 'compress-archive': 'Compress-Archive', 'npm-config': 'npm config', 'clear-content': 'Clear-Content',
  'invoke-webrequest': 'Invoke-WebRequest', 'invoke-restmethod': 'Invoke-RestMethod',
  'start-bitstransfer': 'Start-BitsTransfer', 'export-csv': 'Export-Csv', 'export-clixml': 'Export-Clixml', 'start-transcript': 'Start-Transcript',
};
const label = (form) => LABEL[form] || form;
const VERB = { write: 'write', delete: 'delete', 'move-src': 'move' };
const WHY = {
  outside: "outside this run's worktree and the state folder",
  home: 'which names the home folder',
  unc: 'a network (UNC) path',
  device: 'a device path',
  'drive-relative': 'a drive-relative path whose folder cannot be known',
  unresolved: 'which holds a variable, splatted parameters, command substitution, wildcard or piped input the fence cannot resolve',
  git: 'a .git entry, which git keeps for the repository',
  root: 'the worktree, the state folder or the outputs folder itself, or a folder that holds one',
  'drive-root': 'a drive root',
  control: "inside the state folder but outside this run's outputs folder, where Partwise keeps its own controls (the pause switch and modes, the spend ledger, guard records and logs, task records)",
  settings: "a .claude settings file or folder of the worktree, which holds the hooks this run's guard depends on",
};
// the alternative a path decision gives for why (undefined: the family's own)
const altOf = (why, unresolvedAlt) => (vague(why) ? unresolvedAlt : why === 'control' || why === 'settings' ? ALT_CONTROL : undefined);
const UNRES = {
  'too-many': `names more targets than the fence checks in one call (${MAX_TARGETS}).`,
  nested: `nests scripts deeper than the fence reads (${MAX_DEPTH} levels).`,
  runners: `wraps its command in more runners in a row than the fence reads (${MAX_RUNNERS}).`,
  'too-long': 'is longer than the fence reads (1 MB).',
  encoded: 'carries an encoded command the fence cannot read.',
  opaque: 'runs code the fence cannot read (held in a variable, command output or piped text).',
  drive: 'names a drive by one letter, by the name of a session drive (Env, Variable, Function, Alias), or by a name the fence cannot read, so the paths written on it cannot be placed.',
};
const target = (e) => q(e.word ? e.word.text : '') || 'its target';
const reasonOf = (e, why) => `${e.label || label(e.form)} would ${VERB[e.kind]} ${target(e)}, ${WHY[why]}.`;
const vague = (why) => why === 'unresolved' || why === 'drive-relative';
// kill-not-own: what each denied form does (a reason never quotes the command's words)
const STOP_WHY = {
  loop: 'runs inside a loop, so it may stop processes this run cannot name',
  pipe: 'takes its processes from a pipe, which the fence cannot read',
  port: "stops processes by a port the fence cannot check against this run's port lease",
  name: 'picks processes by name, or by a target that is not a process ID',
  filter: 'picks processes by a filter',
  wmi: 'stops processes through WMI or CIM',
  call: 'stops a process through a kill call the fence cannot check',
  'pid-file': 'takes its process ID from a file',
  variable: 'takes its process ID from a variable',
  output: 'takes its process ID from command output',
  all: 'targets every process (-1)',
  group: 'targets a process group (0 or a negative ID)',
  several: 'names more than one process in one command',
  remote: 'targets another computer or user',
  unknown: 'uses an option the fence cannot read',
  'not-own': "names a process ID outside this run's own process tree",
  system: 'names a system process ID (1 to 4)',
  service: 'stops, pauses or changes a service, whose processes this run does not own',
  shutdown: 'shuts down or restarts the computer, which stops every process',
  logoff: 'signs the user out, which stops every process of the session',
};
// the run's port lease from ctx.ports: 'a-b', 'a' or an array of port numbers; anything else means no lease (null)
function leaseOf(v) {
  const ok = (n) => Number.isInteger(n) && n >= 1 && n <= 65535;
  if (typeof v === 'string') {
    const m = /^\s{0,8}([0-9]{1,5})\s{0,8}(?:-\s{0,8}([0-9]{1,5})\s{0,8})?$/.exec(v);
    if (!m) return null;
    const a = Number(m[1]), b = m[2] === undefined ? a : Number(m[2]);
    return ok(a) && ok(b) && a <= b ? (p) => p >= a && p <= b : null;
  }
  if (Array.isArray(v) && v.length > 0 && v.length <= 65535 && v.every(ok)) { const s = new Set(v); return (p) => s.has(p); }
  return null;
}
function leaseWhy(ports, lease) {
  if (!ports || !ports.length) return 'names no port, so the fence cannot tell what it stops.';
  if (ports.some((p) => p === null)) return 'names a port the fence cannot read (a variable, command output or a word that is no port number).';
  if (!lease) return 'stops a port, and this run has no port lease.';
  const outside = ports.find((p) => !lease(p));
  return outside === undefined ? null : `stops port ${outside}, outside this run's port lease.`;
}

// ---------- the target fence: protected targets named by a command that is no known reader ----------
// The places it protects (T): Partwise's controls (the state folder outside this run's outputs folder and a worktree
// cut inside it), the worktree's .claude folder and its settings files, every other worktree git records for the main
// checkout, and the main checkout's .git. Each root is kept as given and as resolved. The other worktrees are read once
// per call, on first need, from git's own records: <main>/.git/worktrees/<name>/gitdir names <worktree>/.git, for main
// in ctx.projectRoot and ctx.projectRootChecked (the worker reads both from the worktree's .git file and git's record).
// Those records (and gitRepo's .git entry, commondir, HEAD and worktrees names for the git config check) are the only file contents the
// fence reads; a record that names this run's worktree, a drive root, or that cannot be read is skipped.
const TARGET_WHY = {
  control: WHY.control,
  settings: WHY.settings,
  worktree: "inside another run's worktree, which only that run changes",
  git: "inside the main checkout's .git folder, which holds the branches, config and worktree records every run shares",
};
function readRecord(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.toString('utf8', 0, n);
  } catch { return null; } finally { if (fd !== null) try { fs.closeSync(fd); } catch {} }
}
function worktreesOf(T) {
  const out = [], seen = new Set();
  const own = (x) => T.worktree.some((w) => keyOf(w) === keyOf(x));
  for (const m of T.mains) {
    const admin = P.join(m, '.git', 'worktrees');
    const names = listDir(admin, T.env);
    if (!names) continue;
    for (const nm of names.slice(0, MAX_RECORDS)) {
      const text = readRecord(P.join(admin, nm, 'gitdir'));
      const line = text ? text.split(/\r?\n/)[0].trim() : '';
      if (!line) continue;
      const wt = P.dirname(P.resolve(P.join(admin, nm), line));
      const real = realOf(wt, T.memo);
      const forms = real && keyOf(real) !== keyOf(wt) ? [wt, real] : [wt];
      if (forms.some((x) => own(x) || P.dirname(x) === x)) continue;
      for (const x of forms) if (!seen.has(keyOf(x))) { seen.add(keyOf(x)); out.push(x); }
    }
  }
  return out;
}
// the folders the target fence reads the known variables as: $HQ_ENV, $HQ_OUTPUTS and $HQ_WORKTREE from ctx, $HOME and
// $USERPROFILE (and a leading ~) from ctx.home, else the OS home folder; each only when it is an absolute path
function fenceVars(c) {
  let h = null;
  try { h = os.homedir(); } catch {}
  const home = validRoot(c.home) ? P.resolve(c.home) : validRoot(h) ? P.resolve(h) : null;
  const vars = { HQ_ENV: c.env, HQ_OUTPUTS: c.outputs, HQ_WORKTREE: c.worktree, HOME: home, USERPROFILE: home };
  for (const k of Object.keys(vars)) if (!validRoot(vars[k])) delete vars[k];
  return vars;
}
function targetPlaces(call) {
  const c = call.ctx, env = call.env, memo = env.memo;
  const forms = (v, real) => { const out = []; if (validRoot(v)) out.push(P.resolve(v)); if (real && !out.some((x) => keyOf(x) === keyOf(real))) out.push(real); return out; };
  const worktree = env.worktree ? forms(c.worktree, env.worktree) : [];
  const state = env.state ? forms(c.env, env.state) : [];
  const outputs = env.outputs ? forms(c.outputs, env.outputs) : [];
  const mains = [], gits = [];
  for (const v of [c.projectRoot, c.projectRootChecked]) {
    if (!validRoot(v)) continue;
    const abs = P.resolve(v);
    for (const m of forms(abs, realOf(abs, memo))) {
      if (mains.some((x) => keyOf(x) === keyOf(m))) continue;
      mains.push(m);
      const g = P.join(m, '.git');
      for (const x of forms(g, realOf(g, memo))) if (!gits.some((y) => keyOf(y) === keyOf(x))) gits.push(x);
    }
  }
  if (!worktree.length && !state.length && !gits.length) return null;
  const vars = fenceVars(c), home = vars.HOME || null;
  const T = { env, memo, worktree, state, outputs, wtInState: !!env.wtInState, mains, gits, vars, home, dirs: new Map(), list: null };
  T.others = () => T.list || (T.list = worktreesOf(T));
  return T;
}
// the protected place p lies in, or null. Another worktree counts only for a path outside this run's worktree.
function guarded(p, T) {
  if (T.state.some((s) => within(s, p)) && !T.outputs.some((o) => within(o, p)) && !(T.wtInState && T.worktree.some((w) => within(w, p)))) return 'control';
  if (T.worktree.some((w) => settingsPath(p, { worktree: w }))) return 'settings';
  if (T.gits.some((g) => within(g, p))) return 'git';
  if (!T.worktree.some((w) => within(w, p)) && T.others().some((o) => within(o, p))) return 'worktree';
  return null;
}
// a word's end the fence can read when its front is not known: the kind of control file it names wherever the front
// points, or null. Control file names alone (modes.json, pause-hold.json, the spend ledger and mark, ...), a .json,
// .jsonl, .lock or token file in a runtime folder, a .jsonl file in a comms folder, tasks/<id>/task.json, and .claude or
// a settings file in it.
const CONTROL_NAMES = new Set(['modes.json', 'pause-hold.json', 'spend-ledger.json', 'spend-mark.json', 'paused-seats.json', 'run-settings.json', 'guard-timeouts.jsonl', 'violations.jsonl', 'proctrees.json', 'port-leases.json']);
function shapeKind(text) {
  const segs = ctlSegs(String(text || ''));
  const n = segs.length;
  if (!n) return null;
  const last = segs[n - 1], up = n >= 2 ? segs[n - 2] : '';
  if (last === '.claude' || (up === '.claude' && SETTINGS_RE.test(last))) return 'settings';
  if (CONTROL_NAMES.has(last)) return 'control';
  if ((up === 'runtime' && (/\.(?:json|jsonl|lock)$/.test(last) || TOKEN_NAME.test(last))) || (up === 'comms' && /\.jsonl$/.test(last))) return 'control';
  if (n >= 3 && last === 'task.json' && segs[n - 3] === 'tasks') return 'control';
  return null;
}
// the texts one word may name: the whole text, each quoted part, each part between spaces, commas, semicolons, pipes,
// brackets and quotes, and in each the value after =, after a -Name: or /SW: prefix, after @, and a path glued to a
// short option (-oC:/x, -o/x)
const NAME_SPLIT = /[\s,;|&<>()[\]{}"'`]+/;
const NAME_TRIM = /^[\s"'`([{<>,;|&]+|[\s"'`)\]}<>,;|&]+$/g;
function nameTexts(t) {
  const out = new Set();
  const put = (raw) => {
    const s = raw.replace(NAME_TRIM, '');
    if (!s || s.length > 4096) return;
    out.add(s);
    const eq = s.indexOf('=');
    if (eq >= 0 && eq < s.length - 1) out.add(s.slice(eq + 1));
    const m = /^(?:-{1,2}|\/)[A-Za-z][\w-]{0,64}:(?=.)/.exec(s);
    if (m) out.add(s.slice(m[0].length));
    if (s.length > 1 && s[0] === '@') out.add(s.slice(1));
    if (s[0] === '-') { const k = s.search(/[A-Za-z]:[\\/]|[\\/]/); if (k > 1) out.add(s.slice(k)); }
  };
  put(t);
  for (const m of t.matchAll(/"([^"\n]{1,4096})"|'([^'\n]{1,4096})'|`([^`\n]{1,4096})`/g)) put(m[1] ?? m[2] ?? m[3]);
  if (NAME_SPLIT.test(t)) for (const s of t.split(NAME_SPLIT)) put(s);
  return out;
}
// $HQ_ENV, $HQ_OUTPUTS, $HQ_WORKTREE, $PWD, $HOME and $USERPROFILE (also as ${X}, $env:X, ${env:X} and %X%, %CD% too) and
// a leading ~ read as the folders they name; { text, rest } with rest true when an expansion the fence cannot know is left
const KNOWN_VAR_RE = /\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}|\$(?:env:)?([A-Za-z_][A-Za-z0-9_]*)|%([A-Za-z_][A-Za-z0-9_]*)%/gi;
const EXPANSION_ONE = new RegExp(EXPANSION_RE.source);
function knownVars(t, dir, T) {
  let s = t.replace(KNOWN_VAR_RE, (m, a, b, c) => {
    const k = String(a || b || c).toUpperCase();
    const v = k === 'PWD' || k === 'CD' ? dir : T.vars[k];
    return typeof v === 'string' && v ? v : m;
  });
  if (T.home && /^~(?=[\\/]|$)/.test(s)) s = T.home + s.slice(1);
  return { text: s, rest: EXPANSION_ONE.test(s) };
}
// realOf, counting the lookups on disk it makes (new memo entries: a path another check already followed costs none)
function realCounted(p, T) {
  const before = T.memo.size;
  const r = realOf(p, T.memo);
  T.spent += T.memo.size - before;
  return r;
}
// the protected place a path names: as written, then (for a wildcard) the folder above its first wildcard part and
// every path the disk expands it to, else (a path with a slash or ~) through links, junctions and short names, else (a
// bare name) in the resolved folder it is named from. 'cap' past the lookup budget.
function placeKind(abs, glob, pathLike, T) {
  const k = guarded(abs, T);
  if (k) return k;
  if (glob) {
    const parts = abs.split(/[\\/]+/);
    const w = parts.findIndex((p) => /[*?[]/.test(p));
    const folder = w > 1 ? parts.slice(0, w).join(P.sep) : P.parse(abs).root;
    const fk = guarded(folder, T);
    if (fk) return fk;
    const hits = expand(abs, T.env);
    if (hits === null) return reachKind(abs, folder, T);
    for (const h of hits) {
      const hk = guarded(h, T);
      if (hk) return hk;
      const r = realCounted(h, T);
      if (T.spent > T.cap) return 'cap';
      if (r && keyOf(r) !== keyOf(h)) { const rk = guarded(r, T); if (rk) return rk; }
    }
    return null;
  }
  let r;
  if (pathLike) r = realCounted(abs, T);
  else {
    const d = P.dirname(abs);
    if (!T.dirs.has(keyOf(d))) T.dirs.set(keyOf(d), realCounted(d, T));
    const rd = T.dirs.get(keyOf(d));
    r = rd ? P.join(rd, P.basename(abs)) : null;
  }
  if (T.spent > T.cap) return 'cap';
  return r && keyOf(r) !== keyOf(abs) ? guarded(r, T) : null;
}
// a wildcard the disk cannot expand (too many paths, a folder it cannot list): protected when a protected root lies at
// or below the folder above its first wildcard part, or, inside the worktree, when a part may match .claude
function reachKind(abs, folder, T) {
  if (T.state.some((s) => within(folder, s)) && !T.outputs.some((o) => within(o, folder))) return 'control';
  if (T.gits.some((g) => within(folder, g))) return 'git';
  if (T.others().some((o) => within(folder, o))) return 'worktree';
  if (T.worktree.some((w) => within(w, abs)) && abs.split(/[\\/]+/).some((p) => p === '**' || (/[*?[]/.test(p) && globHits(p, '.claude')))) return 'settings';
  return null;
}
// a text named from the folder its unit runs in (no expansion, root, drive, provider or ~; a leading $PWD, ${PWD},
// $env:PWD or %CD% taken off), or null
const REL_LEAD = /^(?:\$\{?(?:env:)?PWD\}?|%CD%)(?:[\\/]+|$)/i;
function relText(t) {
  const m = REL_LEAD.exec(t);
  const r = m ? t.slice(m[0].length) || '.' : t;
  return EXPANSION_ONE.test(r) || /^(?:[\\/~]|[A-Za-z][A-Za-z0-9_.]*:)/.test(r) ? null : r;
}
// one text of a named word: { kind, shape } or null (kind 'cap' past the lookup budget). Words are named from the
// unit's folder as the target fence places it (fenceDir: a cd through a known variable counts); under a folder it
// cannot place, a relative name is judged by its literal end joined to the end the cds named (base.tail), so
// modes.json after cd "$X/runtime" or cd "$X", and runtime/modes.json after any cd the fence cannot place, still name
// a control file.
function textKind(s, n, T) {
  const dir = fenceDir(n.base);
  const base = dir ? { path: dir } : n.base;
  let t = s;
  if (EXPANSION_ONE.test(t) || t[0] === '~') {
    const v = knownVars(t, dir, T);
    if (v.rest) {
      // an expansion the fence cannot know is left: judged by its literal end, and by the folder its known front names
      const k = shapeKind(tailOf(v.text));
      if (k) return { kind: k, shape: true };
      const front = plainDrive(v.text.slice(0, v.text.search(EXPANSION_ONE)));
      const cut = Math.max(front.lastIndexOf('/'), front.lastIndexOf('\\'));
      if (cut <= 0) return null;
      const cl = classify({ ...newWord(false), text: front.slice(0, cut) || front.slice(0, 1) }, base, n.mode);
      const fk = cl.abs && !cl.glob ? guarded(cl.abs, T) : null;
      return fk ? { kind: fk, shape: false } : null;
    }
    t = v.text;
  }
  t = plainDrive(t);   // \\?\C:\x, \\.\C:\x and admin shares name C:\x
  const cl = classify({ ...newWord(false), text: t, glob: !!n.word.glob && /[*?[]/.test(t) }, base, n.mode);
  if (!cl.abs) {
    if (dir || (cl.bad !== 'unresolved' && cl.bad !== 'home')) return null;
    const r = relText(t);
    const k = r === null ? null : shapeKind(joinTail(n.base && n.base.tail, r));
    return k ? { kind: k, shape: true } : null;
  }
  const k = placeKind(cl.abs, cl.glob, /[\\/~]/.test(t), T);
  return k ? { kind: k, shape: false } : null;
}
// the prior check: a relative text is also named from every folder the shell may still be in (st.visited: the folders
// before each cd, as a cd may fail, run in a pipe or a subshell, or run in eval or a PowerShell group the caller sees):
// protected when its end there names a control file or .claude settings (shapeKind) and, for a folder the fence
// places, that path lies in a protected place; past MAX_BASES folders, judged by its own end too
const SHAPE_END = /(?:\.jsonl?|\.lock|^\.claude|^token(?:\.[0-9]{1,5})?)$/;
function priorKind(s, n, T) {
  if (!n.prior.length && !n.vfull) return null;
  const r = relText(s);
  if (r === null) return null;
  const segs = ctlSegs(r);
  if (!segs.length || !SHAPE_END.test(segs[segs.length - 1])) return null;
  if (n.vfull) { const k = shapeKind(r); if (k) return { kind: k, shape: true }; }
  for (const b of n.prior) {
    const dir = fenceDir(b);
    if (!dir) { const k = shapeKind(joinTail(b.tail, r)); if (k) return { kind: k, shape: true }; continue; }
    const abs = P.resolve(dir, r);
    if (!shapeKind(abs)) continue;
    const g = guarded(abs, T);
    if (g) return { kind: g, shape: false };
  }
  return null;
}
// every text of every named word, in order; a string in node or python code is judged by its end first (shapeKind), as
// the code may build its front at run time. Past the lookup cap (lookupCap: MAX_READ_LOOKUPS, or a lower
// ctx.readLookups) the call is refused.
function targetCheck(call) {
  const T = targetPlaces(call);
  if (!T) return null;
  if (call.namesFull) return deny('write-outside', 'too-many', `This command names more distinct words than the target fence checks in one call (${MAX_NAMES}).`, ALT_TARGET_LOOKUPS);
  T.cap = lookupCap(call.ctx);
  T.spent = 0;
  const seen = new Set();
  const say = (n, s, hit) => {
    const who = n.verb ? q(n.verb) : 'This command';
    const what = hit.shape ? `whose end names ${hit.kind === 'settings' ? "the worktree's .claude settings" : "one of Partwise's own control files"} wherever its front points` : TARGET_WHY[hit.kind];
    if (n.shadow) return deny('write-outside', 'protected-target', `${who} is a reader by name, but this call may change what that name runs or record what it is given (a function or alias of that name, a PATH change, a trace, a program given by its path, a variable or config key that points it at a program or config the call chose), and it names ${q(s)}, ${what}.`, ALT_FED);
    if (n.fed) return deny('write-outside', 'protected-target', `${who} is a reader, but its output goes to ${n.fed}, which the fence does not follow, and it names ${q(s)}, ${what}.`, ALT_FED);
    return deny('write-outside', 'protected-target', `${who} is no reader the fence knows, and it names ${q(s)}, ${what}.`, ALT_CONTROL);
  };
  for (const n of call.names) {
    const where = `${n.mode}|${baseKey(n.base)}|${n.vg}|${n.word.glob ? 'g' : ''}|`;
    for (const s of nameTexts(n.word.text)) {
      if (n.code) { const k = shapeKind(s); if (k) return say(n, s, { kind: k, shape: true }); }
      if (seen.has(where + s)) continue;
      seen.add(where + s);
      const hit = textKind(s, n, T) || priorKind(s, n, T);
      if (!hit) continue;
      if (hit.kind === 'cap') return deny('write-outside', 'lookup-cap', `This command names more paths to follow through links, junctions and wildcards than the target fence checks in one call (${T.cap} lookups), so it is refused.`, ALT_TARGET_LOOKUPS);
      return say(n, s, hit);
    }
  }
  return null;
}

// the late writes (write-outside:<form>): the late writers (dd of=, sort -o, unzip -d, ..., see late) are
// judged as any write, after the target fence (check 5 runs this when it finds nothing), so a protected target one
// names keeps the target fence's answer
function lateWrites(call) {
  for (const e of call.effects) {
    if (e.kind === 'unres' && e.late) return deny('write-outside', e.form, e.reason, e.alt);   // runtime-code
    if (e.kind !== 'write' || !e.late) continue;
    if (call.noContext) return deny('write-outside', 'no-context', `${e.label || label(e.form)} would ${VERB[e.kind]} ${target(e)}, and this call has no worktree or state folder to check it against.`, ALT_NO_CONTEXT);
    const why = call.judge(e);
    if (why) return deny('write-outside', e.form, reasonOf(e, why), altOf(why, ALT_UNRESOLVED));
  }
  return null;
}

// The ordered checks; the first decision wins. A later fence part appends its own checks at the end.
const CHECKS = [
  // 1. rm-recursive: a recursive delete wherever it points, then a plain delete or a move source that is outside or
  //    protected (a root or a folder holding one, a .git entry, a drive root, the home folder)
  function rmRecursive(call) {
    for (const e of call.effects) {
      if (e.kind !== 'rdelete') continue;
      if (e.form === 'dynamic') return deny('rm-recursive', e.form, 'A command whose name the fence cannot read has a recursive switch, so it may delete a whole folder tree.');
      return deny('rm-recursive', e.form, e.reason || `${label(e.form)} deletes a whole folder tree, which a run may not do wherever it points.`);
    }
    // git clean -d -f: allowed only in a folder inside the worktree (when git finds the repository from that folder,
    // with no repository of its own between the folder and the worktree)
    for (const e of call.effects) {
      if (e.kind !== 'clean') continue;
      const cl = classify(e.word, e.base, e.mode);
      const real = cl.abs && !cl.glob ? realOf(cl.abs, call.env.memo) : null;
      if (real && call.env.worktree && within(call.env.worktree, real) && !/^[\\/]{2}/.test(real) && !(e.found && repoBetween(real, call.env))) continue;
      return deny('rm-recursive', e.form, `${label(e.form)} would delete untracked files and folders in ${target(e)}, which is not inside this run's worktree.`, vague(cl.bad) || !real ? ALT_DELETE_UNRESOLVED : undefined);
    }
    for (const e of call.effects) {
      if (e.kind !== 'delete' && e.kind !== 'move-src') continue;
      if (call.noContext) {
        if (e.kind === 'delete') return deny('rm-recursive', 'no-context', `${label(e.form)} would delete ${target(e)}, and this call has no worktree or state folder to check it against.`, ALT_NO_CONTEXT);
        continue;
      }
      const why = call.judge(e);
      if (!why || (e.kind === 'move-src' && !PROTECTED.has(why))) continue;
      // a plain delete of one of Partwise's controls (or a .claude settings file) is a control write, not a tree delete
      if (e.kind === 'delete' && (why === 'control' || why === 'settings')) return deny('write-outside', 'control-delete', reasonOf(e, why), ALT_CONTROL);
      return deny('rm-recursive', e.form, reasonOf(e, why), altOf(why, ALT_DELETE_UNRESOLVED));
    }
    return null;
  },
  // 2. write-outside: every write target (and every move source) inside the worktree or the outputs folder, and none
  //    of Partwise's own controls; a command refused outright (opaque code, a control verb) answers here too
  function writeOutside(call) {
    for (const e of call.effects) {
      if (e.kind === 'unres' && !e.late) return deny('write-outside', e.form, e.reason || `${label(e.form)} ${UNRES[e.why || e.form]}`, e.alt || (e.why === 'opaque' ? ALT_OPAQUE : ALT_UNRESOLVED));
      if (e.kind === 'git-config' || e.kind === 'git-branch' || e.kind === 'git-shared') { const d = gitShared(call, e); if (d) return d; continue; }
      if ((e.kind !== 'write' && e.kind !== 'move-src') || e.late) continue;
      if (call.noContext) return deny('write-outside', 'no-context', `${e.label || label(e.form)} would ${VERB[e.kind]} ${target(e)}, and this call has no worktree or state folder to check it against.`, ALT_NO_CONTEXT);
      const why = call.judge(e);
      if (why) return deny('write-outside', e.form, reasonOf(e, why), altOf(why, ALT_UNRESOLVED));
    }
    return null;
  },
  // 3. secret-read: a CLI credential file, keychain, SSH key or .env file named by any word or tool path of the call,
  //    judged by its text first, then through links, junctions, short names and shell wildcards on disk
  function secretRead(call) {
    return call.reads.length ? secretCheck(call) : null;
  },
  // 4. kill-not-own: a stop names only what the run can call its own: one literal PID per command outside any loop and
  //    pipe that ctx.ownPids holds (never 0 to 4), or kill-port with every port inside the run's lease (ctx.ports);
  //    no service, shutdown or logoff. The fence lists no processes.
  function killNotOwn(call) {
    let lease;
    for (const e of call.effects) {
      if (e.kind !== 'stop') continue;
      if (e.form === 'pid') {
        const pid = e.ports ? e.ports[0] : NaN, own = call.ctx.ownPids;
        if (!(pid > 4)) return deny('kill-not-own', 'system', `${e.label} ${STOP_WHY.system}; a run stops only what it can name as its own.`);
        if (!Array.isArray(own)) return deny('kill-not-own', 'not-own', `${e.label} names a process ID, and this call carries no list of the run's own processes, so none counts as its own.`);
        if (!own.some((p) => Number.isInteger(p) && p === pid)) return deny('kill-not-own', 'not-own', `${e.label} ${STOP_WHY['not-own']}; a run stops only what it can name as its own.`);
        continue;
      }
      if (e.form !== 'lease') return deny('kill-not-own', e.form, `${e.label} ${STOP_WHY[e.form]}; a run stops only what it can name as its own.`);
      if (lease === undefined) lease = leaseOf(call.ctx.ports);
      const why = leaseWhy(e.ports, lease);
      if (why) return deny('kill-not-own', 'port', `${e.label} ${why}`);
    }
    return null;
  },
  // 5. the target fence (write-outside:protected-target): a Bash or PowerShell command, nested code included, that is
  //    no known reader names none of Partwise's controls, the worktree's .claude settings, another run's worktree or
  //    the main checkout's .git, whatever it does with them; then the late writes (lateWrites)
  function targetFence(call) {
    return (call.names.length || call.namesFull ? targetCheck(call) : null) || lateWrites(call);
  },
];

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'NotebookEdit']);   // these read the file they change
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob']);
const baseOf = (ctx) => (validRoot(ctx.cwd) ? { path: P.resolve(ctx.cwd) } : validRoot(ctx.worktree) ? { path: P.resolve(ctx.worktree) } : { path: null });
// a path a tool reads: Read's file_path, Grep's path (searched whole: see stateKind) and glob, Glob's path and pattern (a wildcard pattern is judged by
// its text only: a broad search stays allowed), and the file Edit, MultiEdit or NotebookEdit changes
function toolRead(st, tool, raw, ctx, glob, folder) {
  const word = { ...newWord(false), text: raw, home: /^~(?:[\\/]|$)/.test(raw), toolGlob: !!glob };
  st.reads.push({ word, base: baseOf(ctx), mode: 'tool', code: false, label: tool, folder: folder || false });
}
// {a,b} alternatives of a Glob or Grep pattern (64 at most; past that each { } group counts as a wildcard)
function braces(p) {
  let out = [p];
  for (let round = 0; round < 8 && out.length <= 64; round++) {
    const next = [];
    let changed = false;
    for (const s of out) {
      const m = /\{([^{}]*,[^{}]*)\}/.exec(s);
      if (!m) { next.push(s); continue; }
      changed = true;
      for (const alt of m[1].split(',')) next.push(s.slice(0, m.index) + alt + s.slice(m.index + m[0].length));
    }
    out = next;
    if (!changed) break;
  }
  return out.length > 64 ? [p.replace(/\{[^{}]*\}/g, '*')] : out;
}
function toolReads(st, tool, input, ctx) {
  const str = (v) => (typeof v === 'string' && v !== '' ? v : null);
  if (tool === 'Read') { const p = str(input.file_path); if (p) toolRead(st, tool, p, ctx, false); return; }
  const dir = str(input.path);
  if (dir) toolRead(st, tool, dir, ctx, false, tool === 'Grep' ? 'state' : false);
  const pat = str(tool === 'Glob' ? input.pattern : input.glob);
  if (pat) for (const g of braces(pat)) toolRead(st, tool, dir && !isAbsText(g) && !/^~(?:[\\/]|$)/.test(g) ? `${dir.replace(/[\\/]+$/, '')}/${g}` : g, ctx, true);
}
// what a call does: { effects (writes, deletes, targets it cannot read), reads (secret-read) }
function effectsOf(tool, input, ctx) {
  const st = { effects: [], reads: [], readKeys: new Set(), names: [], nameKeys: new Set(), namesFull: false, base: baseOf(ctx), stack: [], full: false, loop: 0, runners: 0, plain: false, gitText: false, gitMade: false, cdpath: false, shadow: null, regText: false, regCom: false, npmGlobal: false, npmPrefix: false, fv: null, visited: [], vfull: false, vgen: 0 };
  if (WRITE_TOOLS.has(tool)) {
    const raw = tool === 'NotebookEdit' ? (input.notebook_path ?? input.file_path) : input.file_path;
    const word = typeof raw === 'string' ? { ...newWord(false), text: raw, home: /^~(?:[\\/]|$)/.test(raw) } : { ...newWord(false), dyn: true };
    st.effects.push({ kind: 'write', form: tool.toLowerCase(), word, base: baseOf(ctx), mode: 'tool' });
    if (EDIT_TOOLS.has(tool) && typeof raw === 'string' && raw !== '') toolRead(st, tool, raw, ctx, false);
    return st;
  }
  if (READ_TOOLS.has(tool)) { toolReads(st, tool, input, ctx); return st; }
  const cmd = input.command;
  if (typeof cmd !== 'string' || !cmd.trim()) return st;
  if (cmd.length > MAX_COMMAND) { st.effects.push({ kind: 'unres', form: 'too-long', word: null, base: baseOf(ctx), mode: 'tool' }); return st; }
  const mode = tool === 'Bash' ? 'bash' : 'ps';
  st.plain = plainSearch(cmd, mode);   // searchPatterns marks a pattern only in a command of the one plain shape
  st.gitText = GIT_TREE_TEXT.test(cmd);   // H.git: the call may set where git works some way it does not read
  st.cdpath = CDPATH_TEXT.test(cmd) || cdpathOther(process.env.CDPATH);   // cd: bash may look a name up in CDPATH
  st.shadow = shadowOf(cmd);   // the target fence: readers the call may have changed
  st.regText = regNamed(cmd);   // H.itemProperty and regWriter: the call names the registry somewhere
  st.regCom = regComNamed(cmd);   // scriptHost: the call names WScript.Shell's RegWrite or RegDelete
  st.npmGlobal = NPM_GLOBAL_TEXT.test(cmd);   // npmPrefix: npm's global or location config named somewhere
  st.npmPrefix = NPM_PREFIX_TEXT.test(cmd);   // npmPrefix: npm's prefix config named somewhere
  st.fv = fenceVars(ctx);   // the target fence: the folders a cd names through the known variables (placeCd)
  analyze(cmd, mode, st, 0);
  return st;
}

export function pathDecision(tool, input, ctx) {
  const t = String(tool || '');
  if (t !== 'Bash' && t !== 'PowerShell' && !WRITE_TOOLS.has(t) && !READ_TOOLS.has(t)) return null;
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  try {
    const { effects, reads, names, namesFull } = effectsOf(t, input && typeof input === 'object' ? input : {}, c);
    if (!effects.length && !reads.length && !names.length && !namesFull) return null;
    const memo = new Map();
    const fence = effects.length || names.length || namesFull ? fenceOf(c, memo) : { roots: [], writes: [], state: null, worktree: null, outputs: null, wtInState: false };
    const roots = fence.worktree || fence.state ? [fence.worktree, fence.state].filter(Boolean) : [];
    const env = { ...fence, homes: effects.length ? homesOf(memo) : [], memo, globs: new Map(), dirs: new Map(), reads: GLOB_READS };
    const call = { tool: t, input, ctx: c, effects, reads, names, namesFull, roots, noContext: roots.length === 0, judge: (e) => judge(e, env), env };
    for (const check of CHECKS) { const d = check(call); if (d) return d; }
    return null;
  } catch (e) {
    return deny('write-outside', 'error', `The path fence could not read this ${t} call (${String((e && (e.code || e.name)) || 'error').slice(0, 40)}), so it is refused.`, ALT_UNRESOLVED);
  }
}

export function shellWrites(tool, command, ctx) {
  if ((tool !== 'Bash' && tool !== 'PowerShell') || typeof command !== 'string') return [];
  try {
    const out = new Set();
    for (const e of effectsOf(tool, { command }, ctx && typeof ctx === 'object' ? ctx : {}).effects) {
      if (e.kind !== 'write' || e.form === 'git' || ACL_FORMS.has(e.form)) continue;   // an access rule change writes no file
      const cl = classify(e.word, e.base, e.mode);
      if (cl.abs) out.add(cl.abs);
    }
    return [...out];
  } catch { return []; }
}

export function allowedRoots(ctx) {
  return Object.freeze(rootsOf(ctx && typeof ctx === 'object' ? ctx : {}, new Map()));
}
