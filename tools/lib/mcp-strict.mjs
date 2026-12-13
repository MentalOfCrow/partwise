// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Every run HQ starts gets only the MCP servers HQ lists, never the web-app connectors that come with the
// sign-in. The connectors come with the login, not
// with any settings file, so the only way to keep them out is to tell Claude Code to load MCP servers from HQ's own
// list and nothing else:
//   claude -p ... --strict-mcp-config --mcp-config <tools/lib/hq-mcp.json>      (runner.mjs runWorker, every role)
//   query({ options: { strictMcpConfig: true, mcpServers: <the same list> } })  (the Agent SDK form, mcpOptions)
// The CLI documents the flag: "--strict-mcp-config: Only use MCP servers from --mcp-config, ignoring all other MCP
// configurations"; the Agent SDK's strictMcpConfig "ignores project .mcp.json, user settings, plugin-provided MCP
// servers, and claude.ai connectors".
//
// HQ's list is tools/lib/hq-mcp.json, in the CLI's .mcp.json shape ({ "mcpServers": { <name>: <server config> } }),
// which is also the shape the SDK's mcpServers option takes, so both paths read one file. It ships empty
// ({ "mcpServers": {} }); add a server there when a run needs one.
//
//   HQ_MCP_FILE            the absolute path of tools/lib/hq-mcp.json beside this module
//   mcpConfigPath        that path, or HQ_MCP_CONFIG (tests point a run at a scratch list), resolved absolute
//   mcpArgs              ['--strict-mcp-config', '--mcp-config', mcpConfigPath]: pushed on every claude -p run
//   mcpServers(file?)      the file's mcpServers object (a copy); {} when the file is missing or not JSON (the run
//                          stays strict: a broken list means no server, never the connectors)
//   mcpOptions           { strictMcpConfig: true, mcpServers: mcpServers }: the SDK option equivalent
//   CONNECTOR_TOOL_RE      /^mcp__claude_ai_/i: the name shape of a claude.ai connector tool (mock-claude.mjs lists
//                          a stand-in under it without the flag)
//   connectorTools(tools)  the names in an init event's tools list that are claude.ai connector tools
// Not covered on purpose: the /usage reader stays as it is.
// Node built-ins only: a leaf module.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HQ_MCP_FILE = fileURLToPath(new URL('./hq-mcp.json', import.meta.url));
export const STRICT_FLAG = '--strict-mcp-config';
export const CONFIG_FLAG = '--mcp-config';
export const CONNECTOR_TOOL_RE = /^mcp__claude_ai_/i;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

export function mcpConfigPath() {
  const over = String(process.env.HQ_MCP_CONFIG ?? '').trim();
  return over ? path.resolve(over) : HQ_MCP_FILE;
}
export function mcpArgs() {
  return [STRICT_FLAG, CONFIG_FLAG, mcpConfigPath()];
}
export function mcpServers(file = mcpConfigPath()) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isObj(j?.mcpServers) ? { ...j.mcpServers } : {};
  } catch { return {}; }
}
export function mcpOptions() {
  return { strictMcpConfig: true, mcpServers: mcpServers() };
}
export function connectorTools(tools) {
  return (Array.isArray(tools) ? tools : []).map((t) => String(t ?? '')).filter((t) => CONNECTOR_TOOL_RE.test(t));
}
