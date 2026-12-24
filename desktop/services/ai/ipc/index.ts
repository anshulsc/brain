import { app, session, systemPreferences } from 'electron';
import { RENDERER_ORIGIN } from '../../../main/security.js';
import { cancelActiveCliLogin, registerAccountsIpc } from './accounts.js';
import { abortAllActiveChats, askComputer, registerChatIpc } from './chat.js';
import { getActiveCliAccountEnv, recordCliAccountTurn } from './context.js';
import { registerMediaIpc } from './media.js';
import { registerNotesAndLiveIpc, stopLive } from './notesAndLive.js';

export { askComputer, getActiveCliAccountEnv, recordCliAccountTurn };

/**
 * Electron grants every web permission unless told otherwise. Brain's page needs two:
 * the microphone (for dictation and talk mode) and writing to the clipboard.
 */
function installPermissions(): void {
  const allowed = (url: string, permission: string, mediaTypes?: readonly string[]): boolean => {
    const development = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
    const ours =
      url.startsWith(`${RENDERER_ORIGIN}/`) ||
      (development !== undefined && url.startsWith(new URL(development).origin));
    if (!ours) return false;
    if (permission === 'clipboard-sanitized-write') return true;
    return permission === 'media' && (mediaTypes ?? ['audio']).every((type) => type === 'audio');
  };

  session.defaultSession.setPermissionCheckHandler((_contents, permission, origin, details) =>
    allowed(`${origin}/`, permission, details.mediaType ? [details.mediaType] : undefined),
  );
  session.defaultSession.setPermissionRequestHandler((contents, permission, grant, details) => {
    const types = 'mediaTypes' in details ? details.mediaTypes : undefined;
    if (!allowed(contents.getURL(), permission, types)) {
      grant(false);
      return;
    }
    if (permission !== 'media') {
      grant(true);
      return;
    }
    void systemPreferences
      .askForMediaAccess('microphone')
      .then(grant)
      .catch(() => {
        grant(false);
      });
  });
}

export function installAssistant(): void {
  installPermissions();
  registerAccountsIpc();
  registerChatIpc();
  registerMediaIpc();
  registerNotesAndLiveIpc();
  app.on('will-quit', () => {
    stopLive();
    abortAllActiveChats();
    cancelActiveCliLogin();
  });
}
