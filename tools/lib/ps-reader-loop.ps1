# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (C) 2026 nimbarkparam
# The loop of HQ's long-lived PowerShell reader (tools/lib/ps-reader.mjs has the contract and the wire format): one
# request line in on stdin, one framed answer out on stdout, until stdin ends. The reader starts powershell.exe with a
# one-line -EncodedCommand that reads this file and runs it, so the command line stays short (with the whole
# loop encoded on the command line, the first start in a process held the main thread about 2 s inside the spawn).
# Never admin rights; it runs the caller's read-only scripts and nothing else. Keep it in step with ps-reader.mjs.
$ErrorActionPreference='SilentlyContinue'; $ProgressPreference='SilentlyContinue'; $WarningPreference='SilentlyContinue'
$w=New-Object IO.StreamWriter([Console]::OpenStandardOutput(), (New-Object Text.UTF8Encoding $false))
$r=New-Object IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::ASCII)
$rs=[string][char]30
while ($true) {
  $l=$r.ReadLine(); if ($null -eq $l) { break }
  $p=$l.Split(' '); if ($p.Length -ne 2) { continue }
  $ok='ok'; $t=''
  try { $c=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[1])); $t=(@(& ([ScriptBlock]::Create($c))) | ForEach-Object { [string]$_ }) -join "`n" } catch { $ok='err'; $t='' }
  $w.Write($rs + 'HQ-BEGIN ' + $p[0] + "`n" + $t + "`n" + $rs + 'HQ-END ' + $p[0] + ' ' + $ok + "`n"); $w.Flush()
  $t=$null; $c=$null; [GC]::Collect()
}
