import { NodeDetailHost } from '@/features/nodes/NodeDetail';
import { CaptureDialog } from '@/features/capture/CaptureDialog';
import { CommandPalette } from '@/features/command/CommandPalette';
import { NewNodeDialog } from '@/features/nodes/NewNodeDialog';
import { KeyMap } from '@/features/command/KeyMap';
import { SettingsDialog } from '@/features/settings/SettingsDialog';

/**
 * The global overlays, behind one lazy boundary.
 *
 * They belong to the shell, but the shell is in the initial chunk and these
 * read Firestore — importing them statically dragged the 146 kB gzipped
 * Firestore SDK into the login shell's preload list (ADR 0001 §6 budgets the
 * login shell at ≤150 kB gzipped *total*). Loading them on first use keeps the
 * boundary honest, and the first use is always a click or a keystroke, which is
 * exactly when a chunk fetch is free.
 */
export default function Overlays({
  paletteOpen,
  closePalette,
  keysOpen,
  closeKeys,
}: {
  paletteOpen: boolean;
  closePalette: () => void;
  keysOpen: boolean;
  closeKeys: () => void;
}) {
  return (
    <>
      <NodeDetailHost />
      <CaptureDialog />
      <NewNodeDialog />
      <SettingsDialog />
      <CommandPalette open={paletteOpen} onClose={closePalette} />
      <KeyMap open={keysOpen} onClose={closeKeys} />
    </>
  );
}
