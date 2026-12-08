import { parse } from '@babel/parser';

const MARKER = '/*__SNOWHALO_I18N_RUNTIME__*/';
const BEGIN_WORK_TAGS = [0, 1, 3, 5, 6, 7, 10, 11, 13];

function hasMemberAccess(node, objName, propName) {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      if (hasMemberAccess(node[i], objName, propName)) return true;
    }
    return false;
  }
  if (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.object?.type === 'Identifier' &&
    node.object.name === objName &&
    node.property?.type === 'Identifier' &&
    node.property.name === propName
  ) {
    return true;
  }
  for (const k in node) {
    if (k === 'loc' || k === 'start' || k === 'end' || k === 'extra' || k === 'comments') continue;
    const v = node[k];
    if (v && typeof v === 'object' && hasMemberAccess(v, objName, propName)) return true;
  }
  return false;
}

function isBeginWorkSwitch(stmt, wipName) {
  if (!stmt || stmt.type !== 'SwitchStatement') return false;
  const d = stmt.discriminant;
  if (!d || d.type !== 'MemberExpression' || d.computed) return false;
  if (d.object?.type !== 'Identifier' || d.object.name !== wipName) return false;
  if (d.property?.type !== 'Identifier' || d.property.name !== 'tag') return false;
  const seen = new Set();
  for (let i = 0; i < stmt.cases.length; i++) {
    const test = stmt.cases[i].test;
    if (test?.type === 'NumericLiteral') seen.add(test.value);
  }
  for (let i = 0; i < BEGIN_WORK_TAGS.length; i++) {
    if (!seen.has(BEGIN_WORK_TAGS[i])) return false;
  }
  return true;
}

function collectBeginWorkHooks(node, hits) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) collectBeginWorkHooks(node[i], hits);
    return;
  }
  if (
    (node.type === 'FunctionExpression' || node.type === 'FunctionDeclaration') &&
    node.params.length === 3 &&
    node.params[0]?.type === 'Identifier' &&
    node.params[1]?.type === 'Identifier' &&
    node.body?.type === 'BlockStatement'
  ) {
    const curName = node.params[0].name;
    const wipName = node.params[1].name;
    const stmts = node.body.body;
    for (let i = 0; i < stmts.length; i++) {
      if (isBeginWorkSwitch(stmts[i], wipName)) {
        const prefix = stmts.slice(0, i);
        if (hasMemberAccess(prefix, curName, 'memoizedProps') && hasMemberAccess(prefix, wipName, 'pendingProps')) {
          hits.push({
            pos: node.body.start + 1,
            stmt: `globalThis.__shI18nFiber&&globalThis.__shI18nFiber(${curName},${wipName});`
          });
        }
        break;
      }
    }
  }
  for (const k in node) {
    if (k === 'loc' || k === 'start' || k === 'end' || k === 'extra' || k === 'comments') continue;
    const v = node[k];
    if (v && typeof v === 'object') collectBeginWorkHooks(v, hits);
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
  if (typeof code !== 'string' || !code.includes('memoizedProps') || !code.includes('pendingProps')) {
    return { patched: false, code, hits: 0, marker: MARKER };
  }

  let ast;
  try {
    ast = parse(code, { sourceType: 'unambiguous', errorRecovery: true });
  } catch {
    return { patched: false, code, hits: 0, marker: MARKER };
  }

  const hits = [];
  collectBeginWorkHooks(ast.program, hits);
  if (hits.length === 0) {
    return { patched: false, code, hits: 0, marker: MARKER };
  }

  hits.sort((a, b) => a.pos - b.pos);
  const insertPos = findRuntimeInsertPos(ast.program);
  const parts = [code.slice(0, insertPos), MARKER];
  let cursor = insertPos;

  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    if (h.pos < cursor) continue;
    parts.push(code.slice(cursor, h.pos), h.stmt);
    cursor = h.pos;
  }
  parts.push(code.slice(cursor));

  return { patched: true, code: parts.join(''), hits: hits.length, marker: MARKER };
}
