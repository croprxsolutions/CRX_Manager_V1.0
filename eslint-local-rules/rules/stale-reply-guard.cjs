/**
 * stale-reply-guard — a screen effect that loads data and then sets state must drop
 * a reply that arrives after its inputs changed or the screen closed.
 *
 * Repeat bug (2026-11/12, ~10 separate fixes): a slow reply for the PREVIOUS customer /
 * recipe / crew / job landed on the screen after the user had already moved on, so one
 * record showed another's data (BlendRecipes #2918, SalesReports #1996, crews #3718,
 * Blend Tickets #3498, quote history 8331861011 ...). The fix every time was the same:
 * `let cancelled = false; ... if (cancelled) return; ... return () => { cancelled = true; }`
 * or a request number.
 *
 * Flags a `useEffect` whose callback
 *   - has a NON-EMPTY dependency list (an empty list runs once, so no reply can be stale), and
 *   - awaits something and then calls a `setXxx(...)` state setter after that await, and
 *   - returns no cleanup function and shows no guard (cancelled / ignore / aborted /
 *     stale / seq / requestId / token / current / latest / AbortController / signal).
 *
 * Fail-open on purpose: an effect that only calls a loader defined elsewhere
 * (`useEffect(() => { load(); }, [id])`) is not analysed.
 */

// LEGACY: the delivery-undo replay effect answers for a kept key and plan that only change by closing the
// modal, and the key is reset on every outcome. It is a money screen, so it is not edited here (2026-12-22).
// Fix it (cancelled flag), then DELETE it from this list — never add to it.
const LEGACY_VIOLATION_FILES = ['src/components/deliveries/FixDeliveryModal.tsx'];

const GUARD_WORDS = /\b(cancel(?:l)?ed?|ignore\w*|abort\w*|stale\w*|is(?:Current|Active|Mounted|Latest)|\w*[Ss]eq(?:uence)?\w*|requestId|\w*[Rr]equestNo\w*|token|current|latest|signal|active|alive|mounted)\b/;

/** @type {import('eslint').Rule.RuleModule} */
module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Effects that await a read and then set state must ignore replies that arrive late' },
    messages: {
      unguarded:
        'This effect awaits a read and then sets state, but nothing drops a reply that arrives after its inputs changed or the screen closed — a slow reply for the PREVIOUS record would land on the new one. Add `let cancelled = false; ... if (cancelled) return;` after the await and `return () => { cancelled = true; };` (or a request number / AbortController).',
    },
    schema: [],
  },

  create(context) {
    const filename = (context.filename || context.getFilename()).replace(/\\/g, '/');
    if (LEGACY_VIOLATION_FILES.some((f) => filename.endsWith(f))) return {};
    const sourceCode = context.sourceCode || context.getSourceCode();

    const isUseEffect = (callee) =>
      (callee.type === 'Identifier' && callee.name === 'useEffect') ||
      (callee.type === 'MemberExpression' && callee.property.type === 'Identifier' && callee.property.name === 'useEffect');

    const isSetter = (call) =>
      call.type === 'CallExpression' && call.callee.type === 'Identifier' && /^set[A-Z]/.test(call.callee.name);

    // Collect awaits and setter calls, each tagged with the nearest enclosing function.
    function scan(root) {
      const awaits = [];
      const setters = [];
      const returnsFunction = { value: false };
      const stack = [];
      (function walk(node, fn) {
        if (!node || typeof node.type !== 'string') return;
        const isFn = node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression' || node.type === 'FunctionDeclaration';
        const here = isFn ? node : fn;
        if (node.type === 'AwaitExpression') awaits.push({ node, fn: here });
        if (isSetter(node)) setters.push({ node, fn: here });
        if (node.type === 'ReturnStatement' && here === root && node.argument &&
          (node.argument.type === 'ArrowFunctionExpression' || node.argument.type === 'FunctionExpression') &&
          // a cleanup that only removes a listener does not drop a late reply
          GUARD_WORDS.test(sourceCode.getText(node.argument))) {
          returnsFunction.value = true;
        }
        for (const key of Object.keys(node)) {
          if (key === 'parent') continue;
          const child = node[key];
          if (Array.isArray(child)) child.forEach((c) => walk(c, here));
          else if (child && typeof child.type === 'string') walk(child, here);
        }
      })(root, root);
      void stack;
      return { awaits, setters, returnsFunction: returnsFunction.value };
    }

    return {
      CallExpression(node) {
        if (!isUseEffect(node.callee)) return;
        const [effect, deps] = node.arguments;
        if (!effect || (effect.type !== 'ArrowFunctionExpression' && effect.type !== 'FunctionExpression')) return;
        if (!deps || deps.type !== 'ArrayExpression' || deps.elements.length === 0) return;

        const { awaits, setters, returnsFunction } = scan(effect);
        if (returnsFunction) return;
        const staleSetter = setters.some((s) =>
          awaits.some((a) => a.fn === s.fn && a.node.range[0] < s.node.range[0]));
        if (!staleSetter) return;
        if (GUARD_WORDS.test(sourceCode.getText(effect))) return;

        context.report({ node: effect, messageId: 'unguarded' });
      },
    };
  },
};
