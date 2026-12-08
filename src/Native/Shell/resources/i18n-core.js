(() => {
  const REACT_FRAGMENT = Symbol.for('react.fragment');
  const SKIP_TAGS = new Set([
    'code', 'pre', 'script', 'style', 'svg', 'path',
    'noscript', 'kbd', 'samp', 'var'
  ]);
  const SKIP_CLASSES = [
    'monaco-editor', 'xterm', 'line-content', 'code-block',
    'sh-popover', 'sh-tools', 'sh-opt'
  ];
  const ATTRS = ['title', 'placeholder', 'aria-label', 'alt'];
  const CACHE_LIMIT = 4096;
  const FONT_MONO_RE = /\bfont-mono\b/;
  const FONT_SANS_RE = /\bfont-sans\b/;

  function hasAsciiLetter(s) {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) return true;
    }
    return false;
  }

  function looksLikeCodeOrUrl(s) {
    if (s.includes(';') || s.includes('{') || s.includes('}') || s.includes('=>')) return true;
    if (s.includes(' ')) return false;
    if (s.includes('://') || s[0] === '/') return true;
    if (s.length >= 3 && s[1] === ':' && (s[2] === '\\' || s[2] === '/')) return true;
    const at = s.indexOf('@');
    return at > 0 && s.indexOf('.', at) > at + 1;
  }

  function isStrictSkipped(type, props, cls) {
    if (SKIP_TAGS.has(type)) return true;
    const ce = props.contentEditable;
    if (ce === true || ce === 'true' || ce === '' || ce === 'plaintext-only') return true;
    if (props['data-sh-tools'] || props['data-line-tokens'] !== undefined) return true;
    if (!cls) return false;
    for (let i = 0; i < SKIP_CLASSES.length; i++) {
      if (cls.includes(SKIP_CLASSES[i])) return true;
    }
    return false;
  }

  function isInSkippedContext(el, props) {
    let sawSans = false;
    let type = el.type;
    let p = props;
    let f = el._owner;
    while (true) {
      if (p && typeof type === 'string') {
        const cls = typeof p.className === 'string' ? p.className : '';
        if (isStrictSkipped(type, p, cls)) return true;
        if (cls) {
          const sans = cls.includes('font-sans') && FONT_SANS_RE.test(cls);
          if (!sawSans && !sans && cls.includes('font-mono') && FONT_MONO_RE.test(cls)) return true;
          if (sans) sawSans = true;
        }
      }
      if (!f) return false;
      type = f.type;
      p = f.pendingProps || f.memoizedProps;
      f = f.return;
    }
  }

  function runPatternList(list, core) {
    if (!list) return null;
    for (let i = 0; i < list.length; i++) {
      const [re, tpl] = list[i];
      const out = core.replace(re, tpl);
      if (out !== core) return out;
    }
    return null;
  }

  function createTranslator(dict) {
    const d = dict && typeof dict === 'object' ? dict : {};
    const exactMap = new Map(Object.entries(d.exact || {}));
    const scoped = d.scoped && typeof d.scoped === 'object' ? d.scoped : {};
    const prefixMap = new Map();
    const digitPatterns = [];
    const parenPatterns = [];
    const fallbackPatterns = [];

    if (Array.isArray(d.patterns)) {
      for (let i = 0; i < d.patterns.length; i++) {
        const entry = d.patterns[i];
        if (!Array.isArray(entry) || entry.length < 2) continue;
        const src = String(entry[0]);
        let re;
        try {
          re = new RegExp(src, entry[2] || '');
        } catch (_) {
          continue;
        }
        const pair = [re, String(entry[1])];
        if (src.startsWith('^(.+)')) {
          parenPatterns.push(pair);
        } else if (/^\^(?:\\d|\(\\d|\\+|\\\()/.test(src)) {
          digitPatterns.push(pair);
        } else {
          const m = src.match(/^\^([A-Za-z]+)/);
          if (m) {
            const key = m[1].toLowerCase();
            let list = prefixMap.get(key);
            if (!list) prefixMap.set(key, list = []);
            list.push(pair);
          } else {
            fallbackPatterns.push(pair);
          }
        }
      }
    }

    const cache = new Map();

    function matchPattern(core) {
      if (!core.includes(' ') && !core.includes(':')) return null;

      if (core.endsWith(')')) {
        const hit = runPatternList(parenPatterns, core);
        if (hit !== null) return hit;
      }

      const c0 = core.charCodeAt(0);
      if ((c0 >= 48 && c0 <= 57) || c0 === 43 || c0 === 40) {
        const hit = runPatternList(digitPatterns, core);
        if (hit !== null) return hit;
      }

      let end = 0;
      while (end < core.length) {
        const c = core.charCodeAt(end);
        if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) end++;
        else break;
      }
      if (end > 0) {
        const hit = runPatternList(prefixMap.get(core.slice(0, end).toLowerCase()), core);
        if (hit !== null) return hit;
      }

      return fallbackPatterns.length > 0 ? runPatternList(fallbackPatterns, core) : null;
    }

    function resolve(raw, scope) {
      const core = raw.trim();
      if (!core || looksLikeCodeOrUrl(core)) return raw;

      let lead = '';
      let trail = '';
      if (core.length !== raw.length) {
        const start = raw.indexOf(core);
        lead = raw.slice(0, start);
        trail = raw.slice(start + core.length);
      }

      const scopedTable = scope ? scoped[scope] : null;
      if (scopedTable && Object.prototype.hasOwnProperty.call(scopedTable, core)) {
        return lead + scopedTable[core] + trail;
      }
      const exactHit = exactMap.get(core);
      if (exactHit !== undefined) {
        return lead + exactHit + trail;
      }
      const patHit = matchPattern(core);
      return patHit !== null ? lead + patHit + trail : raw;
    }

    return function translate(raw, scope) {
      if (typeof raw !== 'string' || raw.length === 0 || raw.length > 360) return raw;
      if (!hasAsciiLetter(raw)) return raw;

      const cacheKey = scope ? `${scope}\0${raw}` : raw;
      const cached = cache.get(cacheKey);
      if (cached !== undefined) return cached;

      const result = resolve(raw, scope);
      if (cache.size >= CACHE_LIMIT) cache.clear();
      cache.set(cacheKey, result);
      return result;
    };
  }

  function translateChildren(children, tr, scope) {
    const childScope = scope || 'jsx';
    if (typeof children === 'string') return tr(children, childScope);
    if (!Array.isArray(children) || children.length === 0) return children;

    let allPrimitive = children.length <= 6;
    let hasString = false;
    let primCount = 0;
    for (let i = 0; i < children.length; i++) {
      const item = children[i];
      const t = typeof item;
      if (t === 'string') {
        hasString = true;
        primCount++;
      } else if (t === 'number') {
        primCount++;
      } else if (item != null && t !== 'boolean') {
        allPrimitive = false;
      }
    }
    if (!hasString) return children;

    if (allPrimitive && primCount > 1) {
      let joined = '';
      for (let i = 0; i < children.length; i++) {
        const item = children[i];
        if (typeof item === 'string' || typeof item === 'number') joined += item;
      }
      const whole = tr(joined, childScope);
      if (whole !== joined) return whole;
    }

    let nextArr = null;
    for (let i = 0; i < children.length; i++) {
      const item = children[i];
      if (typeof item !== 'string') continue;
      if (primCount > 1 && item.trim().length <= 2) continue;
      const next = tr(item, childScope);
      if (next === item) continue;
      if (!nextArr) nextArr = children.slice();
      nextArr[i] = next;
    }
    return nextArr || children;
  }

  function installJsxHook(dict, initialEnabled) {
    const tr = createTranslator(dict);
    globalThis.__shI18nEnabled = initialEnabled !== false;
    globalThis.__shI18nJsxHooked = true;

    globalThis.__shI18nEl = function snowhaloJsxElementHook(el) {
      if (!globalThis.__shI18nEnabled || !el) return el;
      const isFragment = el.type === REACT_FRAGMENT;
      if (!isFragment && (typeof el.type !== 'string' || SKIP_TAGS.has(el.type))) return el;
      const props = el.props;
      if (!props) return el;

      let nextProps = null;
      if (el.type !== 'textarea') {
        const childScope = !isFragment && el.type === 'button' ? 'button' : 'jsx';
        const nextChildren = translateChildren(props.children, tr, childScope);
        if (nextChildren !== props.children) {
          nextProps = Object.assign({}, props, { children: nextChildren });
        }
      }

      if (!isFragment) {
        for (let i = 0; i < ATTRS.length; i++) {
          const attr = ATTRS[i];
          const val = props[attr];
          if (typeof val !== 'string') continue;
          const next = tr(val, 'attr');
          if (next === val) continue;
          if (!nextProps) nextProps = Object.assign({}, props);
          nextProps[attr] = next;
        }

        if (
          el.type === 'input' &&
          typeof props.value === 'string' &&
          (props.type === 'button' || props.type === 'submit' || props.type === 'reset')
        ) {
          const nextVal = tr(props.value, 'attr');
          if (nextVal !== props.value) {
            if (!nextProps) nextProps = Object.assign({}, props);
            nextProps.value = nextVal;
          }
        }
      }

      if (!nextProps || isInSkippedContext(el, props)) return el;
      if (!Object.isFrozen(el)) {
        el.props = nextProps;
        return el;
      }
      return Object.assign({}, el, { props: nextProps });
    };

    return tr;
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { createTranslator, installJsxHook };
  } else if (globalThis.__SH_I18N_DICT__) {
    installJsxHook(globalThis.__SH_I18N_DICT__, true);
  }
})();
