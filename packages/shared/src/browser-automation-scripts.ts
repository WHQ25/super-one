export const BLANK_PAGE_HAS_CUSTOM_CONTENT_SCRIPT = `(() => {
  if (location.href !== 'about:blank') return false;
  const body = document.body;
  return document.title.trim().length > 0
    || !!body?.childElementCount
    || !!body?.textContent?.trim();
})()`

/**
 * Page-side helpers shared by every automation script. Elements are named by
 * refs (`@e12`) from a registry kept on the page's window, so a ref keeps
 * pointing at the same DOM node across snapshots and re-renders, and expires
 * with the document. Lookups see open shadow roots and same-origin frames.
 * Roles and names follow the ARIA rules closely enough for targeting
 * (labels, aria-labelledby, alt, name-from-content only for roles that allow it).
 */
export const HELPERS = `
const __sone = {
  reg() {
    let r = window.__soneRefs;
    if (!r || !(r.byId instanceof Map)) {
      r = { seq: 0, byId: new Map(), ids: new WeakMap(), rects: new WeakMap(), last: null };
      try { Object.defineProperty(window, '__soneRefs', { value: r, configurable: true, writable: true }); } catch (e) { window.__soneRefs = r; }
    }
    return r;
  },
  refOf(el) {
    const r = __sone.reg();
    let id = r.ids.get(el);
    if (!id) {
      id = 'e' + (++r.seq);
      r.ids.set(el, id);
      r.byId.set(id, new WeakRef(el));
      if (r.byId.size > 20000) { for (const [k, w] of r.byId) { const t = w.deref(); if (!t || !t.isConnected) r.byId.delete(k); } }
    }
    return '@' + id;
  },
  isRef(sel) { return typeof sel === 'string' && /^@e[0-9]+$/.test(sel.trim()); },
  roots() {
    if (__sone._roots) return __sone._roots;
    const out = [];
    const visit = (root, depth) => {
      out.push(root);
      if (depth > 8) return;
      const all = root.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) {
        const el = all[i];
        if (el.shadowRoot) visit(el.shadowRoot, depth + 1);
        if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
          let d = null;
          try { d = el.contentDocument; } catch (e) {}
          if (d && d.documentElement) visit(d, depth + 1);
        }
      }
    };
    visit(document, 0);
    __sone._roots = out;
    return out;
  },
  deepAll(sel) {
    const out = [];
    for (const root of __sone.roots()) { const found = root.querySelectorAll(sel); for (let i = 0; i < found.length; i++) out.push(found[i]); }
    return out;
  },
  find(sel) {
    if (__sone.isRef(sel)) {
      const w = __sone.reg().byId.get(sel.trim().slice(1));
      const el = w && w.deref();
      if (!el || !el.isConnected) return { el: null, count: 0, stale: true };
      return { el, count: 1 };
    }
    let nodes = document.querySelectorAll(sel);
    if (!nodes.length) nodes = __sone.deepAll(sel);
    return { el: nodes[0] || null, count: nodes.length };
  },
  staleError(sel) { return 'ref ' + sel + ' is stale: that element left the page. Take a new browser_snapshot for fresh refs.'; },
  findByText(text) {
    const t = text.toLowerCase();
    return __sone.deepAll('a,button,input,[role],[onclick],label,summary').filter((e) => __sone.visible(e))
      .find((e) => (__sone.name(e) || __sone.text(e)).toLowerCase().includes(t)) || null;
  },
  dynamicToken(v) {
    if (!v) return false;
    if (/^(css|sc|jss|emotion|makeStyles|styled|chakra)[-_]/i.test(v)) return true;
    if (/^(:|«)/.test(v)) return true;
    if (/^(radix-|headlessui-|mui-|rc-|react-aria)/i.test(v)) return true;
    if (/^[0-9a-f]{6,}$/i.test(v)) return true;
    if (v.length >= 6 && v.indexOf('-') === -1 && v.indexOf('_') === -1 && /[a-z]/i.test(v) && /[0-9]/.test(v)) return true;
    return false;
  },
  stableSelector(el) {
    if (!el.getAttribute) return null;
    const attrs = ['data-testid', 'data-test', 'data-cy', 'data-qa', 'name', 'aria-label'];
    for (let i = 0; i < attrs.length; i++) {
      const a = attrs[i];
      const v = el.getAttribute(a);
      if (v && !__sone.dynamicToken(v)) {
        const sel = el.tagName.toLowerCase() + '[' + a + '=' + JSON.stringify(v) + ']';
        try { if (document.querySelectorAll(sel).length === 1) return sel; } catch (e) {}
      }
    }
    return null;
  },
  stableOf(el) {
    if (el.getRootNode() !== document) return null;
    if (el.id && !__sone.dynamicToken(el.id)) {
      const s = '#' + CSS.escape(el.id);
      try { if (document.querySelectorAll(s).length === 1) return s; } catch (e) {}
    }
    return __sone.stableSelector(el);
  },
  selectorOf(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el.id && !__sone.dynamicToken(el.id)) return '#' + CSS.escape(el.id);
    const stable = __sone.stableSelector(el);
    if (stable) return stable;
    const parts = [];
    let node = el, guard = 0;
    while (node && node.nodeType === 1 && node !== document.body && guard < 5) {
      guard++;
      let part = node.tagName.toLowerCase();
      if (node.id && !__sone.dynamicToken(node.id)) { parts.unshift('#' + CSS.escape(node.id)); break; }
      const cls = (node.className && typeof node.className === 'string')
        ? node.className.trim().split(/\\s+/).filter((c) => c && !__sone.dynamicToken(c)).slice(0, 2) : [];
      if (cls.length) part += '.' + cls.map((c) => CSS.escape(c)).join('.');
      const parent = node.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter((c) => c.tagName === node.tagName);
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
      }
      parts.unshift(part);
      node = node.parentElement;
    }
    return parts.length ? parts.join(' > ') : null;
  },
  css(el) { return (el.ownerDocument.defaultView || window).getComputedStyle(el); },
  visible(el) {
    if (el.checkVisibility) {
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      const b = el.getBoundingClientRect();
      return b.width > 0 && b.height > 0;
    }
    const s = __sone.css(el);
    const r = el.getBoundingClientRect();
    return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0' && r.width > 0 && r.height > 0;
  },
  frameOffset(el) {
    let x = 0, y = 0, win = el.ownerDocument.defaultView, guard = 0;
    while (win && win !== window && guard < 10) {
      guard++;
      let fe = null;
      try { fe = win.frameElement; } catch (e) {}
      if (!fe) break;
      const fr = fe.getBoundingClientRect();
      const cs = __sone.css(fe);
      x += fr.left + fe.clientLeft + (parseFloat(cs.paddingLeft) || 0);
      y += fr.top + fe.clientTop + (parseFloat(cs.paddingTop) || 0);
      win = fe.ownerDocument.defaultView;
    }
    return { x, y };
  },
  rect(el) {
    const b = el.getBoundingClientRect();
    const o = __sone.frameOffset(el);
    return { left: b.left + o.x, top: b.top + o.y, width: b.width, height: b.height };
  },
  implicitRole(el) {
    const t = el.tagName.toLowerCase();
    switch (t) {
      case 'a': case 'area': return el.hasAttribute('href') ? 'link' : null;
      case 'button': case 'summary': return 'button';
      case 'input': {
        const ty = (el.getAttribute('type') || 'text').toLowerCase();
        if (ty === 'hidden') return null;
        if (ty === 'button' || ty === 'submit' || ty === 'reset' || ty === 'image' || ty === 'file') return 'button';
        if (ty === 'checkbox') return 'checkbox';
        if (ty === 'radio') return 'radio';
        if (ty === 'range') return 'slider';
        if (ty === 'number') return 'spinbutton';
        if (el.hasAttribute('list')) return 'combobox';
        if (ty === 'search') return 'searchbox';
        return 'textbox';
      }
      case 'textarea': return 'textbox';
      case 'select': return (el.multiple || el.size > 1) ? 'listbox' : 'combobox';
      case 'option': return 'option';
      case 'img': return el.getAttribute('alt') === '' ? 'presentation' : 'img';
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': return 'heading';
      case 'nav': return 'navigation';
      case 'main': return 'main';
      case 'aside': return 'complementary';
      case 'form': return 'form';
      case 'dialog': return 'dialog';
      case 'ul': case 'ol': case 'menu': return 'list';
      case 'li': return 'listitem';
      case 'table': return 'table';
      case 'tr': return 'row';
      case 'td': return 'cell';
      case 'th': return 'columnheader';
      case 'details': case 'fieldset': return 'group';
      case 'progress': return 'progressbar';
      case 'iframe': return 'iframe';
      case 'header': return el.closest('article,aside,main,nav,section') ? null : 'banner';
      case 'footer': return el.closest('article,aside,main,nav,section') ? null : 'contentinfo';
      case 'section': return (el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby')) ? 'region' : null;
    }
    if (el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable)) return 'textbox';
    return null;
  },
  role(el) {
    const r = (el.getAttribute('role') || '').trim();
    return r ? r.split(/\\s+/)[0] : __sone.implicitRole(el);
  },
  text(el) {
    const raw = el.shadowRoot || (el.querySelector && el.querySelector('slot')) ? __sone.flatText(el, 0)
      : (el.innerText != null ? el.innerText : (el.textContent || ''));
    return String(raw).replace(/\\s+/g, ' ').trim();
  },
  // Rendered text through shadow roots and slots, which innerText does not follow.
  flatText(node, depth) {
    if (depth > 20) return '';
    let kids = node.shadowRoot ? node.shadowRoot.childNodes : node.childNodes;
    if (node.tagName === 'SLOT') { const a = node.assignedNodes({ flatten: true }); if (a.length) kids = a; }
    let out = '';
    for (const k of kids) {
      if (k.nodeType === 3) out += k.data;
      else if (k.nodeType === 1 && k.tagName !== 'STYLE' && k.tagName !== 'SCRIPT' && k.tagName !== 'TEMPLATE') {
        if (k.tagName !== 'SLOT' && __sone.css(k).display === 'none') continue;
        out += ' ' + __sone.flatText(k, depth + 1) + ' ';
      }
    }
    return out;
  },
  NO_CONTENT_NAME: ['navigation', 'main', 'banner', 'contentinfo', 'complementary', 'form', 'region', 'dialog', 'alertdialog',
    'list', 'table', 'grid', 'tree', 'treegrid', 'group', 'menu', 'menubar', 'tablist', 'toolbar', 'listbox', 'radiogroup',
    'document', 'article', 'application', 'search', 'textbox', 'searchbox', 'combobox', 'spinbutton', 'slider', 'img',
    'presentation', 'none', 'iframe', 'progressbar', 'scrollbar', 'separator', 'log', 'status', 'feed'],
  name(el) {
    const t = el.tagName.toLowerCase();
    let n = '';
    const ids = (el.getAttribute('aria-labelledby') || '').trim();
    if (ids) {
      const root = el.getRootNode();
      n = ids.split(/\\s+/).map((id) => {
        const ref = root.getElementById ? root.getElementById(id) : el.ownerDocument.getElementById(id);
        return ref ? __sone.text(ref) : '';
      }).filter(Boolean).join(' ');
    }
    if (!n) n = el.getAttribute('aria-label') || '';
    if (!n) {
      if (t === 'input' || t === 'textarea' || t === 'select') {
        const ty = (el.getAttribute('type') || '').toLowerCase();
        if (ty === 'button' || ty === 'submit' || ty === 'reset') n = el.value || (ty === 'submit' ? 'Submit' : ty === 'reset' ? 'Reset' : '');
        else if (ty === 'image') n = el.getAttribute('alt') || '';
        else if (el.labels && el.labels.length) n = Array.from(el.labels).map((l) => __sone.text(l)).filter(Boolean).join(' ');
      } else if (t === 'img' || t === 'area') {
        n = el.getAttribute('alt') || '';
      } else if (__sone.NO_CONTENT_NAME.indexOf(__sone.role(el)) === -1) {
        n = __sone.text(el);
        if (!n && el.querySelector) {
          const inner = el.querySelector('img[alt],[aria-label]');
          if (inner) n = inner.getAttribute('alt') || inner.getAttribute('aria-label') || '';
        }
      }
    }
    if (!n) n = el.getAttribute('title') || el.getAttribute('placeholder') || '';
    return String(n).replace(/\\s+/g, ' ').trim().slice(0, 200);
  },
  enabled(el) {
    if (el.matches && el.matches(':disabled')) return false;
    return !(el.closest && el.closest('[aria-disabled="true"]'));
  },
  editable(el) {
    if (el.isContentEditable) return true;
    const t = el.tagName;
    if (t !== 'INPUT' && t !== 'TEXTAREA') return false;
    return !el.readOnly && el.getAttribute('aria-readonly') !== 'true';
  },
  valueOf(el) {
    const t = el.tagName;
    if (t === 'INPUT') {
      const ty = (el.type || '').toLowerCase();
      if (['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'hidden'].indexOf(ty) !== -1) return '';
      if (ty === 'password') return el.value ? '(set)' : '';
      return String(el.value || '').slice(0, 80);
    }
    if (t === 'TEXTAREA') return String(el.value || '').slice(0, 80);
    if (t === 'SELECT') { const o = el.selectedOptions && el.selectedOptions[0]; return o ? o.text.trim().slice(0, 80) : ''; }
    if (el.isContentEditable) return __sone.text(el).slice(0, 80);
    const vn = el.getAttribute('aria-valuenow');
    return vn != null ? (el.getAttribute('aria-valuetext') || vn) : '';
  },
  state(el) {
    const s = [];
    const a = (n) => el.getAttribute(n);
    const t = el.tagName;
    if (!__sone.enabled(el)) s.push('disabled');
    if (t === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) { if (el.indeterminate) s.push('mixed'); else if (el.checked) s.push('checked'); }
    else if (a('aria-checked') === 'true') s.push('checked');
    else if (a('aria-checked') === 'mixed') s.push('mixed');
    if (a('aria-pressed') === 'true') s.push('pressed');
    if (a('aria-selected') === 'true' || (t === 'OPTION' && el.selected)) s.push('selected');
    const ex = t === 'SUMMARY' && el.parentElement && el.parentElement.tagName === 'DETAILS'
      ? String(el.parentElement.open) : a('aria-expanded');
    if (ex === 'true') s.push('expanded'); else if (ex === 'false') s.push('collapsed');
    if (el.required || a('aria-required') === 'true') s.push('required');
    if (el.readOnly || a('aria-readonly') === 'true') s.push('readonly');
    const inv = a('aria-invalid'); if (inv && inv !== 'false') s.push('invalid');
    const cur = a('aria-current'); if (cur && cur !== 'false') s.push('current');
    if (el.getRootNode().activeElement === el) s.push('focused');
    if (t === 'INPUT' && el.type === 'file') s.push('file');
    const v = __sone.valueOf(el);
    if (v) s.push('value=' + JSON.stringify(v));
    return s.join(' ');
  },
  inViewport(el) {
    const r = __sone.rect(el);
    return r.top + r.height > 0 && r.left + r.width > 0 && r.top < innerHeight && r.left < innerWidth;
  },
  box(el) {
    const b = __sone.rect(el);
    return { x: Math.round(b.left), y: Math.round(b.top), width: Math.round(b.width), height: Math.round(b.height) };
  },
  row(el) {
    let state = __sone.state(el);
    if (!__sone.inViewport(el)) state = state ? state + ' offscreen' : 'offscreen';
    return { ref: __sone.refOf(el), role: __sone.role(el) || el.tagName.toLowerCase(), name: __sone.name(el), state, selector: __sone.stableOf(el) };
  },
  ref(el) {
    return { ref: __sone.refOf(el), selector: __sone.selectorOf(el), role: __sone.role(el), name: __sone.name(el), state: __sone.state(el) };
  },
  withFields(el, ref, fields, maxChars) {
    if (!fields || !fields.length) return ref;
    const o = Object.assign({}, ref);
    const m = maxChars || 4000;
    if (fields.includes('text')) o.text = (el.innerText || '').slice(0, m);
    if (fields.includes('html')) o.html = (el.outerHTML || '').slice(0, m);
    if (fields.includes('attributes')) { o.attributes = {}; for (const a of el.attributes) o.attributes[a.name] = a.value; }
    if (fields.includes('value')) o.value = ('value' in el) ? (el.value == null ? null : el.value) : null;
    if (fields.includes('box')) o.box = __sone.box(el);
    return o;
  },
  describe(el) {
    if (!el || el.nodeType !== 1) return 'another element';
    let d = el.tagName.toLowerCase();
    if (el.id) d += '#' + el.id;
    else if (typeof el.className === 'string' && el.className.trim()) d += '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.');
    return d;
  },
  scrollTo(el) { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); },
  stable(el) {
    let moving = false;
    try {
      const anims = el.ownerDocument.getAnimations();
      for (let i = 0; i < anims.length && !moving; i++) {
        const an = anims[i];
        if (an.playState !== 'running') continue;
        const t = an.effect && an.effect.target;
        if (t && t.nodeType === 1 && (t === el || t.contains(el))) moving = true;
      }
    } catch (e) {}
    if (!moving) return true;
    const r = __sone.reg();
    const b = el.getBoundingClientRect();
    const now = Date.now();
    const prev = r.rects.get(el);
    // Two samples inside one frame always agree: keep the earlier one until a frame has passed.
    if (prev && now - prev.t < 16) return false;
    r.rects.set(el, { x: b.x, y: b.y, w: b.width, h: b.height, t: now });
    return !!prev && now - prev.t < 1000 && prev.x === b.x && prev.y === b.y && prev.w === b.width && prev.h === b.height;
  },
  // Why el cannot take a 'kind' action yet, or null when it can. Every reason is retried.
  notActionable(el, kind) {
    if (!el.isConnected) return 'detached from the page';
    if (kind === 'attached') return null;
    if (kind !== 'select') {
      const r = el.getBoundingClientRect();
      const s = __sone.css(el);
      if (r.width <= 0 || r.height <= 0 || s.visibility === 'hidden' || s.display === 'none') return 'not visible';
    }
    if ((kind === 'click' || kind === 'type' || kind === 'select') && !__sone.enabled(el)) return 'disabled';
    if (kind === 'type' && !__sone.editable(el)) return 'not editable';
    if ((kind === 'click' || kind === 'hover' || kind === 'drag') && !__sone.stable(el)) return 'still animating';
    return null;
  },
  // Who receives a pointer event at top-level viewport point (x, y), or null when el does.
  interceptor(el, x, y) {
    const o = __sone.frameOffset(el);
    let hit = el.ownerDocument.elementFromPoint(x - o.x, y - o.y);
    for (let i = 0; hit && hit.shadowRoot && i < 10; i++) {
      const inner = hit.shadowRoot.elementFromPoint(x - o.x, y - o.y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    if (!hit) return 'nothing (outside the viewport)';
    for (let n = hit; n; n = n.parentNode || n.host) if (n === el) return null;
    const label = hit.closest && hit.closest('label');
    if (label && label.control === el) return null;
    return __sone.describe(hit);
  },
  // Resolve an action target: { el, ambiguous } or { error, retry }.
  target(input) {
    if (input.selector) {
      const f = __sone.find(input.selector);
      if (f.stale) return { error: __sone.staleError(input.selector) };
      if (!f.el) return { error: 'no element matches ' + input.selector, retry: true };
      return { el: f.el, ambiguous: f.count > 1 ? f.count : 0 };
    }
    if (input.text) {
      const el = __sone.findByText(input.text);
      return el ? { el, ambiguous: 0 } : { error: 'no visible element with text ' + JSON.stringify(input.text), retry: true };
    }
    return { error: 'no target' };
  },
  // The shared preamble of an action on a resolved target: a not-ready reply, or null to proceed.
  gate(t, kind) {
    if (t.error) return t.retry ? { ok: false, retry: true, reason: t.error } : { ok: false, error: t.error };
    const why = __sone.notActionable(t.el, kind);
    return why ? { ok: false, retry: true, reason: __sone.describe(t.el) + ' is ' + why } : null;
  },
  done(t, extra) {
    const res = Object.assign({ ok: true, ref: __sone.refOf(t.el), name: __sone.name(t.el) }, extra || {});
    if (t.ambiguous > 1) res.ambiguous = t.ambiguous;
    return res;
  },
};
`

