/**
 * no-blank-to-number-input — never convert a text box straight to a number.
 *
 * Repeat bug (2026-11/12, 6+ fixes): `onChange={(e) => setQty(Number(e.target.value))}`
 * turns an emptied box into 0 (a blank quantity saved as 0, "Invalid input format" #2156,
 * blank optional values on job completion #3440) and a half-typed "1." or "-" into NaN.
 * The box then rewrites what the person typed. Number boxes use `NumberBox` / keep the typed
 * text in state and convert once when saving.
 *
 * Flags `Number(x.target.value)`, `parseFloat(x.target.value)`, `parseInt(x.target.value, ...)`
 * and unary `+x.target.value` inside an onChange when the handler never mentions '' / trim /
 * isNaN / isFinite (i.e. never deals with a blank or half-typed box).
 */

// ---------------------------------------------------------------------------
// LEGACY VIOLATIONS — number boxes that already convert straight to a number
// (found 2026-12-22, 16 boxes in 10 files). They hold quantities and prices on
// delivery / order / invoice screens, so they are NOT changed here without
// Mason's say-so (money behaviour); the rule stops NEW ones. Fix the box
// (NumberBox), then DELETE its file from this list — never add to it.
// ---------------------------------------------------------------------------
const LEGACY_VIOLATION_FILES = [
  'src/components/deliveries/QuickDeliveryModal.tsx',
  'src/pages/BlendTicketDetail.tsx',
  'src/pages/DeliveryDetail.tsx',
  'src/pages/FieldApplicationInvoice.tsx',
  'src/pages/FieldStop.tsx',
  'src/pages/InvoiceDetail.tsx',
  'src/pages/NewDelivery.tsx',
  'src/pages/NewVendorBill.tsx',
  'src/pages/OrderDetail.tsx',
  'src/pages/QuoteBuilder.tsx',
  'src/pages/Rebates.tsx',
];

const CONVERTERS = new Set(['Number', 'parseFloat', 'parseInt']);

/** @type {import('eslint').Rule.RuleModule} */
module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Do not turn a text box value straight into a number inside onChange' },
    messages: {
      direct: '{{ how }} turns an emptied box into {{ result }} and rewrites what is being typed. Keep the typed text in state (or use NumberBox) and convert once on save; if you must convert here, handle the blank box (`value === \'\'`) first.',
    },
    schema: [],
  },

  create(context) {
    const sourceCode = context.sourceCode || context.getSourceCode();
    const filename = (context.filename || context.getFilename()).replace(/\\/g, '/');
    if (LEGACY_VIOLATION_FILES.some((f) => filename.endsWith(f))) return {};

    const isTargetValue = (n) =>
      n && n.type === 'MemberExpression' && !n.computed && n.property.type === 'Identifier' && n.property.name === 'value' &&
      n.object.type === 'MemberExpression' && !n.object.computed && n.object.property.type === 'Identifier' && n.object.property.name === 'target';

    const handlesBlank = (text) => /''|""|\.trim\(|isNaN|isFinite|\.length|parseDecimal|parseCents|NumberBox/.test(text);

    function inOnChange(node) {
      for (let p = node.parent; p; p = p.parent) {
        if (p.type === 'JSXAttribute') return p.name.type === 'JSXIdentifier' && p.name.name === 'onChange' ? p : null;
        if (p.type === 'JSXElement') return null;
      }
      return null;
    }

    // Only a typed number box: <input type="number"> / <Input type="number">. A <select> of seasons or
    // months cannot be emptied, so converting its value is fine.
    const isNumberBox = (attr) => {
      const opening = attr.parent;
      if (!opening || opening.type !== 'JSXOpeningElement' || opening.name.type !== 'JSXIdentifier') return false;
      if (opening.name.name !== 'input' && opening.name.name !== 'Input') return false;
      return opening.attributes.some((a) => a.type === 'JSXAttribute' && a.name.name === 'type' &&
        a.value && a.value.type === 'Literal' && a.value.value === 'number');
    };

    function check(node, how, result) {
      const attr = inOnChange(node);
      if (!attr || !isNumberBox(attr)) return;
      if (handlesBlank(sourceCode.getText(attr))) return;
      // `value ? parseFloat(value) : null` already sends a blank box as blank.
      const p = node.parent;
      if (p && p.type === 'ConditionalExpression' && p.consequent === node && isTargetValue(p.test)) return;
      context.report({ node, messageId: 'direct', data: { how, result } });
    }

    return {
      CallExpression(node) {
        if (node.callee.type !== 'Identifier' || !CONVERTERS.has(node.callee.name)) return;
        if (!isTargetValue(node.arguments[0])) return;
        check(node, `${node.callee.name}(…target.value)`, node.callee.name === 'Number' ? '0' : 'NaN');
      },
      UnaryExpression(node) {
        if (node.operator !== '+' || !isTargetValue(node.argument)) return;
        check(node, '+…target.value', '0');
      },
    };
  },
};
