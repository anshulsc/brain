import {
  clipboard,
  Menu,
  shell,
  type BrowserWindow,
  type MenuItemConstructorOptions,
} from 'electron';
import { safeExternalUrl } from './security.js';

/** Electron shows no right-click menu of its own, which reads as a broken text field. */
export function installContextMenu(window: BrowserWindow): void {
  const contents = window.webContents;
  contents.on('context-menu', (_event, params) => {
    const groups: MenuItemConstructorOptions[][] = [];

    if (params.misspelledWord) {
      groups.push([
        ...params.dictionarySuggestions.map((suggestion) => ({
          label: suggestion,
          click: () => {
            if (contents.isDestroyed()) return;
            contents.replaceMisspelling(suggestion);
          },
        })),
        {
          label: 'Learn Spelling',
          click: () => {
            if (contents.isDestroyed()) return;
            contents.session.addWordToSpellCheckerDictionary(params.misspelledWord);
          },
        },
      ]);
    }

    const link = safeExternalUrl(params.linkURL);
    if (link) {
      groups.push([
        {
          label: 'Open Link in Browser',
          click: () => {
            if (contents.isDestroyed()) return;
            void shell.openExternal(link);
          },
        },
        {
          label: 'Copy Link',
          click: () => {
            if (contents.isDestroyed()) return;
            void clipboard.writeText(link);
          },
        },
      ]);
    }

    const selection = params.selectionText.trim();
    if (params.isEditable) {
      groups.push([
        { role: 'cut', enabled: params.editFlags.canCut },
        { role: 'copy', enabled: params.editFlags.canCopy },
        { role: 'paste', enabled: params.editFlags.canPaste },
        { role: 'selectAll', enabled: params.editFlags.canSelectAll },
      ]);
    } else if (selection) {
      groups.push([
        { role: 'copy' },
        {
          label: 'Look Up',
          click: () => {
            if (contents.isDestroyed()) return;
            contents.showDefinitionForSelection();
          },
        },
      ]);
    }

    if (groups.length === 0) return;
    const template = groups.flatMap((group, index) =>
      index === 0 ? group : [{ type: 'separator' as const }, ...group],
    );
    Menu.buildFromTemplate(template).popup({ window });
  });
}