const INTERACTIVE_SELECTOR = 'a[href],button,input:not([type="hidden"]),textarea,select,summary,[role],[tabindex]:not([tabindex="-1"]),[onclick],[contenteditable]:not([contenteditable="false"])'

const TREE_TAGS = new Set([
  'main', 'nav', 'header', 'footer', 'aside', 'section', 'article', 'form', 'dialog',
  'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'fieldset', 'label', 'figure', 'iframe',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
])

/** Roles of structure or decoration: the elements list skips them unless the element takes focus or clicks. */
const NON_INTERACTIVE_ROLES = [
  'presentation', 'none', 'generic', 'separator', 'status', 'log', 'marquee', 'timer', 'alert', 'note', 'img', 'figure',
  'region', 'group', 'list', 'listitem', 'tablist', 'toolbar', 'menubar', 'navigation', 'main', 'banner', 'contentinfo',
  'complementary', 'article', 'document', 'feed', 'table', 'rowgroup', 'row', 'cell', 'heading', 'paragraph', 'tooltip',
]

/** How actionable a target must be before an action runs. */
export type ActionKind = 'click' | 'hover' | 'drag' | 'type' | 'select' | 'attached'

export function snapshotScript(input: { include: string[]; filter?: string; max?: number; depth?: number; treeMax?: number; textMaxChars?: number; diff?: boolean }): string {
  const wantMeta = input.include.includes('meta')
  const wantElements = input.include.includes('elements')
  const wantTree = input.include.includes('tree')
  const wantText = input.include.includes('text')
  return `(() => {
    ${HELPERS}
    const out = {};
    ${wantMeta ? `out.url = location.href; out.title = document.title; out.loading = document.readyState !== 'complete';` : ''}
    ${
      wantElements
        ? `const PASSIVE = ${JSON.stringify(NON_INTERACTIVE_ROLES)};
    const actable = (el) => PASSIVE.indexOf(__sone.role(el)) === -1 || el.tabIndex >= 0 || el.hasAttribute('onclick');
    const all = __sone.deepAll(${JSON.stringify(INTERACTIVE_SELECTOR)}).filter((el) => actable(el) && __sone.visible(el));
    let list = all;
    const filter = ${JSON.stringify(input.filter ?? null)};
    if (filter) { const f = filter.toLowerCase(); list = list.filter((el) => (__sone.name(el) + ' ' + (__sone.role(el) || '')).toLowerCase().includes(f)); }
    const cx = innerWidth / 2, cy = innerHeight / 2;
    const inVp = [], outVp = [], dist = new Map();
    for (const el of list) {
      const r = __sone.rect(el);
      if (r.top + r.height > 0 && r.left + r.width > 0 && r.top < innerHeight && r.left < innerWidth) {
        const x = r.left + r.width / 2 - cx, y = r.top + r.height / 2 - cy;
        dist.set(el, x * x + y * y);
        inVp.push(el);
      } else outVp.push(el);
    }
    inVp.sort((a, b) => dist.get(a) - dist.get(b));
    const rows = inVp.concat(outVp).slice(0, ${input.max ?? 40}).map((el) => __sone.row(el));
    const sig = (x) => x.role + '|' + x.name + '|' + x.state.replace(/ ?offscreen/, '');
    const reg = __sone.reg();
    const prev = reg.last;
    const wantDiff = ${input.diff === true};
    if (wantDiff && prev && !filter) {
      const seen = new Set();
      out.elements = [];
      for (const x of rows) {
        seen.add(x.ref);
        const before = prev.get(x.ref);
        if (before !== sig(x)) out.elements.push(Object.assign({ change: before === undefined ? 'added' : 'changed' }, x));
      }
      out.removed = Array.from(prev.keys()).filter((k) => !seen.has(k));
      out.unchanged = rows.length - out.elements.length;
    } else {
      out.elements = rows;
      if (wantDiff) out.diff = 'full: no earlier unfiltered snapshot of this document to compare against';
    }
    if (!filter) reg.last = new Map(rows.map((x) => [x.ref, sig(x)]));
    out.elementsTotal = all.length;`
        : ''
    }
    ${
      wantTree
        ? `const TREE_TAGS = ${JSON.stringify([...TREE_TAGS])};
    const maxDepth = ${input.depth ?? 12};
    let budget = ${input.treeMax ?? 150};
    let treeCut = false;
    const significant = (el) => {
      const role = __sone.role(el);
      if (role) return role !== 'presentation' && role !== 'none';
      return TREE_TAGS.indexOf(el.tagName.toLowerCase()) !== -1;
    };
    const kids = (el) => {
      if (el.shadowRoot) return Array.from(el.shadowRoot.children);
      if (el.tagName === 'SLOT') { const a = el.assignedElements({ flatten: true }); return a.length ? a : Array.from(el.children); }
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        let d = null;
        try { d = el.contentDocument; } catch (e) {}
        return d && d.body ? [d.body] : [];
      }
      return Array.from(el.children);
    };
    const transparent = (el) => el.tagName === 'SLOT' || el.tagName === 'BODY' || __sone.css(el).display === 'contents';
    const collect = (parent, depth) => {
      const nodes = [];
      for (const child of kids(parent)) {
        if (budget <= 0) { treeCut = true; break; }
        if (transparent(child)) { for (const g of collect(child, depth)) nodes.push(g); continue; }
        if (!__sone.visible(child)) continue;
        if (significant(child)) {
          budget--;
          const node = { ref: __sone.refOf(child), role: __sone.role(child) || child.tagName.toLowerCase() };
          const name = __sone.name(child).slice(0, 80);
          if (name) node.name = name;
          const state = __sone.state(child);
          if (state) node.state = state;
          if (depth < maxDepth) { const sub = collect(child, depth + 1); if (sub.length) node.children = sub; }
          else if (kids(child).length) { node.truncated = true; treeCut = true; }
          nodes.push(node);
        } else {
          for (const g of collect(child, depth)) nodes.push(g);
        }
      }
      return nodes;
    };
    out.tree = collect(document.body || document.documentElement, 1);
    if (treeCut) out.treeTruncated = true;`
        : ''
    }
    ${
      wantText
        ? `const __full = (document.body && document.body.innerText || '');
    out.text = __full.slice(0, ${input.textMaxChars ?? 4000});
    if (__full.length > out.text.length) out.textTruncated = true;`
        : ''
    }
    return out;
  })()`
}

