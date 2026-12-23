// Safe-save plan 2.6 (docs/plans/2026-12-22-safe-save-PLAN.md).
//
// A save sent straight from a screen has to invent its own answer for a lost reply, and most
// got it wrong: a wrong "it failed", a second record, a button stuck on "Saving". useSafeSave
// (src/hooks/useSafeSave.ts) handles that once, so new saves go through it:
//
//   await save.run({ content, send: (key, signal) =>
//     supabase.rpc('save_thing', { ...args, p_idempotency_key: key }).abortSignal(signal) });
//
// What counts as a save: a database function that takes a request key (p_idempotency_key) in the
// generated types, or any call that passes one. What passes: the key is the first parameter of a
// function given as `send`.
//
// SAVES_OUTSIDE holds the saves that existed when the check began, by file and function. It only
// shrinks: moving a save (or deleting it) makes its entry an error until it is taken off, and
// src/lib/eslintSafeSaveRule.test.ts holds the total. Some stay for good because another recovery
// already covers them (useUncertainMutationIntent, usePaymentRecovery, the offline queue); the
// reasons are in docs/plans/2026-12-22-safe-save-rollout-LEDGER.md.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const SAVES_OUTSIDE = require('../saves-outside-safe-save.json');

const ROOT = path.resolve(__dirname, '..', '..');

/** Functions whose generated argument types include a request key. */
function readKeyedFunctions() {
  const types = readFileSync(path.join(ROOT, 'src', 'types', 'supabase.ts'), 'utf8');
  const keyed = new Set();
  let current = null;
  for (const line of types.split(/\r?\n/)) {
    const start = /^ {6}(\w+):/.exec(line);
    if (start) current = start[1];
    if (current && line.includes('p_idempotency_key?:')) keyed.add(current);
  }
  return keyed;
}
let keyedFunctions = null;

function unwrap(expr) {
  while (expr && ['TSAsExpression', 'TSNonNullExpression', 'TSTypeAssertion', 'TSSatisfiesExpression', 'ChainExpression'].includes(expr.type)) {
    expr = expr.expression;
  }
  return expr;
}

const nameOf = (key) => (key.type === 'Identifier' ? key.name : key.value);
const isFunction = (node) => node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression';

/** The value passed as the request key in this call, when the arguments are written in place. */
function keyValue(args) {
  if (!args || args.type !== 'ObjectExpression') return null;
  const property = args.properties.find((p) => p.type === 'Property' && !p.computed && nameOf(p.key) === 'p_idempotency_key');
  return property ? unwrap(property.value) : null;
}

/** Whether the call sits in a `send` function and passes on the key that function was given. */
function isSentBySafeSave(call, key) {
  if (!key || key.type !== 'Identifier') return false;
  for (let node = call.parent; node; node = node.parent) {
    if (!isFunction(node)) continue;
    const property = node.parent;
    const isSend = property && property.type === 'Property' && property.value === node && !property.computed && nameOf(property.key) === 'send';
    const first = node.params[0];
    if (isSend) return Boolean(first && first.type === 'Identifier' && first.name === key.name);
  }
  return false;
}

/** @type {import('eslint').Rule.RuleModule} */
module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'A save goes through useSafeSave, which handles a lost reply' },
    messages: {
      outside:
        "'{{ name }}' is a save sent without useSafeSave, so a lost reply can show a wrong error or save twice. Send it with " +
        '`useSafeSave(...).run({ content, send: (key, signal) => supabase.rpc(...) })`. See src/hooks/useSafeSave.ts and ' +
        'docs/plans/2026-12-22-safe-save-PLAN.md. Do not add it to eslint-local-rules/saves-outside-safe-save.json: that list only shrinks.',
      settled: "'{{ name }}' is no longer sent outside useSafeSave here. Take it off the list for this file in eslint-local-rules/saves-outside-safe-save.json.",
    },
    schema: [],
  },
  create(context) {
    const filename = (context.filename ?? context.getFilename()).replace(/\\/g, '/');
    const file = Object.keys(SAVES_OUTSIDE).find((listed) => filename.endsWith(`/${listed}`) || filename === listed);
    const listed = file ? SAVES_OUTSIDE[file] : [];
    const found = new Set();
    keyedFunctions ??= readKeyedFunctions();

    return {
      CallExpression(node) {
        const callee = unwrap(node.callee);
        if (callee.type !== 'MemberExpression' || callee.computed || callee.property.name !== 'rpc') return;
        const first = unwrap(node.arguments[0]);
        if (!first) return;
        const name = first.type === 'Literal' ? String(first.value) : null;
        const key = keyValue(unwrap(node.arguments[1]));
        if (!key && !(name && keyedFunctions.has(name))) return;
        if (isSentBySafeSave(node, key)) return;
        const shown = name ?? context.sourceCode.getText(first);
        found.add(shown);
        if (!listed.includes(shown)) context.report({ node, messageId: 'outside', data: { name: shown } });
      },
      'Program:exit'(node) {
        for (const name of listed) {
          if (!found.has(name)) context.report({ node, messageId: 'settled', data: { name } });
        }
      },
    };
  },
};
