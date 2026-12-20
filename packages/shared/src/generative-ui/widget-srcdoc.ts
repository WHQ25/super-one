/**
 * The document a widget actually runs in, and the bridge it talks to its host through.
 *
 * Shared because both surfaces mount the *same* agent-authored code: the desktop chat in
 * an `<iframe sandbox="allow-scripts">`, and the phone in a nested iframe inside the chat
 * WebView. A widget that resizes, calls `sendPrompt`, or opens a link has to behave
 * identically on both, so the script that defines those affordances lives in one place
 * rather than being reimplemented per surface.
 */
import { SVG_STYLES } from './svg-styles'
import { buildWidgetCsp, checkCdnViolations, rewriteCdnUrls } from './cdn-allowlist'
import { createComposerApi } from '../miniapp-api-runtime'

export const WIDGET_MESSAGE_TYPES = [
  'widget-ready',
  'widget-resize',
  'widget-sendPrompt',
  'widget-requestInput',
  'widget-input-result',
  'widget-composer-open',
  'widget-composer-result',
  'widget-composer-dispose',
  'widget-openLink',
  'widget-wheel',
  'widget-touch-scroll',
  'widget-state-set',
  'widget-state-restore',
  'widget-csp-violation',
  'widget-stream-patch',
  'widget-stream-finalize',
  'widget-stream-finalized',
] as const

export const WIDGET_STATE_MAX_BYTES = 64 * 1024

export function sanitizeWidgetState(value: unknown): { ok: true; value: unknown } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined }
  try {
    const json = JSON.stringify(value)
    if (typeof json !== 'string') return { ok: false }
    if (new TextEncoder().encode(json).byteLength > WIDGET_STATE_MAX_BYTES) return { ok: false }
    return { ok: true, value: JSON.parse(json) }
  } catch {
    return { ok: false }
  }
}