export function queryScript(input: {
  role?: string
  text?: string
  selector?: string
  attributes?: Record<string, string>
  visible?: boolean
  max?: number
  fields?: string[]
}): string {
  return `(() => {
    ${HELPERS}
    const role = ${JSON.stringify(input.role ?? null)};
    const text = ${JSON.stringify(input.text ?? null)};
    const sel = ${JSON.stringify(input.selector ?? null)};
    const attrs = ${JSON.stringify(input.attributes ?? null)};
    const visibleOnly = ${input.visible !== false};
    const fields = ${JSON.stringify(input.fields ?? [])};
    let pool;
    if (sel && __sone.isRef(sel)) {
      const f = __sone.find(sel);
      if (f.stale) return { ok: false, error: __sone.staleError(sel) };
      pool = f.el ? [f.el] : [];
    } else pool = __sone.deepAll(sel || '*');
    const tl = text ? text.toLowerCase() : null;
    const matched = [];
    for (const el of pool) {
      if (visibleOnly && !__sone.visible(el)) continue;
      if (role) { const r = (__sone.role(el) || '').toLowerCase(); if (r !== role.toLowerCase() && el.tagName.toLowerCase() !== role.toLowerCase()) continue; }
      if (tl && !((__sone.name(el) + ' ' + (el.innerText || '')).toLowerCase().includes(tl))) continue;
      if (attrs) { let ok = true; for (const k in attrs) { if (el.getAttribute(k) !== String(attrs[k])) { ok = false; break; } } if (!ok) continue; }
      matched.push(el);
    }
    const out = matched.slice(0, ${input.max ?? 20}).map((el) => __sone.withFields(el, __sone.ref(el), fields, 4000));
    return { matches: out, total: matched.length };
  })()`
}

