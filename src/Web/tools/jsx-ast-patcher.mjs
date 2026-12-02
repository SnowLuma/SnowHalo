import { parse } from '@babel/parser';

const MARKER = '/*__SNOWHALO_I18N_RUNTIME__*/';

function getPropKeyName(prop) {
  if (!prop || prop.type !== 'ObjectProperty' || prop.computed) return null;
  if (prop.key.type === 'Identifier') return prop.key.name;
  if (prop.key.type === 'StringLiteral') return prop.key.value;
  return null;
}

function isReactElementObject(node) {
  if (node.type !== 'ObjectExpression') return false;
  const len = node.properties.length;
  if (len < 4 || len > 8) return false;
  let mask = 0;
  for (let i = 0; i < len; i++) {
    const name = getPropKeyName(node.properties[i]);
    if (name === '$$typeof') mask |= 1;
    else if (name === 'type') mask |= 2;
    else if (name === 'key') mask |= 4;
    else if (name === 'props') mask |= 8;
  }
  return mask === 15;
}

function collectElementNodes(node, hits) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) collectElementNodes(node[i], hits);
    return;
  }
  if (isReactElementObject(node)) {
    hits.push({ start: node.start, end: node.end });
    return;
  }
  for (const k in node) {
    if (k === 'loc' || k === 'start' || k === 'end' || k === 'extra' || k === 'comments') continue;
    const v = node[k];
    if (v && typeof v === 'object') collectElementNodes(v, hits);
  }
}

function findRuntimeInsertPos(program) {
  let pos = 0;
  const body = program?.body;
  if (!Array.isArray(body)) return 0;
  for (let i = 0; i < body.length; i++) {
    const stmt = body[i];
    if (stmt.type === 'ImportDeclaration') {
      pos = stmt.end;
      continue;
    }
    if (stmt.type === 'ExpressionStatement' && stmt.expression?.type === 'StringLiteral' && stmt.start <= pos + 32) {
      pos = stmt.end;
      continue;
    }
    break;
  }
  return pos;
}

export function patchReactJsxBundle(code) {
  if (typeof code !== 'string' || (!code.includes('react.transitional.element') && !code.includes('react.element'))) {
    return { patched: false, code, hits: 0, marker: MARKER };
  }

  let ast;
  try {
    ast = parse(code, { sourceType: 'unambiguous', errorRecovery: true });
  } catch {
    return { patched: false, code, hits: 0, marker: MARKER };
  }

  const hits = [];
  collectElementNodes(ast.program, hits);
  if (hits.length === 0) {
    return { patched: false, code, hits: 0, marker: MARKER };
  }

  const insertPos = findRuntimeInsertPos(ast.program);
  const parts = [code.slice(0, insertPos), MARKER];
  let cursor = insertPos;

  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    if (h.start < cursor) continue;
    parts.push(
      code.slice(cursor, h.start),
      '((globalThis.__shI18nEl||((e)=>e))(',
      code.slice(h.start, h.end),
      '))'
    );
    cursor = h.end;
  }
  parts.push(code.slice(cursor));

  return { patched: true, code: parts.join(''), hits: hits.length, marker: MARKER };
}
