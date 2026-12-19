(() => {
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
  const STATE_NORMAL = 0;
  const STATE_STRICT_SKIP = 1;
  const STATE_MONO_SKIP = 2;

  const ASCII_LETTER_RE = /[A-Za-z]/;
  const LEADING_WORD_RE = /^[A-Za-z]+/;
  const LEADING_DIGIT_RE = /^\d/;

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

  function computeFiberState(wip, parentState) {
    if (wip.tag === 4) return STATE_NORMAL;
    if (parentState === STATE_STRICT_SKIP) return STATE_STRICT_SKIP;
    if (wip.tag !== 5) return parentState;
    const type = wip.type;
    const props = wip.pendingProps;
    if (!props || typeof type !== 'string') return parentState;
    const cls = typeof props.className === 'string' ? props.className : '';
    if (isStrictSkipped(type, props, cls)) return STATE_STRICT_SKIP;
    if (cls) {
      if (cls.includes('font-sans') && FONT_SANS_RE.test(cls)) return STATE_NORMAL;
      if (cls.includes('font-mono') && FONT_MONO_RE.test(cls)) return STATE_MONO_SKIP;
    }
    return parentState;
  }

  function getParentState(fiberState, wip) {
    let f = wip.return;
    if (!f) return STATE_NORMAL;
    const cached = fiberState.get(f);
    if (cached !== undefined) return cached;
    const chain = [];
    let state = STATE_NORMAL;
    while (f) {
      const s = fiberState.get(f);
      if (s !== undefined) {
        state = s;
        break;
      }
      chain.push(f);
      f = f.return;
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      state = computeFiberState(chain[i], state);
      fiberState.set(chain[i], state);
    }
    return state;
  }

  function translateHostProps(type, props, tr) {
    let nextProps = null;
    if (type !== 'textarea' && props.children !== undefined) {
      const childScope = type === 'button' ? 'button' : 'jsx';
      const nextChildren = translateChildren(props.children, tr, childScope);
      if (nextChildren !== props.children) {
        nextProps = Object.assign({}, props, { children: nextChildren });
      }
    }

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
      type === 'input' &&
      typeof props.value === 'string' &&
      (props.type === 'button' || props.type === 'submit' || props.type === 'reset')
    ) {
      const nextVal = tr(props.value, 'attr');
      if (nextVal !== props.value) {
        if (!nextProps) nextProps = Object.assign({}, props);
        nextProps.value = nextVal;
      }
    }

    return nextProps || props;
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

  function buildScopedMaps(rawScoped) {
    const maps = new Map();
    if (!rawScoped || typeof rawScoped !== 'object') return maps;
    for (const [scope, table] of Object.entries(rawScoped)) {
      if (table && typeof table === 'object') {
        maps.set(scope, new Map(Object.entries(table)));
      }
    }
    return maps;
  }

  function compilePatterns(rawPatterns) {
    const prefixMap = new Map();
    const digit = [];
    const general = [];
    if (!Array.isArray(rawPatterns)) return { prefixMap, digit, general };

    for (let i = 0; i < rawPatterns.length; i++) {
      const entry = rawPatterns[i];
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const src = String(entry[0]);
      let re;
      try {
        re = new RegExp(src, entry[2] || '');
      } catch (_) {
        continue;
      }
      const pair = [re, String(entry[1])];
      const word = src.match(/^\^([A-Za-z]+)(?![?*])/);
      if (word) {
        const key = word[1].toLowerCase();
        let list = prefixMap.get(key);
        if (!list) prefixMap.set(key, list = []);
        list.push(pair);
      } else if (/^\^\(?\\d/.test(src)) {
        digit.push(pair);
      } else {
        general.push(pair);
      }
    }
    return { prefixMap, digit, general };
  }

  function createTranslator(dict) {
    const d = dict && typeof dict === 'object' ? dict : {};
    const exactMap = new Map(Object.entries(d.exact || {}));
    const scopedMaps = buildScopedMaps(d.scoped);
    const patterns = compilePatterns(d.patterns);
    const cache = new Map();

    function matchPattern(core) {
      if (!core.includes(' ') && !core.includes(':')) return null;

      const leadWord = core.match(LEADING_WORD_RE);
      if (leadWord) {
        const hit = runPatternList(patterns.prefixMap.get(leadWord[0].toLowerCase()), core);
        if (hit !== null) return hit;
      } else if (LEADING_DIGIT_RE.test(core)) {
        const hit = runPatternList(patterns.digit, core);
        if (hit !== null) return hit;
      }

      return runPatternList(patterns.general, core);
    }

    function resolve(raw, scope) {
      const core = raw.trim();
      if (!core || looksLikeCodeOrUrl(core)) return raw;

      const hit =
        scopedMaps.get(scope)?.get(core) ??
        exactMap.get(core) ??
        matchPattern(core);

      if (hit == null) return raw;
      if (core.length === raw.length) return hit;
      const start = raw.indexOf(core);
      return raw.slice(0, start) + hit + raw.slice(start + core.length);
    }

    return function translate(raw, scope) {
      if (typeof raw !== 'string' || !raw || raw.length > 360 || !ASCII_LETTER_RE.test(raw)) return raw;

      const cacheKey = scope ? `${scope}\0${raw}` : raw;
      const cached = cache.get(cacheKey);
      if (cached !== undefined) return cached;

      const result = resolve(raw, scope);
      if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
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
    const fiberState = new WeakMap();
    globalThis.__shI18nEnabled = initialEnabled !== false;
    globalThis.__shI18nJsxHooked = true;

    globalThis.__shI18nFiber = function snowhaloFiberHook(current, wip) {
      if (!globalThis.__shI18nEnabled || !wip) return;
      const state = computeFiberState(wip, getParentState(fiberState, wip));
      fiberState.set(wip, state);
      if (state !== STATE_NORMAL) return;
      if (current !== null && current.memoizedProps === wip.pendingProps) return;

      const tag = wip.tag;
      if (tag === 5) {
        const props = wip.pendingProps;
        if (props && typeof wip.type === 'string') {
          wip.pendingProps = translateHostProps(wip.type, props, tr);
        }
      } else if (tag === 7) {
        const ret = wip.return;
        const scope = ret && ret.tag === 5 && ret.type === 'button' ? 'button' : 'jsx';
        wip.pendingProps = translateChildren(wip.pendingProps, tr, scope);
      } else if (tag === 6) {
        const ret = wip.return;
        if (ret && (ret.tag === 5 || ret.tag === 7)) return;
        if (typeof wip.pendingProps === 'string') {
          wip.pendingProps = tr(wip.pendingProps, 'jsx');
        }
      }
    };

    return tr;
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { createTranslator };
  } else if (globalThis.__SH_I18N_DICT__) {
    installJsxHook(globalThis.__SH_I18N_DICT__, true);
  }
})();