export function inspectScript(input: { selector: string; fields?: string[]; maxChars?: number }): string {
  return `(() => {
    ${HELPERS}
    const sel = ${JSON.stringify(input.selector)};
    const f = __sone.find(sel);
    if (f.stale) return { exists: false, error: __sone.staleError(sel) };
    const el = f.el;
    if (!el) return { exists: false };
    const fields = ${JSON.stringify(input.fields ?? ['text', 'attributes', 'box'])};
    const maxChars = ${input.maxChars ?? 4000};
    const out = { exists: true, ref: __sone.refOf(el), tag: el.tagName.toLowerCase(), role: __sone.role(el), name: __sone.name(el), state: __sone.state(el) };
    if (fields.includes('text')) out.text = (el.innerText || '').slice(0, maxChars);
    if (fields.includes('html')) out.html = (el.outerHTML || '').slice(0, maxChars);
    if (fields.includes('attributes')) { out.attributes = {}; for (const a of el.attributes) out.attributes[a.name] = a.value; }
    if (fields.includes('value')) out.value = ('value' in el) ? (el.value == null ? null : el.value) : null;
    if (fields.includes('box')) out.box = __sone.box(el);
    if (fields.includes('styles')) { const cs = __sone.css(el); out.styles = {}; for (const k of ['display', 'position', 'color', 'backgroundColor', 'fontSize', 'fontWeight', 'visibility', 'opacity']) out.styles[k] = cs[k]; }
    if (fields.includes('context')) {
      const ancestors = []; let p = el.parentElement, g = 0;
      while (p && p !== document.body && g < 6) { g++; ancestors.push({ tag: p.tagName.toLowerCase(), role: __sone.role(p), selector: __sone.selectorOf(p) }); p = p.parentElement; }
      const labels = [];
      if (el.labels) for (const l of el.labels) labels.push((l.innerText || '').trim());
      const formEl = el.closest('form');
      let form = null;
      if (formEl) {
        const ff = Array.from(formEl.querySelectorAll('input,textarea,select,button')).filter((e) => __sone.visible(e)).slice(0, 40).map((e) => __sone.ref(e));
        form = { selector: __sone.selectorOf(formEl), fields: ff };
      }
      out.context = { ancestors, labels, form };
    }
    return out;
  })()`
}

