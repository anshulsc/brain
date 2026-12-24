import { isTypeScriptDiagnosticFile, WorkspaceDiagnosticsService } from './tsserver.js';
import { GenericLspService, type LspHoverResult, type LspLocation } from './genericLsp.js';
import type { OrchFileDiagnostic } from '../../../shared/ipc/orchestration.js';

export class WorkspaceLanguageService {
  private readonly typescript = new WorkspaceDiagnosticsService();
  private readonly generic = new GenericLspService();

  diagnoseFile(workspacePath: string, relPath: string) {
    return isTypeScriptDiagnosticFile(relPath)
      ? this.typescript.diagnoseFile(workspacePath, relPath)
      : this.generic.diagnoseFile(workspacePath, relPath);
  }

  diagnoseFiles(workspacePath: string, relPaths: readonly string[]): Promise<OrchFileDiagnostic[]> {
    return this.typescript.diagnoseFiles(workspacePath, relPaths);
  }

  definition(
    workspacePath: string,
    relPath: string,
    line: number,
    character: number,
  ): Promise<LspLocation[]> {
    return this.generic.definition(workspacePath, relPath, line, character);
  }

  hover(
    workspacePath: string,
    relPath: string,
    line: number,
    character: number,
  ): Promise<LspHoverResult | null> {
    return this.generic.hover(workspacePath, relPath, line, character);
  }

  closeFile(workspacePath: string, relPath: string): void {
    if (isTypeScriptDiagnosticFile(relPath)) this.typescript.closeWorkspace(workspacePath);
    else this.generic.closeFile(workspacePath, relPath);
  }

  closeWorkspace(workspacePath: string): void {
    this.typescript.closeWorkspace(workspacePath);
    this.generic.closeWorkspace(workspacePath);
  }

  closeAll(): void {
    this.typescript.closeAll();
    this.generic.closeAll();
  }
}
