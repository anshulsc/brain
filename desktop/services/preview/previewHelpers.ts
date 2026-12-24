import type { OrchPreviewElementPick } from '../../../shared/ipc/orchestration.js';

const LOCALHOST_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
export const DESIGN_PICK_PREFIX = '[BRAIN_DESIGN_PICK]';

/**
 * Validates that a preview browser URL strictly targets localhost loopback origins.
 */
export function validatePreviewUrl(raw: string): string {
  const trimmed = raw.trim();
  const looksBareLocalhost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|\?|#|$)/i.test(trimmed);
  const normalized = looksBareLocalhost ? `http://${trimmed}` : trimmed;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error('Invalid preview URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Preview browser only allows http:// or https:// localhost URLs.');
  }
  if (!LOCALHOST_HOSTS.has(parsed.hostname)) {
    throw new Error('Preview browser is restricted to localhost / 127.0.0.1 dev servers.');
  }
  return parsed.toString();
}

/**
 * Builds the injected DOM inspection script for Design Mode inside the isolated Preview WebContentsView.
 * Communicates picked element metadata via a prefixed console.debug payload so zero preload/IPC
 * surfaces are exposed to the inspected localhost page.
 */
export function buildDesignModeScript(enabled: boolean): string {
  if (!enabled) {
    return `(() => {
      if (window.__brainDesignCleanup) {
        window.__brainDesignCleanup();
        delete window.__brainDesignCleanup;
      }
    })();`;
  }
  return `(() => {
    if (window.__brainDesignCleanup) window.__brainDesignCleanup();
    const overlay = document.createElement('div');
    overlay.setAttribute('data-brain-design-overlay', 'true');
    Object.assign(overlay.style, {
      position: 'fixed',
      pointerEvents: 'none',
      zIndex: '2147483647',
      border: '2px solid #d97706',
      background: 'rgba(217, 119, 6, 0.12)',
      borderRadius: '3px',
      transition: 'all 60ms ease',
      display: 'none',
    });
    const label = document.createElement('div');
    Object.assign(label.style, {
      position: 'fixed',
      pointerEvents: 'none',
      zIndex: '2147483647',
      background: '#18181b',
      color: '#fafafa',
      fontFamily: 'ui-monospace, SFMono-Regular, monospace',
      fontSize: '11px',
      padding: '2px 6px',
      borderRadius: '3px',
      display: 'none',
    });
    document.documentElement.appendChild(overlay);
    document.documentElement.appendChild(label);

    function cssSelector(el) {
      if (el.id) return '#' + CSS.escape(el.id);
      const parts = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && parts.length < 5) {
        let seg = cur.tagName.toLowerCase();
        if (cur.classList && cur.classList.length > 0) {
          seg += '.' + Array.from(cur.classList).slice(0, 2).map((c) => CSS.escape(c)).join('.');
        }
        parts.unshift(seg);
        cur = cur.parentElement;
      }
      return parts.join(' > ');
    }

    function reactHint(el) {
      try {
        const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
        if (!key) return undefined;
        let fiber = el[key];
        for (let i = 0; i < 12 && fiber; i += 1) {
          const t = fiber.type;
          if (typeof t === 'function') return t.displayName || t.name || undefined;
          fiber = fiber.return;
        }
      } catch {}
      return undefined;
    }

    let latestPoint = null;
    let inspectionFrame = 0;
    const inspectLatestPoint = () => {
      inspectionFrame = 0;
      if (!latestPoint) return;
      const el = document.elementFromPoint(latestPoint.x, latestPoint.y);
      if (!el || el === overlay || el === label) return;
      const r = el.getBoundingClientRect();
      overlay.style.display = 'block';
      overlay.style.left = r.left + 'px';
      overlay.style.top = r.top + 'px';
      overlay.style.width = r.width + 'px';
      overlay.style.height = r.height + 'px';
      label.style.display = 'block';
      label.style.left = Math.max(4, r.left) + 'px';
      label.style.top = Math.max(4, r.top - 22) + 'px';
      const hint = reactHint(el);
      label.textContent = (hint ? '<' + hint + '> ' : '') + el.tagName.toLowerCase() + ' ' + Math.round(r.width) + '×' + Math.round(r.height);
    };
    const onMove = (e) => {
      latestPoint = { x: e.clientX, y: e.clientY };
      if (!inspectionFrame) inspectionFrame = requestAnimationFrame(inspectLatestPoint);
    };

    const onClick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (!el || el === overlay || el === label) return;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const payload = {
        url: location.href,
        tagName: el.tagName.toLowerCase(),
        id: el.id || '',
        className: typeof el.className === 'string' ? el.className : '',
        selector: cssSelector(el),
        textSnippet: (el.innerText || el.textContent || '').trim().slice(0, 240),
        outerHTML: (el.outerHTML || '').slice(0, 2000),
        computedStyles: {
          display: cs.display,
          position: cs.position,
          color: cs.color,
          backgroundColor: cs.backgroundColor,
          fontSize: cs.fontSize,
          fontWeight: cs.fontWeight,
          padding: cs.padding,
          margin: cs.margin,
          gap: cs.gap,
        },
        rect: {
          x: Math.max(0, Math.round(r.left)),
          y: Math.max(0, Math.round(r.top)),
          width: Math.max(1, Math.round(r.width)),
          height: Math.max(1, Math.round(r.height)),
        },
        reactComponentHint: reactHint(el),
        pickedAt: Date.now(),
      };
      console.debug(${JSON.stringify(DESIGN_PICK_PREFIX)} + JSON.stringify(payload));
    };

    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    window.__brainDesignCleanup = () => {
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('click', onClick, true);
      if (inspectionFrame) cancelAnimationFrame(inspectionFrame);
      latestPoint = null;
      overlay.remove();
      label.remove();
    };
  })();`;
}

export function formatPickedElementForPrompt(pick: OrchPreviewElementPick): string {
  const styles = Object.entries(pick.computedStyles)
    .filter(([, v]) => v && v !== '0px' && v !== 'normal' && v !== 'none')
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ');
  return [
    `Selected DOM element from Preview (${pick.url}):`,
    `- Selector: \`${pick.selector}\``,
    pick.reactComponentHint ? `- React component: \`<${pick.reactComponentHint} />\`` : '',
    `- Box: ${String(pick.rect.width)}×${String(pick.rect.height)} at (${String(pick.rect.x)}, ${String(pick.rect.y)})`,
    styles ? `- Computed styles: ${styles}` : '',
    pick.textSnippet ? `- Text: "${pick.textSnippet}"` : '',
    '```html',
    pick.outerHTML.slice(0, 1_200),
    '```',
  ]
    .filter(Boolean)
    .join('\n');
}