/**
 * Resolve the target into `el` (and its lookup into `t`), returning early
 * with a retryable `{ ok: false, retry: true, reason }` until it is actionable.
 */
function targetPreamble(input: { selector?: string; text?: string }, kind: ActionKind): string {
  return `${HELPERS}
    const t = __sone.target(${JSON.stringify({ selector: input.selector ?? null, text: input.text ?? null })});
    const notReady = __sone.gate(t, ${JSON.stringify(kind)});
    if (notReady) return notReady;
    const el = t.el;`
}

/** Synthetic mouse events at the element's centre, in its own frame's coordinates. */
function pointerEventsScript(input: { selector?: string; text?: string; x?: number; y?: number }, kind: 'click' | 'hover'): string {
  if (input.x != null && input.y != null) {
    return `(() => {
    ${HELPERS}
    const el = document.elementFromPoint(${input.x}, ${input.y});
    if (!el) return { ok: false, error: 'no element at that point' };
    ${pointerDispatch(kind, String(input.x), String(input.y))}
    return { ok: true, ref: __sone.refOf(el), name: __sone.name(el) };
  })()`
  }
  return `(() => {
    ${targetPreamble(input, kind)}
    __sone.scrollTo(el);
    const r = el.getBoundingClientRect();
    ${pointerDispatch(kind, 'r.left + r.width / 2', 'r.top + r.height / 2')}
    return __sone.done(t);
  })()`
}