function serializeInlineState(value: unknown): string {
  const checked = sanitizeWidgetState(value)
  if (!checked.ok || checked.value === undefined) return 'undefined'
  return JSON.stringify(checked.value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

export type WidgetMessageType = (typeof WIDGET_MESSAGE_TYPES)[number]

/**
 * The width a host gives the widget iframe: its container's width, floored to a whole pixel.
 *
 * A frame's viewport is snapped to the pixel grid on its own, so a fractional box (say
 * 600.25px) lays its document out at 600.5px and clips the overflow at the frame edge.
 * A widget that fills the frame loses its right edge — typically a hairline border.
 */
export const WIDGET_FRAME_WIDTH = 'round(down, 100%, 1px)'

/**
 * The width a `fixed` widget is laid out at. It matches the width the widget manual
 * tells agents to design for, so a container at least this wide renders the widget
 * as written and only a narrower one scales it down.
 */
export const WIDGET_FIXED_LAYOUT_WIDTH = 680

export function widgetBodyStyle(isSVG: boolean): string {
  return isSVG
    ? 'margin:0;display:flex;align-items:center;justify-content:center;min-height:100%;background:transparent;color:var(--color-text-primary);'
    : 'margin:0;font-family:system-ui,-apple-system,sans-serif;background:transparent;color:var(--color-text-primary);'
}

/**
 * A touch that lands on a control belongs to the widget; anything else is the user
 * trying to scroll the transcript underneath it. Without this split a widget that
 * fills the screen becomes a scroll trap on a phone — and forwarding every touch
 * instead would break every slider and button a widget ships.
 *
 * A second finger ends forwarding for the rest of the gesture: it is a pinch zooming the
 * page, and the first finger's travel during it is not a scroll.
 */
const TOUCH_SCROLL_SCRIPT = `
  var interactive='input,select,textarea,button,a,canvas,[role=button],[role=slider],[onclick],[data-interactive]';
  var startY=0,forwarding=false;
  document.addEventListener('touchstart',function(e){
    var t=e.touches[0];
    startY=t?t.clientY:0;
    forwarding=e.touches.length===1&&!(e.target&&e.target.closest&&e.target.closest(interactive));
  },{passive:true});
  document.addEventListener('touchmove',function(e){
    if(e.touches.length>1)forwarding=false;
    if(!forwarding)return;
    var t=e.touches[0];
    if(!t)return;
    var dy=startY-t.clientY;
    startY=t.clientY;
    if(dy)parent.postMessage({type:'widget-touch-scroll',deltaY:dy},'*');
  },{passive:true});
`

function bridgeScript(touchScroll: boolean, initialState?: unknown, staticBlockedUris?: readonly string[]): string {
  const initialStateLiteral = serializeInlineState(initialState)
  const staticBlockedLiteral = serializeInlineState(staticBlockedUris?.length ? staticBlockedUris.slice(0, 16) : undefined)
  return `<script>
(function(){
  var inputCalls=new Map(),inputSequence=0;
  var composerOnResult;
  var widgetState=${initialStateLiteral};
  var stateListeners=[];
  var stateApi={
    get:function(){return widgetState},
    set:function(next){
      widgetState=next;
      try{parent.postMessage({type:'widget-state-set',state:next},'*')}catch(_e){}
    },
    patch:function(partial){
      if(!partial||typeof partial!=='object'||Array.isArray(partial))return;
      var base=widgetState&&typeof widgetState==='object'&&!Array.isArray(widgetState)?widgetState:{};
      stateApi.set(Object.assign({},base,partial));
    },
    subscribe:function(fn){
      if(typeof fn!=='function')return function(){};
      stateListeners.push(fn);
      return function(){var i=stateListeners.indexOf(fn);if(i>=0)stateListeners.splice(i,1)};
    }
  };
  var composer=(${createComposerApi.toString()})({
    send:function(type,data){parent.postMessage(Object.assign({type:'widget-'+type},data),'*')},
    on:function(type,handler){if(type==='composer-result')composerOnResult=handler}
  });
  window.superone=Object.assign(window.superone||{},{composer:composer,state:stateApi});
  window.addEventListener('message',function(e){
    var d=e.data;
    if(e.source===parent&&d&&d.type==='widget-composer-result'){
      composerOnResult(d);return;
    }
    if(e.source===parent&&d&&d.type==='widget-input-result'){
      var call=inputCalls.get(d.requestId);if(!call)return;inputCalls.delete(d.requestId);
      if(d.error)call.reject(new Error(d.error));else call.resolve();return;
    }
    if(e.source===parent&&d&&d.type==='widget-state-restore'){
      widgetState=d.state;
      for(var i=0;i<stateListeners.length;i++){try{stateListeners[i](widgetState)}catch(_e){}}
      return;
    }
    if(!d||d.type!=='widget-theme')return;
    document.documentElement.classList.toggle('dark',!!d.dark);
    if(d.colorScheme)document.documentElement.style.colorScheme=d.colorScheme;
    if(d.vars)for(var k in d.vars)document.documentElement.style.setProperty(k,d.vars[k]);
  });
  window.sendPrompt=function(t){parent.postMessage({type:'widget-sendPrompt',text:String(t)},'*')};
  window.requestInput=function(spec){
    if(inputCalls.size>=32)return Promise.reject(new Error('Too many pending input requests'));
    var id=String(++inputSequence);
    return new Promise(function(resolve,reject){inputCalls.set(id,{resolve:resolve,reject:reject});
      try{parent.postMessage({type:'widget-requestInput',requestId:id,spec:spec},'*')}
      catch(error){inputCalls.delete(id);reject(error)}
    });
  };
  window.openLink=function(u){parent.postMessage({type:'widget-openLink',url:String(u)},'*')};
  document.addEventListener('click',function(e){
    var a=e.target.closest('a[href]');
    if(a&&/^https?:/.test(a.href)){e.preventDefault();openLink(a.href)}
  });
  var cspReported=new Set();
  function reportCsp(dir,uri){
    var key=dir+'|'+uri;
    if(cspReported.has(key)||cspReported.size>=16)return;
    cspReported.add(key);
    parent.postMessage({type:'widget-csp-violation',directive:dir,blockedUri:uri},'*');
  }
  document.addEventListener('securitypolicyviolation',function(e){
    reportCsp(String(e.effectiveDirective||e.violatedDirective||''),String(e.blockedURI||'inline'));
  });
  var staticBlocked=${staticBlockedLiteral};
  if(Array.isArray(staticBlocked)){for(var bi=0;bi<staticBlocked.length;bi++){reportCsp('external-resource',String(staticBlocked[bi]))}}
  new ResizeObserver(function(){var h=document.body.offsetHeight;if(h>0)parent.postMessage({type:'widget-resize',height:h},'*')}).observe(document.body);
  document.documentElement.style.overflow='hidden';
  document.body.style.overflow='hidden';
  window.addEventListener('wheel',function(e){parent.postMessage({type:'widget-wheel',deltaX:e.deltaX,deltaY:e.deltaY,deltaMode:e.deltaMode},'*')},{passive:true});
${touchScroll ? TOUCH_SCROLL_SCRIPT : ''}
  parent.postMessage({type:'widget-ready'},'*');
})();
</script>`
}

/**
 * The widget palette re-pointed at the host's own theme tokens.
 *
 * `SVG_STYLES` ships a fixed warm-neutral palette that has nothing to do with
 * SuperOne's: in light mode a widget card is `#F5F1EA` cream sitting on a cool
 * near-white transcript, and in dark it is a grey struck a different way. Any
 * widget that follows the manual and puts content on `--color-background-secondary`
 * therefore reads as a slab pasted into the conversation rather than part of it.
 *
 * The keys are the widget-facing contract (documented in the widget manual); the
 * values come from whatever the host resolved for its own surfaces, so a widget
 * inherits the transcript's exact colours — including the per-harness brand hue —
 * instead of approximating them.
 */
export const WIDGET_THEME_TOKEN_SOURCES = {
  '--color-background-primary': '--card',
  '--color-background-secondary': '--muted',
  /**
   * Not `--background`, even though the widget contract calls this one "page bg": the
   * widget body is transparent, so the page *is* the transcript's background, and a
   * meter track or chart gridline painted in it would be invisible. Every widget fill
   * has to sit above that backdrop, and `--card` is the nearest step up that stays
   * distinct from the surface tone above.
   */
  '--color-background-tertiary': '--card',
  '--color-text-primary': '--foreground',
  '--color-text-secondary': '--muted-foreground',
  '--color-text-tertiary': '--muted-foreground',
  // `--color-border-*` stay on the built-in translucent ink on purpose. Widgets draw
  // borders and gridlines on `--color-background-secondary`, and the host's dark
  // `--border` is the same opaque colour as `--muted`, so mapping it made every such
  // line vanish. A translucent ink reads on any host surface, as on the desktop.
  // Short aliases the older diagram styles still read.
  '--p': '--foreground',
  '--s': '--muted-foreground',
  '--t': '--muted-foreground',
  '--bg2': '--muted',
  '--b': '--border',
} as const satisfies Record<string, string>

/**
 * Resolve the host's tokens into the widget contract. `read` is the host's own
 * lookup — a computed style in a DOM, or a fixed map in a test. A token the host
 * cannot resolve is skipped so the widget keeps the built-in default rather than
 * being handed an empty string.
 */
export function widgetThemeVars(read: (token: string) => string): Record<string, string> {
  const vars: Record<string, string> = {}
  for (const [target, source] of Object.entries(WIDGET_THEME_TOKEN_SOURCES)) {
    const value = read(source).trim()
    if (value) vars[target] = value
  }
  return vars
}

export interface WidgetSrcdocOptions {
  touchScroll?: boolean
  colorScheme?: 'light' | 'dark'
  initialState?: unknown
  allowedOrigins?: readonly string[]
}

const STREAM_SHELL_ANIMATION_CSS = '@keyframes _fadeIn{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}@keyframes _pulse{0%,100%{opacity:.4}50%{opacity:.7}}'

const STREAM_SHELL_SCRIPT = `<script>
(function(){
  var root=document.getElementById('__so_stream_root');
  if(!root)return;
  function reportHeight(){
    var h=document.body.offsetHeight;
    if(h>0)parent.postMessage({type:'widget-resize',height:h},'*');
  }
  function syncAttrs(from,to){
    var fa=from.attributes,ta=to.attributes,i;
    for(i=fa.length-1;i>=0;i--){
      var n=fa[i].name;
      if(!to.hasAttribute(n))from.removeAttribute(n);
    }
    for(i=0;i<ta.length;i++){
      var a=ta[i];
      if(from.getAttribute(a.name)!==a.value)from.setAttribute(a.name,a.value);
    }
  }
  function sameNode(a,b){
    if(a.nodeType!==b.nodeType)return false;
    if(a.nodeType===1){
      if(a.tagName!==b.tagName)return false;
      var aid=a.getAttribute('id'),bid=b.getAttribute('id');
      if(aid||bid)return aid===bid;
    }
    return true;
  }
  function patchChildren(from,to,animate){
    var fc=Array.prototype.slice.call(from.childNodes);
    var tc=Array.prototype.slice.call(to.childNodes);
    var len=Math.max(fc.length,tc.length);
    for(var i=0;i<len;i++){
      var f=fc[i],t=tc[i];
      if(!t){if(f)from.removeChild(f);continue;}
      if(!f){
        var added=t.cloneNode(true);
        if(animate&&added.nodeType===1&&added.tagName!=='STYLE'&&added.tagName!=='SCRIPT'){
          added.style.animation='_fadeIn 0.25s ease both';
        }
        from.appendChild(added);
        continue;
      }
      if(!sameNode(f,t)){
        var repl=t.cloneNode(true);
        from.replaceChild(repl,f);
        continue;
      }
      if(f.nodeType===3||f.nodeType===8){
        if(f.nodeValue!==t.nodeValue)f.nodeValue=t.nodeValue;
      }else if(f.nodeType===1){
        if(!f.isEqualNode(t)){
          syncAttrs(f,t);
          patchChildren(f,t,animate);
        }
      }
    }
  }
  function applyHtml(html,animate){
    var holder=document.createElement('div');
    holder.innerHTML=html;
    patchChildren(root,holder,animate);
    reportHeight();
  }
  function runScripts(scripts,idx,done){
    if(idx>=scripts.length){done();return;}
    var item=scripts[idx];
    var el=document.createElement('script');
    if(item.type)el.type=item.type;
    if(item.src){
      el.src=item.src;
      el.onload=function(){runScripts(scripts,idx+1,done)};
      el.onerror=function(){runScripts(scripts,idx+1,done)};
      document.body.appendChild(el);
      return;
    }
    if(item.code)el.textContent=item.code;
    document.body.appendChild(el);
    runScripts(scripts,idx+1,done);
  }
  window.addEventListener('message',function(e){
    if(e.source!==parent)return;
    var d=e.data;
    if(!d||!d.type)return;
    if(d.type==='widget-stream-patch'&&typeof d.html==='string'){
      applyHtml(d.html,true);
      return;
    }
    if(d.type==='widget-stream-finalize'&&typeof d.html==='string'){
      applyHtml(d.html,false);
      var scripts=Array.isArray(d.scripts)?d.scripts:[];
      if(scripts.length===0){
        reportHeight();
        parent.postMessage({type:'widget-stream-finalized'},'*');
        return;
      }
      runScripts(scripts,0,function(){
        try{document.dispatchEvent(new Event('DOMContentLoaded'))}catch(_e){}
        try{window.dispatchEvent(new Event('load'))}catch(_e){}
        reportHeight();
        parent.postMessage({type:'widget-stream-finalized'},'*');
      });
    }
  });
})();
</script>`

function cspMetaTag(allowedOrigins?: readonly string[]): string {
  const csp = buildWidgetCsp(allowedOrigins).replace(/"/g, '&quot;')
  return `<meta http-equiv="Content-Security-Policy" content="${csp}">`
}

export function buildWidgetSrcdoc(
  code: string,
  isSVG: boolean,
  options: WidgetSrcdocOptions = {},
): string {
  const staticBlocked = checkCdnViolations(code, options.allowedOrigins)
  const safeCode = rewriteCdnUrls(code, options.allowedOrigins)
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
${cspMetaTag(options.allowedOrigins)}
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<style>*{box-sizing:border-box}${options.colorScheme ? `html{color-scheme:${options.colorScheme}}` : ''}body{${widgetBodyStyle(isSVG)}}${SVG_STYLES}</style>
</head><body>${safeCode}${bridgeScript(options.touchScroll === true, options.initialState, staticBlocked)}</body></html>`
}

export function buildWidgetStreamShellSrcdoc(
  isSVG: boolean,
  options: WidgetSrcdocOptions = {},
): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
${cspMetaTag(options.allowedOrigins)}
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<style>*{box-sizing:border-box}${STREAM_SHELL_ANIMATION_CSS}${options.colorScheme ? `html{color-scheme:${options.colorScheme}}` : ''}body{${widgetBodyStyle(isSVG)}}${SVG_STYLES}</style>
</head><body><div id="__so_stream_root"></div>${bridgeScript(options.touchScroll === true, options.initialState)}${STREAM_SHELL_SCRIPT}</body></html>`
}
