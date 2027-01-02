/**
 * busy-flag-reset-in-finally — a loading / saving flag that is turned on before an
 * `await` must be turned off even when that await throws.
 *
 * Repeat bug (2026-12, 5+ fixes): `setLoading(true); await load(); setLoading(false);`
 * — when the read THROWS (unexpected reply shape, network drop) the line after the await
 * never runs, the tab spins forever, or a Save button stays disabled until reload
 * (Compliance tab #3120, RUP register #3124, Logbook #3121, Team Board Quick Task #3131).
 *
 * Flags `setXxx(true)` (Xxx ending in Loading/Saving/Busy/Submitting/...) inside a function
 * when a later `await` in the same function is not covered by a `try` whose `finally` or
 * `catch` calls the same setter with `false`.
 * Fix: `try { ... } finally { setXxx(false); }`.
 */

// ---------------------------------------------------------------------------
// LEGACY VIOLATIONS — 12 existing spots in these files (found 2026-12-22) whose
// reset line sits after an await outside try/finally. Each is a screen where a
// THROWN read (not a returned error) would leave the spinner on. Low odds in
// practice (supabase returns errors), and several sit on money / stock / login
// screens, so they are not edited here. Fix the spot, then DELETE its file from
// this list — never add to it.
// ---------------------------------------------------------------------------
const LEGACY_VIOLATION_FILES = [
  'src/components/auth/LoginPage.tsx',
  'src/components/auth/ResetPasswordPage.tsx',
  'src/components/jobs/AppliedRecordsManager.tsx',
  'src/components/jobs/FieldWorkReview.tsx',
  'src/components/orders/SaleRep.tsx',
  'src/components/products/ProductStockSplit.tsx',
  'src/components/team/TagsManager.tsx',
  'src/pages/NewDelivery.tsx',
  'src/pages/PaymentAllocation.tsx',
  'src/pages/VendorBillDetail.tsx',
];

const FLAG = /^set\w*(Loading|Saving|Busy|Submitting|Working|Pending|Refreshing|Fetching|Running|Deleting|Sending|Processing|Posting)$/;

/** @type {import('eslint').Rule.RuleModule} */
module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Reset a busy flag in finally so a throwing await cannot leave it on' },
    messages: {
      noFinally:
        '`{{ name }}(true)` is followed by an await that is not inside a try/finally resetting it. If that await throws, the screen keeps spinning (or the button stays disabled) until reload. Wrap the awaits in `try { ... } finally { {{ name }}(false); }`.',
    },
    schema: [],
  },

  create(context) {
    const filename = (context.filename || context.getFilename()).replace(/\\/g, '/');
    if (LEGACY_VIOLATION_FILES.some((f) => filename.endsWith(f))) return {};
    const isFn = (n) => n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression' || n.type === 'FunctionDeclaration';

    const callsWithFalse = (root, name) => {
      let found = false;
      (function walk(node) {
        if (found || !node || typeof node.type !== 'string') return;
        if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === name &&
          node.arguments[0] && node.arguments[0].type === 'Literal' && node.arguments[0].value === false) { found = true; return; }
        for (const key of Object.keys(node)) {
          if (key === 'parent') continue;
          const c = node[key];
          if (Array.isArray(c)) c.forEach(walk);
          else if (c && typeof c.type === 'string') walk(c);
        }
      })(root);
      return found;
    };

    const hasThrow = (root) => {
      let found = false;
      (function walk(node) {
        if (found || !node || typeof node.type !== 'string') return;
        // a catch that returns early skips the reset after the try just like a re-throw
        if (node.type === 'ThrowStatement' || node.type === 'ReturnStatement') { found = true; return; }
        // a callback's own return/throw does not leave the catch
        if (node !== root && (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression' || node.type === 'FunctionDeclaration')) return;
        for (const key of Object.keys(node)) {
          if (key === 'parent') continue;
          const c = node[key];
          if (Array.isArray(c)) c.forEach(walk);
          else if (c && typeof c.type === 'string') walk(c);
        }
      })(root);
      return found;
    };

    // Is `node` inside a try block (not its finally/catch) whose finalizer or handler resets `name`?
    const covered = (node, name, fn, flagPos) => {
      for (let p = node.parent, child = node; p && p !== fn; child = p, p = p.parent) {
        // work inside the catch is covered when the finally resets the flag
        if (p.type === 'TryStatement' && child === p.handler && p.finalizer && callsWithFalse(p.finalizer, name)) return true;
        if (p.type === 'TryStatement' && child === p.block &&
          ((p.finalizer && callsWithFalse(p.finalizer, name)) ||
            // a catch that handles the error (no re-throw) lets the code after the try run, and that code resets the flag
            (p.handler && (callsWithFalse(p.handler, name) || !hasThrow(p.handler))))) return true;
      }
      // the flag is already off once an earlier top-level try/finally of this function that resets it has
      // finished (not one inside an if-branch or a nested function, which may not have run)
      const statements = fn.body && fn.body.type === 'BlockStatement' ? fn.body.body : [];
      const finishedBefore = statements.some((st) => st.type === 'TryStatement' && st.finalizer &&
        st.range[1] < node.range[0] && st.range[0] > flagPos && callsWithFalse(st.finalizer, name));
      return finishedBefore;
    };

    return {
      CallExpression(node) {
        if (node.callee.type !== 'Identifier' || !FLAG.test(node.callee.name)) return;
        const arg = node.arguments[0];
        if (!arg || arg.type !== 'Literal' || arg.value !== true) return;
        let fn = node.parent;
        while (fn && !isFn(fn)) fn = fn.parent;
        if (!fn || !fn.async) return;
        const name = node.callee.name;
        // A function that numbers its requests (seq / cancelled / stale ...) lets the NEWER request own the
        // flag on purpose; resetting it from an old, superseded call would be the bug.
        if (/\b\w*[Ss]eq\w*\b|cancel|stale|requestId|[Gg]eneration|\+\+[\w.]+|[\w.]+\+\+|\+= 1/.test(context.sourceCode.getText(fn))) return;

        let bad = false;
        (function walk(n) {
          if (bad || !n || typeof n.type !== 'string') return;
          if (n !== fn && isFn(n)) return; // other functions have their own flow
          if (n.type === 'AwaitExpression' && n.range[0] > node.range[1] && !covered(n, name, fn, node.range[1])) { bad = true; return; }
          for (const key of Object.keys(n)) {
            if (key === 'parent') continue;
            const c = n[key];
            if (Array.isArray(c)) c.forEach(walk);
            else if (c && typeof c.type === 'string') walk(c);
          }
        })(fn.body);

        // Nothing turns it off at all is a different (and louder) bug; only flag flags that are reset somewhere.
        if (bad && callsWithFalse(fn.body, name)) context.report({ node, messageId: 'noFinally', data: { name } });
      },
    };
  },
};