function pointerDispatch(kind: 'click' | 'hover', x: string, y: string): string {
  const base = `const base = { bubbles: true, cancelable: true, composed: true, clientX: ${x}, clientY: ${y}, view: el.ownerDocument.defaultView || window };`
  if (kind === 'click') {
    return `${base}
    el.dispatchEvent(new MouseEvent('mousedown', base));
    el.dispatchEvent(new MouseEvent('mouseup', base));
    el.dispatchEvent(new MouseEvent('click', base));
    if (typeof el.focus === 'function') el.focus();`
  }
  return `${base}
    el.dispatchEvent(new PointerEvent('pointerover', Object.assign({ pointerType: 'mouse' }, base)));
    el.dispatchEvent(new MouseEvent('mouseover', base));
    el.dispatchEvent(new PointerEvent('pointerenter', Object.assign({ pointerType: 'mouse', bubbles: false }, base)));
    el.dispatchEvent(new MouseEvent('mouseenter', Object.assign({}, base, { bubbles: false })));
    el.dispatchEvent(new PointerEvent('pointermove', Object.assign({ pointerType: 'mouse' }, base)));
    el.dispatchEvent(new MouseEvent('mousemove', base));`
}

export function hoverScript(input: { selector?: string; text?: string; x?: number; y?: number }): string {
  return pointerEventsScript(input, 'hover')
}

