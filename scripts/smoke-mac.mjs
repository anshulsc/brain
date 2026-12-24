// Exercises the packaged Brain.app (not Vite dev) in a throwaway profile: origin,
// Firebase config, renderer isolation, Mac chrome, the hands-free orb, and an offline reload.
// Run after `npm run dist:mac`: `npm run smoke:mac`.
import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const executable = resolve('release/mac-arm64/Brain.app/Contents/MacOS/Brain');
const profile = resolve('release/smoke-profile');
const port = 9333;
const profileCleanup = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };
await rm(profile, profileCleanup);
const child = spawn(executable, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`], {
  stdio: ['ignore', 'pipe', 'pipe'],
});
let diagnostics = '';
child.stdout.on('data', (chunk) => {
  diagnostics += String(chunk);
});
child.stderr.on('data', (chunk) => {
  diagnostics += String(chunk);
});

const childExit = new Promise((resolveExit) => {
  child.once('exit', resolveExit);
});
const delay = (ms) =>
  new Promise((resolveDelay) => {
    setTimeout(resolveDelay, ms);
  });
let socket;
let sessionId;
let targetId;
let orbTargetId;
let nextId = 0;
const pending = new Map();
const errors = [];
let stage = 'startup';

function send(method, params = {}, scoped = true) {
  const id = ++nextId;
  return new Promise((resolveSend, rejectSend) => {
    pending.set(id, { resolveSend, rejectSend });
    socket.send(
      JSON.stringify({
        id,
        method,
        params,
        ...(scoped && sessionId ? { sessionId } : {}),
      }),
    );
  });
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}

async function waitFor(check, timeout = 45_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    if (child.exitCode !== null) throw new Error(`Brain exited with ${child.exitCode}`);
    await delay(200);
  }
  throw new Error('Timed out waiting for the packaged renderer');
}

try {
  let version;
  await waitFor(async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      version = await response.json();
      return Boolean(version.webSocketDebuggerUrl);
    } catch {
      return false;
    }
  }, 20_000);
  socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    socket.addEventListener('open', resolveOpen, { once: true });
    socket.addEventListener('error', rejectOpen, { once: true });
  });
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id) {
      const handler = pending.get(message.id);
      if (!handler) return;
      pending.delete(message.id);
      if (message.error) handler.rejectSend(new Error(JSON.stringify(message.error)));
      else handler.resolveSend(message.result);
      return;
    }
    if (
      message.method === 'Target.targetCreated' ||
      message.method === 'Target.targetInfoChanged'
    ) {
      const info = message.params.targetInfo;
      if (info.url.endsWith('/index.html')) targetId = info.targetId;
      if (info.url.endsWith('/orb.html')) orbTargetId = info.targetId;
    }
    if (
      message.method === 'Runtime.exceptionThrown' ||
      (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') ||
      (message.method === 'Log.entryAdded' && message.params.entry.level === 'error')
    ) {
      errors.push(message.params);
    }
  });
  await send('Target.setDiscoverTargets', { discover: true }, false);
  await waitFor(() => Boolean(targetId), 20_000);
  const attached = await send('Target.attachToTarget', { targetId, flatten: true }, false);
  const mainSessionId = attached.sessionId;
  sessionId = mainSessionId;
  stage = 'enable runtime';
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  await send('Network.enable');
  stage = 'initial evaluation';
  // The auth check paints a blank page first; wait for what replaces it.
  await waitFor(() =>
    evaluate(
      "Boolean(document.querySelector('form'))",
    ),
  );

  const initial = await evaluate(`(async () => ({
    origin: location.origin,
    title: document.title,
    body: document.body.innerText.slice(0, 500),
    loginForm: Boolean(document.querySelector('form')),
    setupForm: Boolean(document.querySelector('form[data-setup]')),
    serviceWorkerControlled: Boolean(navigator.serviceWorker.controller),
    desktopChrome: document.documentElement.hasAttribute('data-desktop')
      && getComputedStyle(document.body, '::before').height === '38px',
    assistantBridge: Object.keys(window.brainAI ?? {}).sort().join(),
    orchBridge: Object.keys(window.brainOrch ?? {}).sort().join(),
    handsFreeBridge: Object.keys(window.brainHandsFree ?? {}).sort().join(),
    calendarBridge: Object.keys(window.brainCalendar ?? {}).sort().join(),
    widgetsBridge: Object.keys(window.brainWidgets ?? {}).join(),
    calendarStatus: await window.brainCalendar.status(),
    assistantKeys: await window.brainAI.status(),
    cliAgents: await window.brainAI.listCliAgents(),
    orchRuns: await window.brainOrch.listRuns(),
    cancelMissing: await window.brainAI.cancelChat('smoke-no-run'),
    computerPermissions: await window.brainAI.computerPermissions(),
    requireExposed: typeof require !== 'undefined',
    processExposed: typeof process !== 'undefined',
    remoteScripts: [...document.scripts].map((script) => script.src).filter(Boolean).filter((src) => new URL(src).origin !== location.origin)
  }))()`);
  if (initial.origin !== 'brain://app') throw new Error(`Unexpected origin: ${initial.origin}`);
  if (
    initial.assistantBridge !==
      'accounts,antigravityAction,cancelChat,cancelLogin,chat,checkAccount,computerCancel,computerPermissions,computerSetup,computerTask,fetchPage,listCliAgents,liveSend,liveStart,liveStop,loginState,models,notes,onLive,pickFiles,readFile,readPdf,removeAccount,saveAccount,search,selectAccount,setAutoFailover,setKey,signInAccount,status,submitLoginCode,synthesize,transcribe' ||
    initial.cancelMissing !== undefined ||
    ['anthropic', 'openai', 'gemini'].some((provider) => initial.assistantKeys[provider]) ||
    typeof initial.assistantKeys.kimi !== 'boolean' ||
    !Array.isArray(initial.cliAgents) ||
    initial.cliAgents.length !== 6
  ) {
    throw new Error(`Unexpected assistant bridge: ${JSON.stringify(initial)}`);
  }
  if (
    initial.orchBridge !==
      'adoptWorktreeBranch,approveTaskPlan,callMcpTool,cancelQueuedPrompt,cancelRun,checkGhAuth,checkoutBranch,closePty,commitChanges,compileSpecToRunInput,createBranch,createEntry,createPr,createPty,createRun,createWorkspaceSpec,daemonControl,deleteAutomation,deleteEntry,deleteRun,deleteWorkspaceSpec,discardFile,dismissMcpInbox,fetchFailedCheckLogs,forkDispatch,getActivitySince,getBrainMcpInfo,getCheckpointDiff,getCostAnalytics,getDiff,getFileDefinition,getFileDiagnostics,getFileHover,getHibernationStatus,getPrStatus,getRun,getUnresolvedPrReviewThreads,getVaultEntry,getWorkspaceDiff,getWorkspaceRepoMap,gitStatusDetailed,handoffDispatch,hibernateIdleResources,listAutomations,listBranches,listFiles,listMcpInbox,listMcpServers,listPlugins,listPtys,listRuns,listTree,listWorkspacePorts,listWorkspaceRulesAndSkills,listWorkspaceSpecs,listWorkspaces,onEvent,openExternalPath,openLocalUrl,pickPdfFile,pickRepo,previewAction,previewBounds,previewOpen,queueDispatchPrompt,readFile,readPdfInfo,readWorkspaceFile,readWorkspaceSpec,removeWorkspace,renameEntry,renderPdfPage,resizePty,resolveGate,restoreCheckpoint,revealPath,revealWorktree,reviewAutomation,runAutomationNow,runBugBotReview,runPluginCommand,saveAutomation,savePreviewAttachment,saveWorkspaceRule,searchSessionVault,searchWorkspace,setNotificationsMuted,setPluginEnabled,setRunBudget,stageFiles,stashPop,stashPush,steerDispatch,syncKnowledgeSnapshot,unstageFiles,updateTaskPermission,wakeHibernatedResource,watchWorkspace,writePty,writeSpecArtifact,writeWorkspaceFile' ||
    !Array.isArray(initial.orchRuns)
  ) {
    throw new Error(`Unexpected orchestration bridge: ${JSON.stringify(initial)}`);
  }
  if (
    initial.widgetsBridge !== 'publish' ||
    initial.calendarBridge !== 'apply,connectGoogle,disconnectGoogle,onChanged,preview,read,requestApple,setVisible,status' ||
    initial.calendarStatus.google.state !== 'disconnected' ||
    !['connected', 'permission-required', 'error'].includes(initial.calendarStatus.apple.state)
  ) {
    throw new Error(`Unexpected calendar bridge: ${JSON.stringify(initial.calendarStatus)}`);
  }
  if (initial.calendarStatus.apple.state === 'connected') {
    const appleAfterRequest = await evaluate('window.brainCalendar.requestApple()');
    if (
      typeof appleAfterRequest.google?.detail !== 'string' ||
      typeof appleAfterRequest.apple?.detail !== 'string'
    ) {
      throw new Error(`Apple permission request returned an incomplete status: ${JSON.stringify(appleAfterRequest)}`);
    }
  }
  if (
    initial.handsFreeBridge !==
    'bounds,command,drag,level,onCommand,onLevel,onState,orbMode,publish,ready,resize,snapshot,summon'
  ) {
    throw new Error(`Unexpected hands-free bridge: ${JSON.stringify(initial)}`);
  }
  if (
    typeof initial.computerPermissions.screen !== 'string' ||
    typeof initial.computerPermissions.accessibility !== 'boolean'
  ) {
    throw new Error(`Computer helper check failed: ${JSON.stringify(initial.computerPermissions)}`);
  }
  accessSync(
    resolve('release/mac-arm64/Brain.app/Contents/Resources/BrainComputerHelper'),
    constants.X_OK,
  );
  accessSync(
    resolve('release/mac-arm64/Brain.app/Contents/Resources/BrainCalendarHelper'),
    constants.X_OK,
  );
  accessSync(
    resolve('release/mac-arm64/Brain.app/Contents/Resources/brain-orch-cli.mjs'),
    constants.R_OK,
  );
  accessSync(
    resolve('release/mac-arm64/Brain.app/Contents/Resources/brain-mcp-server.mjs'),
    constants.R_OK,
  );
  accessSync(
    resolve('release/mac-arm64/Brain.app/Contents/Resources/brain-pty-bridge.py'),
    constants.R_OK,
  );
  accessSync(
    resolve('release/mac-arm64/Brain.app/Contents/Resources/braind.mjs'),
    constants.R_OK,
  );
  if (!initial.desktopChrome)
    throw new Error('The Mac title-bar chrome is missing from the packaged build');
  // The build for GitHub must ask for a project; any other must not.
  if (initial.setupForm !== process.argv.includes('--unconnected'))
    throw new Error(initial.setupForm ? 'No Firebase project was built into the app' : 'A Firebase project was built into the app meant for everyone');
  if (
    initial.serviceWorkerControlled ||
    initial.requireExposed ||
    initial.processExposed ||
    initial.remoteScripts.length
  ) {
    throw new Error(`Renderer security check failed: ${JSON.stringify(initial)}`);
  }

  stage = 'notebook bridge';
  const notebook = await evaluate(`(async () => {
    const name = 'packaged-smoke';
    const renamed = 'packaged-smoke-renamed';
    let revised;
    try {
      const created = await window.brainAI.notes({
        op: 'save', name, content: '# Packaged smoke\\n\\n- [ ] Verify', expectedUpdatedAt: null
      });
      await window.brainAI.notes({ op: 'dirty', name, dirty: true });
      let dirtyGuard = '';
      let revisionGuard = '';
      try {
        await window.brainAI.notes({ op: 'write', name, content: '# Assistant race' });
      } catch (error) {
        dirtyGuard = String(error);
      }
      try {
        await window.brainAI.notes({
          op: 'save', name, content: '# Stale edit', expectedUpdatedAt: created.updatedAt - 1
        });
      } catch (error) {
        revisionGuard = String(error);
      }
      const saved = await window.brainAI.notes({
        op: 'save', name, content: '# Packaged smoke\\n\\n- [x] Verified', expectedUpdatedAt: created.updatedAt
      });
      revised = saved.updatedAt;
      const read = await window.brainAI.notes({ op: 'read', name });
      const renamedResult = await window.brainAI.notes({ op: 'rename', name, nextName: renamed, expectedUpdatedAt: saved.updatedAt });
      return {
        initialContent: read.text,
        dirtyGuard,
        revisionGuard,
        renamed: renamedResult.notes.some((note) => note.name === renamed)
      };
    } finally {
      if (revised !== undefined) {
        await window.brainAI.notes({ op: 'remove', name: renamed, expectedUpdatedAt: revised });
      }
    }
  })()`);
  if (
    notebook.initialContent !== '# Packaged smoke\n\n- [x] Verified' ||
    !notebook.dirtyGuard.includes('NOTE_DIRTY') ||
    !notebook.revisionGuard.includes('NOTE_REVISION_CONFLICT') ||
    !notebook.renamed
  ) {
    throw new Error(`Notebook bridge check failed: ${JSON.stringify(notebook)}`);
  }

  stage = 'hands-free orb';
  await evaluate('window.brainHandsFree.summon()');
  await waitFor(() => Boolean(orbTargetId), 20_000);
  const attachedOrb = await send(
    'Target.attachToTarget',
    { targetId: orbTargetId, flatten: true },
    false,
  );
  const orbSessionId = attachedOrb.sessionId;
  sessionId = orbSessionId;
  await send('Runtime.enable');
  await send('Log.enable');
  await waitFor(() =>
    evaluate(
      "document.readyState === 'complete' && Boolean(document.querySelector('.orb-button'))",
    ),
  );
  const orb = await evaluate(`({
    origin: location.origin,
    page: location.pathname,
    orb: Boolean(document.querySelector('.orb-button')),
    requireExposed: typeof require !== 'undefined',
    processExposed: typeof process !== 'undefined'
  })`);
  if (
    orb.origin !== 'brain://app' ||
    orb.page !== '/orb.html' ||
    !orb.orb ||
    orb.requireExposed ||
    orb.processExposed
  ) {
    throw new Error(`Hands-free orb check failed: ${JSON.stringify(orb)}`);
  }
  const beforeDrag = await evaluate('window.brainHandsFree.bounds()');
  await evaluate(`(async () => {
    await window.brainHandsFree.drag('start', 100, 100);
    await window.brainHandsFree.drag('move', 140, 125);
    await window.brainHandsFree.drag('end', 140, 125);
  })()`);
  await delay(250);
  const afterDrag = await evaluate('window.brainHandsFree.bounds()');
  if (afterDrag.x !== beforeDrag.x + 40 || afterDrag.y !== beforeDrag.y + 25) {
    throw new Error(`Orb drag failed: ${JSON.stringify({ before: beforeDrag, after: afterDrag })}`);
  }
  await evaluate("document.querySelector('.orb-button').click()");
  await waitFor(() => evaluate("Boolean(document.querySelector('.orb-cloud'))"));
  await delay(350);
  const orbScreenshot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  await writeFile(resolve('release/orb-smoke.png'), Buffer.from(orbScreenshot.data, 'base64'));
  await evaluate("window.brainHandsFree.command({kind:'chat-mode'})");
  sessionId = mainSessionId;
  await evaluate('window.brainHandsFree.orbMode()');
  sessionId = orbSessionId;
  await evaluate("window.brainHandsFree.command({kind:'dismiss'})");
  sessionId = mainSessionId;

  stage = 'offline reload';
  await send('Network.emulateNetworkConditions', {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  await send('Page.reload', { ignoreCache: true });
  await delay(500);
  await waitFor(() =>
    evaluate("document.readyState === 'complete' && Boolean(document.querySelector('form'))"),
  );
  await send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });

  const screenshot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  await writeFile(resolve('release/smoke.png'), Buffer.from(screenshot.data, 'base64'));
  if (errors.length) throw new Error(`Renderer logged errors: ${JSON.stringify(errors)}`);

  // Quitting once held the close open to save the notebook, and Brain stayed alive with no window.
  stage = 'quit';
  child.kill();
  if (!(await Promise.race([childExit.then(() => true), delay(8_000)]))) throw new Error('Brain was still running 8 seconds after it was told to quit.');
  console.log(JSON.stringify({ ...initial, offlineReload: true, rendererErrors: 0, quit: true }, null, 2));
} catch (error) {
  process.stderr.write(`${String(error)}\n${diagnostics}\n${JSON.stringify(errors, null, 2)}\n`);
  process.exitCode = 1;
} finally {
  if (socket?.readyState === WebSocket.OPEN) {
    // Never answered: the browser is gone before it can reply.
    send('Browser.close', {}, false).catch(() => {});
  } else {
    child.kill();
  }
  await Promise.race([childExit, delay(5_000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
  socket?.close();
  try {
    await rm(profile, profileCleanup);
  } catch (error) {
    process.stderr.write(`Smoke profile cleanup failed: ${String(error)}\n`);
    process.exitCode = 1;
  }
}
