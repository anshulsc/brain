import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowRightLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  ExternalLink,
  FileCode2,
  Globe,
  Loader2,
  Play,
  Plug,
  Puzzle,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Square,
  Webhook,
  XCircle,
} from 'lucide-react';

import {
  orchestrationBridge,
  type OrchBrainMcpConfigInfo,
  type OrchDaemonStatus,
  type OrchDispatch,
  type OrchMcpServerInfo,
  type OrchPluginInfo,
  type OrchWorkspacePort,
} from '@/core/desktop/orchestrationBridge';
import { cx } from '@/core/utils/cx';
import { CostGovernanceCard, type CostGovernanceSummary } from './CostGovernanceCard';
import { HibernationResourcesCard, type HibernationHudStatus } from './HibernationResourcesCard';

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

interface Props {
  workspacePath: string | null;
  dispatch: OrchDispatch | null;
  onOpenFile?: (relPath: string) => void;
  onRequestHandoff?: () => void;
  costSummary?: CostGovernanceSummary | null;
  hibernationStatus?: HibernationHudStatus | null;
  hibernationPending?: boolean;
  onHibernationRefresh?: () => void;
  onHibernateIdle?: () => void;
  onWakeHibernatedResource?: (resourceId: string) => void;
}

export function InspectorDebugPane({
  workspacePath,
  dispatch,
  onOpenFile,
  onRequestHandoff,
  costSummary = null,
  hibernationStatus = null,
  hibernationPending = false,
  onHibernationRefresh,
  onHibernateIdle,
  onWakeHibernatedResource,
}: Props) {
  const [scanNonce, setScanNonce] = useState(0);
  const [portsState, setPortsState] = useState<{
    key: string;
    ports: OrchWorkspacePort[];
  }>({ key: '', ports: [] });
  const [mcpServers, setMcpServers] = useState<OrchMcpServerInfo[]>([]);
  const [mcpProbing, setMcpProbing] = useState(false);
  const [mcpToolServer, setMcpToolServer] = useState('');
  const [mcpToolName, setMcpToolName] = useState('');
  const [mcpToolArgs, setMcpToolArgs] = useState('{}');
  const [mcpToolOutput, setMcpToolOutput] = useState<string | null>(null);
  const [brainMcp, setBrainMcp] = useState<OrchBrainMcpConfigInfo | null>(null);
  const [copiedMcp, setCopiedMcp] = useState(false);
  const [preambleOpen, setPreambleOpen] = useState(false);
  const [daemon, setDaemon] = useState<OrchDaemonStatus | null>(null);
  const [daemonBusy, setDaemonBusy] = useState(false);
  const [plugins, setPlugins] = useState<OrchPluginInfo[]>([]);
  const [pluginOutput, setPluginOutput] = useState<string | null>(null);

  const scanKey = workspacePath ? `${workspacePath}::${String(scanNonce)}` : '';

  useEffect(() => {
    if (!workspacePath || !scanKey) return;
    let active = true;
    void orchestrationBridge()
      .listWorkspacePorts(workspacePath)
      .then((res) => { if (active) setPortsState({ key: scanKey, ports: res }); })
      .catch(() => { if (active) setPortsState({ key: scanKey, ports: [] }); });
    return () => { active = false; };
  }, [scanKey, workspacePath]);

  useEffect(() => {
    let active = true;
    void Promise.all([
      orchestrationBridge().getBrainMcpInfo().catch(() => null),
      orchestrationBridge().listMcpServers(workspacePath, false).catch(() => []),
      orchestrationBridge().daemonControl('status').catch(() => null),
      orchestrationBridge().listPlugins(workspacePath).catch(() => []),
    ]).then(([info, servers, daemonStatus, pluginList]) => {
      if (!active) return;
      setBrainMcp(info);
      setMcpServers(servers);
      setDaemon(daemonStatus);
      setPlugins(pluginList);
    });
    return () => { active = false; };
  }, [workspacePath]);

  const toggleDaemon = (action: 'start' | 'stop'): void => {
    setDaemonBusy(true);
    void orchestrationBridge()
      .daemonControl(action)
      .then((next) => { setDaemon(next); })
      .catch(() => undefined)
      .finally(() => { setDaemonBusy(false); });
  };

  const setPluginCapability = (
    plugin: OrchPluginInfo,
    capability: OrchPluginInfo['grantedCapabilities'][number],
    granted: boolean,
  ): void => {
    const grants = granted
      ? Array.from(new Set([...plugin.grantedCapabilities, capability]))
      : plugin.grantedCapabilities.filter((current) => current !== capability);
    void orchestrationBridge()
      .setPluginEnabled(plugin.id, grants.length > 0, grants)
      .then((updated) => {
        if (!updated) return;
        setPlugins((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      })
      .catch(() => undefined);
  };

  const runPluginCmd = (pluginId: string, commandId: string): void => {
    setPluginOutput('Running plugin command…');
    void orchestrationBridge()
      .runPluginCommand({ pluginId, commandId, workspacePath })
      .then((res) => { setPluginOutput(`${res.ok ? '✓' : '✗'} ${res.output}`); })
      .catch((err: unknown) => { setPluginOutput(err instanceof Error ? err.message : String(err)); });
  };

  const probeMcpServers = (): void => {
    setMcpProbing(true);
    void orchestrationBridge()
      .listMcpServers(workspacePath, true)
      .then((servers) => { setMcpServers(servers); })
      .catch(() => undefined)
      .finally(() => { setMcpProbing(false); });
  };

  const runMcpTool = (): void => {
    try {
      const parsed: unknown = JSON.parse(mcpToolArgs);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        setMcpToolOutput('Tool arguments must be a JSON object.');
        return;
      }
      setMcpToolOutput('Running MCP tool…');
      void orchestrationBridge().callMcpTool({
        workspacePath,
        serverName: mcpToolServer,
        toolName: mcpToolName,
        arguments: parsed as Record<string, unknown>,
      }).then((result) => {
        setMcpToolOutput(`${result.isError ? 'Error: ' : ''}${result.text}`);
      }).catch((error: unknown) => {
        setMcpToolOutput(error instanceof Error ? error.message : String(error));
      });
    } catch {
      setMcpToolOutput('Tool arguments must be valid JSON.');
    }
  };

  const copyBrainMcpConfig = (): void => {
    if (!brainMcp) return;
    void navigator.clipboard.writeText(brainMcp.mcpJsonSnippet).then(() => {
      setCopiedMcp(true);
      window.setTimeout(() => { setCopiedMcp(false); }, 1500);
    }).catch(() => undefined);
  };

  const ports = scanKey && portsState.key === scanKey ? portsState.ports : [];
  const portsLoading = Boolean(scanKey) && portsState.key !== scanKey;
  const refreshPorts = useCallback(() => {
    setScanNonce((n) => n + 1);
  }, []);

  const telemetry = dispatch?.telemetry ?? null;
  const totalContextTokens = telemetry
    ? telemetry.inputTokens + telemetry.cachedTokens
    : 0;
  const contextLimit = telemetry?.contextLimitTokens ?? 200_000;
  const fillPct =
    telemetry && contextLimit > 0
      ? Math.min(100, Math.round((totalContextTokens / contextLimit) * 100))
      : 0;
  const fillTone =
    fillPct >= 85
      ? 'bg-negative text-negative'
      : fillPct >= 65
        ? 'bg-warning text-warning'
        : 'bg-positive text-positive';

  const workspacePorts = ports.filter((p) => p.scope === 'workspace');
  const otherPorts = ports.filter((p) => p.scope !== 'workspace').slice(0, 6);
  const readyMcpServers = mcpServers.filter((server) => server.status === 'ready' && server.tools.length > 0);
  const selectedMcpServer = readyMcpServers.find((server) => server.name === mcpToolServer) ?? null;

  return (
    <div className="flex flex-col gap-3.5 text-xs">
      {/* Context Window & Token Telemetry */}
      <section className="flex flex-col gap-2 rounded-sm border border-hair bg-inset p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-hi">
            <Activity size={12} className="text-accent" aria-hidden />
            Context &amp; Tokens
          </span>
          {telemetry && onRequestHandoff && (
            <button
              type="button"
              onClick={onRequestHandoff}
              className="inline-flex items-center gap-1 rounded-xs border border-soft/80 bg-raised px-1.5 py-0.5 text-[10.5px] text-ink-hi hover:border-accent/60"
            >
              <ArrowRightLeft size={10} aria-hidden /> Compact / Handoff
            </button>
          )}
        </div>

        {telemetry ? (
          <>
            <div className="flex items-baseline justify-between font-mono text-2xs">
              <span className="text-ink-lo">
                {formatTokens(totalContextTokens)} / {formatTokens(contextLimit)} ctx
              </span>
              <span className={cx('font-semibold tnum', fillTone.split(' ')[1])}>
                {String(fillPct)}%
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-void">
              <div
                className={cx('h-full transition-[width] duration-300', fillTone.split(' ')[0])}
                style={{ width: `${String(Math.max(fillPct, totalContextTokens > 0 ? 2 : 0))}%` }}
              />
            </div>
            <div className="grid grid-cols-3 gap-1.5 pt-0.5 font-mono text-[10.5px] text-ink-faint tnum">
              <div>In: {formatTokens(telemetry.inputTokens)}</div>
              <div>Out: {formatTokens(telemetry.outputTokens)}</div>
              <div>Cache: {formatTokens(telemetry.cachedTokens)}</div>
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-hair/60 pt-1.5 font-mono text-[10.5px] text-ink-faint">
              <span>Turns: {String(telemetry.turnsCount)}</span>
              {telemetry.lastTurnDurationMs !== null && (
                <span>· Last: {(telemetry.lastTurnDurationMs / 1000).toFixed(1)}s</span>
              )}
              {telemetry.accountId && <span>· Acct: {telemetry.accountId.slice(0, 12)}</span>}
            </div>
          </>
        ) : (
          <p className="text-2xs text-ink-faint">
            Start or select an agent turn to inspect token usage and runtime telemetry.
          </p>
        )}
      </section>

      <CostGovernanceCard summary={costSummary} />
      <HibernationResourcesCard
        status={hibernationStatus}
        pending={hibernationPending}
        {...(onHibernationRefresh ? { onRefresh: onHibernationRefresh } : {})}
        {...(onHibernateIdle ? { onHibernateIdle } : {})}
        {...(onWakeHibernatedResource ? { onWake: onWakeHibernatedResource } : {})}
      />

      {/* Runtime Guardrails & Loaded Instructions */}
      {telemetry && (
        <section className="flex flex-col gap-2 rounded-sm border border-hair bg-inset p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-ink-hi">Harness Runtime</span>
            <span
              className={cx(
                'inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 font-mono text-[10px]',
                telemetry.sandboxed
                  ? 'bg-positive/12 text-positive'
                  : 'bg-raised text-ink-faint',
              )}
            >
              {telemetry.sandboxed ? (
                <ShieldCheck size={10} aria-hidden />
              ) : (
                <ShieldOff size={10} aria-hidden />
              )}
              {telemetry.sandboxed ? 'Seatbelt active' : 'Unsandboxed'}
            </span>
          </div>

          <div className="flex flex-wrap gap-1.5 font-mono text-[10.5px] text-ink-lo">
            <span className="rounded-xs bg-raised px-1.5 py-0.5">{telemetry.permissionMode}</span>
            {telemetry.model && (
              <span className="rounded-xs bg-raised px-1.5 py-0.5">{telemetry.model}</span>
            )}
            {telemetry.effort !== 'default' && (
              <span className="rounded-xs bg-raised px-1.5 py-0.5">effort:{telemetry.effort}</span>
            )}
            {telemetry.recipeApplied && (
              <span className="rounded-xs bg-accent/12 px-1.5 py-0.5 text-accent">recipe applied</span>
            )}
          </div>

          {telemetry.instructionFiles.length > 0 && (
            <div className="flex flex-col gap-1 border-t border-hair/60 pt-1.5">
              <span className="text-[10px] uppercase tracking-wider text-ink-faint">
                Workspace configs &amp; instructions
              </span>
              <div className="flex flex-wrap gap-1">
                {telemetry.instructionFiles.map((rel) => (
                  <button
                    key={rel}
                    type="button"
                    disabled={!onOpenFile}
                    onClick={() => { onOpenFile?.(rel); }}
                    className="inline-flex items-center gap-1 rounded-xs border border-hair bg-base px-1.5 py-0.5 font-mono text-[10.5px] text-ink-lo hover:border-soft hover:text-ink-hi disabled:cursor-default"
                  >
                    <FileCode2 size={10} aria-hidden />
                    <span>{rel}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {telemetry.preamblePreview && (
            <div className="border-t border-hair/60 pt-1.5">
              <button
                type="button"
                aria-expanded={preambleOpen}
                onClick={() => { setPreambleOpen((v) => !v); }}
                className="inline-flex items-center gap-1 text-[11px] text-ink-lo hover:text-ink-hi"
              >
                {preambleOpen ? <ChevronDown size={11} aria-hidden /> : <ChevronRight size={11} aria-hidden />}
                <span>Effective preamble &amp; brief</span>
              </button>
              {preambleOpen && (
                <pre className="mt-1.5 max-h-48 overflow-auto rounded-xs border border-hair bg-void p-2 font-mono text-[10.5px] leading-relaxed text-ink-lo whitespace-pre-wrap break-words">
                  {telemetry.preamblePreview}
                </pre>
              )}
            </div>
          )}
        </section>
      )}

      {/* Lifecycle Hooks Trace */}
      {telemetry && telemetry.hooks.length > 0 && (
        <section className="flex flex-col gap-1.5 rounded-sm border border-hair bg-inset p-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-ink-hi">
            <Webhook size={12} className="text-accent" aria-hidden />
            <span>Lifecycle Hooks ({String(telemetry.hooks.length)})</span>
          </div>
          <ul className="flex flex-col gap-1.5">
            {telemetry.hooks.slice(-10).reverse().map((hook, idx) => (
              <li
                key={`${hook.event}-${hook.name}-${String(hook.ranAt)}-${String(idx)}`}
                className="flex flex-col gap-0.5 rounded-xs border border-hair/70 bg-base/70 px-2 py-1.5 font-mono text-[10.5px]"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="inline-flex min-w-0 items-center gap-1">
                    {hook.passed ? (
                      <CheckCircle2 size={11} className="shrink-0 text-positive" aria-hidden />
                    ) : (
                      <XCircle size={11} className="shrink-0 text-negative" aria-hidden />
                    )}
                    <span className="truncate font-medium text-ink-hi">{hook.event}:{hook.name}</span>
                  </span>
                  <span className="shrink-0 text-ink-faint tnum">{String(hook.durationMs)}ms</span>
                </div>
                {hook.outputTail && (
                  <p className="truncate text-ink-faint" title={hook.outputTail}>
                    {hook.outputTail}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Active Listening Dev Server Ports */}
      <section className="flex flex-col gap-2 rounded-sm border border-hair bg-inset p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-hi">
            <Globe size={12} className="text-accent" aria-hidden />
            Dev Ports
          </span>
          <button
            type="button"
            aria-label="Rescan workspace ports"
            onClick={refreshPorts}
            className="grid size-5 place-items-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink-hi"
          >
            {portsLoading ? (
              <Loader2 size={11} className="animate-spin" aria-hidden />
            ) : (
              <RefreshCw size={11} aria-hidden />
            )}
          </button>
        </div>

        {workspacePorts.length === 0 && otherPorts.length === 0 ? (
          <p className="text-2xs text-ink-faint">No listening dev servers detected.</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {workspacePorts.map((p) => (
              <button
                key={`${String(p.port)}-${String(p.pid)}`}
                type="button"
                onClick={() => { void orchestrationBridge().openLocalUrl(p.url); }}
                className="flex items-center justify-between gap-2 rounded-xs border border-accent/35 bg-accent/10 px-2 py-1 text-left font-mono text-[11px] text-ink-hi hover:bg-accent/18"
              >
                <span className="truncate">
                  :{String(p.port)} <span className="text-ink-lo">({p.processName})</span>
                </span>
                <ExternalLink size={10} className="shrink-0 text-accent" aria-hidden />
              </button>
            ))}
            {otherPorts.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {otherPorts.map((p) => (
                  <button
                    key={`${String(p.port)}-${String(p.pid)}`}
                    type="button"
                    title={`${p.processName} (${p.url})`}
                    onClick={() => { void orchestrationBridge().openLocalUrl(p.url); }}
                    className="inline-flex items-center gap-1 rounded-xs border border-hair bg-base px-1.5 py-0.5 font-mono text-[10.5px] text-ink-lo hover:border-soft hover:text-ink-hi"
                  >
                    <span>:{String(p.port)}</span>
                    <span className="max-w-16 truncate text-ink-faint">{p.processName}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* MCP Hub & Brain-as-MCP-Server */}
      <section className="flex flex-col gap-2 rounded-sm border border-hair bg-inset p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-hi">
            <Plug size={12} className="text-accent" aria-hidden />
            MCP Hub &amp; Brain Server
          </span>
          {mcpServers.length > 0 && (
            <button
              type="button"
              disabled={mcpProbing}
              onClick={probeMcpServers}
              className="inline-flex items-center gap-1 rounded-xs border border-hair bg-base px-1.5 py-0.5 text-[10.5px] text-ink-lo hover:border-soft hover:text-ink-hi disabled:opacity-50"
            >
              {mcpProbing ? <Loader2 size={10} className="animate-spin" aria-hidden /> : null}
              <span>Probe tools</span>
            </button>
          )}
        </div>

        {brainMcp && (
          <div className="flex items-center justify-between gap-2 rounded-xs border border-accent/30 bg-accent/8 px-2 py-1.5">
            <div className="min-w-0">
              <p className="font-mono text-[11px] font-medium text-ink-hi">brain-mcp (local stdio)</p>
              <p className="font-mono text-[10px] text-ink-faint">
                {String(brainMcp.nodeCount)} nodes · {String(brainMcp.memoryCount)} memories synced
              </p>
            </div>
            <button
              type="button"
              title="Copy .mcp.json snippet to connect Claude Code, Codex, Kimi, or VS Code to Brain"
              onClick={copyBrainMcpConfig}
              className="inline-flex shrink-0 items-center gap-1 rounded-xs bg-ink-hi px-2 py-1 text-[10.5px] font-medium text-void hover:opacity-90"
            >
              {copiedMcp ? <Check size={10} aria-hidden /> : <Copy size={10} aria-hidden />}
              <span>{copiedMcp ? 'Copied' : '.mcp.json'}</span>
            </button>
          </div>
        )}

        {mcpServers.length > 0 ? (
          <ul className="flex flex-col gap-1.5">
            {mcpServers.map((srv) => (
              <li
                key={srv.name}
                className="flex flex-col gap-0.5 rounded-xs border border-hair/70 bg-base/70 px-2 py-1.5 font-mono text-[10.5px]"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate font-medium text-ink-hi">{srv.name}</span>
                  <span
                    className={cx(
                      'shrink-0 text-[10px]',
                      srv.status === 'ready'
                        ? 'text-positive'
                        : srv.status === 'error'
                          ? 'text-negative'
                          : 'text-ink-faint',
                    )}
                  >
                    {srv.status === 'ready' ? `${String(srv.tools.length)} tools` : srv.status}
                  </span>
                </div>
                <p className="truncate text-ink-faint">{srv.source} · {srv.commandPreview}</p>
                {srv.error && <p className="truncate text-negative">{srv.error}</p>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-2xs text-ink-faint">
            No workspace `.mcp.json` servers detected. Copy `brain-mcp` above to connect external CLIs to your graph.
          </p>
        )}

        {readyMcpServers.length > 0 && (
          <div className="flex flex-col gap-1.5 rounded-xs border border-hair/70 bg-base/70 p-2">
            <span className="text-[10.5px] font-medium text-ink-hi">Tool Tester / Runner</span>
            <div className="grid grid-cols-2 gap-1.5">
              <select aria-label="MCP server" value={mcpToolServer} onChange={(event) => {
                const server = readyMcpServers.find((entry) => entry.name === event.target.value);
                setMcpToolServer(event.target.value);
                setMcpToolName(server?.tools[0]?.name ?? '');
              }} className="rounded-xs border border-hair bg-inset px-1.5 py-1 text-[10.5px] text-ink-hi">
                <option value="">Select server…</option>
                {readyMcpServers.map((server) => <option key={server.name} value={server.name}>{server.name}</option>)}
              </select>
              <select aria-label="MCP tool" value={mcpToolName} onChange={(event) => { setMcpToolName(event.target.value); }} className="rounded-xs border border-hair bg-inset px-1.5 py-1 text-[10.5px] text-ink-hi">
                <option value="">Select tool…</option>
                {selectedMcpServer?.tools.map((tool) => <option key={tool.name} value={tool.name} title={tool.description}>{tool.name}</option>)}
              </select>
            </div>
            <textarea aria-label="MCP tool arguments" rows={2} value={mcpToolArgs} onChange={(event) => { setMcpToolArgs(event.target.value); }} className="resize-y rounded-xs border border-hair bg-inset px-1.5 py-1 font-mono text-[10px] text-ink-hi" />
            <button type="button" disabled={!mcpToolServer || !mcpToolName} onClick={runMcpTool} className="self-start rounded-xs bg-accent px-2 py-1 text-[10.5px] text-void disabled:opacity-40">Run tool</button>
          </div>
        )}
        {mcpToolOutput && <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded-xs border border-hair bg-void p-1.5 font-mono text-[10px] text-ink-lo">{mcpToolOutput}</pre>}
      </section>

      {/* Detached Background Daemon (`braind`) */}
      <section className="flex flex-col gap-2 rounded-sm border border-hair bg-inset p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-hi">
            <Cpu size={12} className="text-accent" aria-hidden />
            Background Daemon (braind)
          </span>
          {daemon && (
            <button
              type="button"
              disabled={daemonBusy}
              onClick={() => { toggleDaemon(daemon.running ? 'stop' : 'start'); }}
              className={cx(
                'inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-[10.5px] font-medium disabled:opacity-50',
                daemon.running
                  ? 'border border-hair bg-base text-ink-lo hover:text-negative'
                  : 'bg-accent text-void hover:opacity-90',
              )}
            >
              {daemon.running ? <Square size={9} aria-hidden /> : <Play size={9} aria-hidden />}
              <span>{daemon.running ? 'Stop' : 'Start'}</span>
            </button>
          )}
        </div>
        {daemon ? (
          <div className="flex flex-col gap-0.5 font-mono text-[10.5px] text-ink-faint">
            <span className={daemon.running ? 'text-positive' : 'text-ink-faint'}>
              {daemon.running
                ? `Running · pid ${String(daemon.pid ?? '?')} · ${String(daemon.runsCount)} runs · ${String(daemon.automationsCount)} bots`
                : 'Stopped (detached Unix socket daemon)'}
            </span>
            <span className="truncate" title={daemon.socketPath}>
              {daemon.socketPath}
            </span>
          </div>
        ) : (
          <p className="text-2xs text-ink-faint">Checking daemon status…</p>
        )}
      </section>

      {/* Capability-Gated Plugin SDK */}
      <section className="flex flex-col gap-2 rounded-sm border border-hair bg-inset p-2.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-hi">
          <Puzzle size={12} className="text-accent" aria-hidden />
          Plugins ({String(plugins.length)})
        </span>
        {plugins.length === 0 ? (
          <p className="text-2xs text-ink-faint">
            Place <code className="font-mono">brain-plugin.json</code> manifests in{' '}
            <code className="font-mono">.brain/plugins/</code> or{' '}
            <code className="font-mono">~/.brain/plugins/</code>.
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {plugins.map((plugin) => (
              <li
                key={plugin.id}
                className="flex flex-col gap-1 rounded-xs border border-hair/70 bg-base/70 p-2 font-mono text-[10.5px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-ink-hi">
                    {plugin.name} <span className="text-ink-faint">v{plugin.version}</span>
                  </span>
                  {plugin.enabled && <span className="rounded-xs bg-positive/15 px-1.5 py-0.5 text-[10px] text-positive">Enabled</span>}
                </div>
                {plugin.error ? (
                  <p className="text-negative">{plugin.error}</p>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-1">
                      {plugin.declaredCapabilities.map((cap) => (
                        <label key={cap} className="inline-flex items-center gap-1 rounded-xs bg-raised px-1 py-0.25 text-[9.5px] text-ink-lo">
                          <input
                            type="checkbox"
                            checked={plugin.grantedCapabilities.includes(cap)}
                            onChange={(event) => { setPluginCapability(plugin, cap, event.target.checked); }}
                            className="size-2.5 accent-current"
                          />
                          {cap}
                        </label>
                      ))}
                    </div>
                    {plugin.enabled && plugin.commands.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {plugin.commands.map((cmd) => (
                          <button
                            key={cmd.id}
                            type="button"
                            onClick={() => { runPluginCmd(plugin.id, cmd.id); }}
                            className="inline-flex items-center gap-1 rounded-xs border border-accent/40 bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent hover:bg-accent/20"
                          >
                            <Play size={9} aria-hidden /> {cmd.title}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {pluginOutput && (
          <pre className="max-h-24 overflow-auto rounded-xs border border-hair bg-void p-1.5 font-mono text-[10px] text-ink-lo whitespace-pre-wrap break-words">
            {pluginOutput}
          </pre>
        )}
      </section>
    </div>
  );
}