export function clickScript(input: { selector?: string; text?: string; x?: number; y?: number }): string {
  return pointerEventsScript(input, 'click')
}

/**
 * The top-level viewport point a trusted (CDP) pointer action should hit. It
 * asks to be retried until the target is actionable and nothing covers the
 * point, so the event lands on the target rather than on an overlay.
 */
export function resolvePointScript(input: { selector?: string; text?: string; x?: number; y?: number; actionKind?: ActionKind }): string {
  if (input.x != null && input.y != null) return `(() => ({ ok: true, x: ${input.x}, y: ${input.y} }))()`
  return `(() => {
    ${targetPreamble(input, input.actionKind ?? 'click')}
    __sone.scrollTo(el);
    const r = __sone.rect(el);
    const left = Math.max(r.left, 0), top = Math.max(r.top, 0);
    const right = Math.min(r.left + r.width, innerWidth), bottom = Math.min(r.top + r.height, innerHeight);
    if (right <= left || bottom <= top) return { ok: false, retry: true, reason: __sone.describe(el) + ' is outside the viewport' };
    const x = (left + right) / 2, y = (top + bottom) / 2;
    const covered = __sone.interceptor(el, x, y);
    if (covered) return { ok: false, retry: true, reason: __sone.describe(el) + ' is covered by ' + covered };
    return __sone.done(t, { x, y });
  })()`
}

export function dragDispatchScript(fromX: number, fromY: number, toX: number, toY: number, opts: { steps: number; holdMs: number; humanize: boolean }): string {
  return `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const STEP_MS = 16;
    const fx = ${fromX}, fy = ${fromY}, tx = ${toX}, ty = ${toY};
    const n = Math.max(1, Math.min(${opts.steps}, 50));
    const hold = Math.max(0, Math.min(${opts.holdMs}, 10000));
    const humanize = ${opts.humanize};
    const ease = (t) => humanize ? (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2) : t;
    const stepDelay = () => humanize ? STEP_MS * (0.5 + Math.random()) : STEP_MS;
    const pointAt = (i) => { const p = i / n, t = ease(p), amp = humanize ? 6 * (1 - p) : 0; return { x: fx + (tx - fx) * t + (Math.random() * 2 - 1) * amp, y: fy + (ty - fy) * t + (Math.random() * 2 - 1) * amp }; };
    const at = (x, y) => document.elementFromPoint(x, y);
    const src = at(fx, fy) || document.body;
    const dragEl = (src.closest && src.closest('[draggable="true"]')) || (src.draggable ? src : null);
    if (dragEl) {
      const dt = new DataTransfer();
      const de = (el, type, x, y) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, dataTransfer: dt }));
      de(dragEl, 'dragstart', fx, fy); await sleep(STEP_MS);
      for (let i = 1; i <= n; i++) { const q = pointAt(i); const el = at(q.x, q.y) || document.body; de(el, i === 1 ? 'dragenter' : 'dragover', q.x, q.y); await sleep(stepDelay()); }
      const tgt = at(tx, ty) || document.body;
      de(tgt, 'dragenter', tx, ty); de(tgt, 'dragover', tx, ty);
      if (hold) await sleep(hold);
      de(tgt, 'drop', tx, ty); await sleep(0);
      de(dragEl, 'dragend', tx, ty);
      return { ok: true, mode: 'html5' };
    }
    const fire = (el, type, x, y, buttons) => {
      const Ctor = type.startsWith('pointer') ? PointerEvent : MouseEvent;
      el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 0, buttons, pointerId: 1, isPrimary: true }));
    };
    fire(src, 'pointerdown', fx, fy, 1);
    fire(src, 'mousedown', fx, fy, 1);
    await sleep(STEP_MS);
    for (let i = 1; i <= n; i++) {
      const q = pointAt(i);
      const el = at(q.x, q.y) || src;
      fire(el, 'pointermove', q.x, q.y, 1);
      fire(el, 'mousemove', q.x, q.y, 1);
      await sleep(stepDelay());
    }
    const dst = at(tx, ty) || src;
    if (hold) await sleep(hold);
    fire(dst, 'pointerup', tx, ty, 0);
    fire(dst, 'mouseup', tx, ty, 0);
    return { ok: true, mode: 'pointer' };
  })()`
}

