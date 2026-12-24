export interface ChatVisualDirective {
  file: string;
  title: string;
}

const DIRECTIVE_RE = /^::brain-visual\{([^}\n]+)\}\s*$/;
const ATTR_RE = /(\w+)="([^"\n]*)"/g;
const SAFE_FILE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}\.html$/;
const MAX_VISUALS_PER_REPLY = 8;

/**
 * Extracts `::brain-visual{file="chart.html" title="..."}` directives outside fenced code blocks
 * so Markdown prose renders cleanly while each visual renders in its own sandboxed iframe.
 */
export function extractVisualDirectives(source: string): {
  cleanMarkdown: string;
  visuals: ChatVisualDirective[];
} {
  if (!source.includes('::brain-visual{')) {
    return { cleanMarkdown: source, visuals: [] };
  }
  const lines = source.split('\n');
  const kept: string[] = [];
  const visuals: ChatVisualDirective[] = [];
  let inFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      kept.push(line);
      continue;
    }
    if (!inFence && visuals.length < MAX_VISUALS_PER_REPLY) {
      const match = DIRECTIVE_RE.exec(trimmed);
      if (match?.[1]) {
        const attrs: Record<string, string> = {};
        for (const attr of match[1].matchAll(ATTR_RE)) {
          const k = attr[1];
          const v = attr[2];
          if (k && v !== undefined) attrs[k] = v;
        }
        const file = (attrs.file ?? '').trim();
        if (SAFE_FILE_RE.test(file) && !file.includes('..')) {
          visuals.push({
            file,
            title: (attrs.title ?? '').trim() || file.replace(/\.html$/i, ''),
          });
          continue;
        }
      }
    }
    kept.push(line);
  }

  return {
    cleanMarkdown: kept.join('\n').trim(),
    visuals,
  };
}