export function typeScript(input: { text: string; selector?: string; clear?: boolean }): string {
  const resolve = input.selector
    ? targetPreamble({ selector: input.selector }, 'type')
    : `${HELPERS}
    const el = document.activeElement;
    if (!el || el === document.body) return { ok: false, error: 'no input target: pass a selector or ref, or focus a field first' };
    const t = { el };`
  return `(() => {
    ${resolve}
    const text = ${JSON.stringify(input.text)};
    const clear = ${input.clear === true};
    if (typeof el.focus === 'function') el.focus();
    if ('value' in el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
      const view = el.ownerDocument.defaultView || window;
      const proto = el.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      const next = (clear ? '' : el.value) + text;
      setter.call(el, next);
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (el.isContentEditable) {
      if (clear) el.textContent = '';
      el.textContent = (el.textContent || '') + text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
    } else {
      return { ok: false, error: 'target is not editable' };
    }
    return __sone.done(t);
  })()`
}

export function waitCheckScript(input: { selector?: string; selectorGone?: string; text?: string; urlIncludes?: string }): string {
  return `(() => {
    ${HELPERS}
    const sel = ${JSON.stringify(input.selector ?? null)};
    const gone = ${JSON.stringify(input.selectorGone ?? null)};
    const text = ${JSON.stringify(input.text ?? null)};
    const url = ${JSON.stringify(input.urlIncludes ?? null)};
    const selOk = sel ? (() => { const e = __sone.find(sel).el; return !!(e && __sone.visible(e)); })() : true;
    const goneOk = gone ? (() => { const e = __sone.find(gone).el; return !e || !__sone.visible(e); })() : true;
    const textOk = text ? ((document.body && document.body.innerText || '').includes(text)) : true;
    const urlOk = url ? location.href.includes(url) : true;
    return selOk && goneOk && textOk && urlOk;
  })()`
}

export function pressScript(input: { key: string; modifiers?: string[]; selector?: string }): string {
  const resolve = input.selector
    ? targetPreamble({ selector: input.selector }, 'attached')
    : `const el = document.activeElement || document.body;`
  return `(() => {
    ${resolve}
    const key = ${JSON.stringify(input.key)};
    const mods = ${JSON.stringify(input.modifiers ?? [])};
    const init = {
      key, bubbles: true, cancelable: true, composed: true,
      altKey: mods.includes('Alt'), ctrlKey: mods.includes('Control'),
      metaKey: mods.includes('Meta'), shiftKey: mods.includes('Shift'),
    };
    el.dispatchEvent(new KeyboardEvent('keydown', init));
    el.dispatchEvent(new KeyboardEvent('keypress', init));
    el.dispatchEvent(new KeyboardEvent('keyup', init));
    if (key === 'Enter' && !mods.length && el.closest) {
      const form = el.closest('form');
      if (form && form.requestSubmit) { try { form.requestSubmit(); } catch (e) {} }
    }
    return { ok: true, key };
  })()`
}

export function scrollScript(input: { deltaX?: number; deltaY?: number; selector?: string }): string {
  const dx = input.deltaX ?? 0
  const dy = input.deltaY ?? 0
  if (!input.selector) {
    return `(() => {
    window.scrollBy(${dx}, ${dy});
    return { ok: true, scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY) };
  })()`
  }
  return `(() => {
    ${targetPreamble({ selector: input.selector }, 'attached')}
    el.scrollBy(${dx}, ${dy});
    return { ok: true, scrollLeft: Math.round(el.scrollLeft), scrollTop: Math.round(el.scrollTop) };
  })()`
}

export function selectScript(input: { selector: string; value?: string; label?: string; index?: number; checked?: boolean }): string {
  return `(() => {
    ${targetPreamble({ selector: input.selector }, 'select')}
    const value = ${JSON.stringify(input.value ?? null)};
    const label = ${JSON.stringify(input.label ?? null)};
    const index = ${JSON.stringify(input.index ?? null)};
    const checked = ${JSON.stringify(input.checked ?? null)};
    if (el.tagName === 'SELECT') {
      let opt = null;
      if (value != null) opt = Array.from(el.options).find((o) => o.value === value);
      else if (label != null) { const l = label.toLowerCase(); opt = Array.from(el.options).find((o) => o.text.trim().toLowerCase() === l) || Array.from(el.options).find((o) => o.text.toLowerCase().includes(l)); }
      else if (index != null) opt = el.options[index];
      if (!opt) return { ok: false, error: 'option not found' };
      el.value = opt.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, selected: { value: opt.value, label: opt.text.trim() } };
    }
    const ty = (el.getAttribute('type') || '').toLowerCase();
    if (ty === 'checkbox' || ty === 'radio') {
      const want = checked == null ? true : checked;
      if (el.checked !== want) el.click();
      return { ok: true, checked: el.checked };
    }
    return { ok: false, error: 'target is not a <select>, checkbox, or radio' };
  })()`
}

/**
 * An expression evaluating to the element a CSS selector or snapshot ref
 * names, or null — for CDP callers that need the node itself.
 */
export function elementExpression(selector: string): string {
  return `(() => { ${HELPERS} return __sone.find(${JSON.stringify(selector)}).el; })()`
}

export function resolveNavigateUrl(input: { url?: string; port?: number; path?: string; protocol?: string }): string {
  if (input.url) {
    if (/^[a-z]+:\/\//i.test(input.url)) return input.url
    const loopback = /^(localhost|127\.|0\.0\.0\.0)/.test(input.url)
    return (loopback ? 'http://' : 'https://') + input.url
  }
  if (input.port != null) {
    const proto = input.protocol ?? 'http'
    return `${proto}://localhost:${input.port}${input.path ?? ''}`
  }
  throw new Error('Provide url or port to navigate.')
}
