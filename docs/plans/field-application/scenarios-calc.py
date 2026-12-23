# Reference calculator for SCENARIOS.md: exact fractions, whole cents, no floating point.
#   python -I scenarios-calc.py          prints the tables
#   python -I scenarios-calc.py --check  fails if SCENARIOS.md tables differ from the printed ones
# Rules (SCENARIOS.md "Rules the numbers follow"; CONTRACT-field-billing.md R1-R5):
#   1. Quantity per product per job = job rate x acres actually sprayed. If the tanks used more than 5% above or below
#      that, the office picks planned, actual or typed (Mason, 2026-12-21). Service = sprayed acres.
#   2. Each product, and service, is priced ONCE per job: exact quantity x price, half up to whole cents once.
#   3. That one amount is shared across the payers: each sprayed pass counts its acres x that payer's share of that
#      field on that spray day. A product billed as "actual" or typed counts what each pass's tank put on the field
#      instead of the acres, so a product swapped mid-job is paid by the fields that got it (CRX supply only; if any
#      of those amounts is unknown, acres are used).
#   4. Every payer but the job's grower is rounded down; the grower takes the rest. If the grower has no share of the
#      line, the largest share takes the rest (ties: lowest customer id). Quantity is shared the same way at 4 decimals.
#      No cents, no line (its quantity goes to the taker); a payer who owes a cent shows at least 0.0001.
import io
import math
import re
import sys
from fractions import Fraction as F

MICRO = 100_000_000
MAIN = 'P1'   # the job's customer (the grower)
IDS = {'P1': 3, 'P2': 1, 'P3': 2}   # made-up customer ids: P2 sorts lowest, so ties do not follow payer order
PAYERS = ('P1', 'P2', 'P3')


def cents(x):
    """Exact rational in, whole number out, half up. Never rounds an intermediate value. Amounts are never negative."""
    x = F(x)
    assert x >= 0
    return math.floor(x + F(1, 2))


def take_rest(total, weights):
    """weights: {payer: exact weight}. Everyone but the taker gets their exact part rounded down (rule 4)."""
    w = {p: F(v) for p, v in weights.items() if v > 0}
    assert w
    taker = MAIN if MAIN in w else max(w, key=lambda p: (w[p], -IDS[p]))
    out = {p: math.floor(F(total) * v / sum(w.values())) for p, v in w.items() if p != taker}
    out[taker] = total - sum(out.values())
    assert sum(out.values()) == total and min(out.values()) >= 0
    return out


def pct(**ps):
    out = {p: F(str(v)) * MICRO / 100 for p, v in ps.items()}
    assert sum(out.values()) == MICRO and all(m.denominator == 1 for m in out.values()), ps
    return out


def show(units):
    whole, part = divmod(units, 10000)
    return f'{whole}.{part:04d}'.rstrip('0').rstrip('.')


THIRDS = {'P1': F(33_333_334), 'P2': F(33_333_333), 'P3': F(33_333_333)}
HALF = pct(P1=50, P2=50)
SOLE = pct(P1=100)
FIELDS = {'A': SOLE, 'B': HALF, 'C': THIRDS}
PRICE = {'X': 4137, 'Y': 2319}          # made-up cents per gallon
RATE = {'X': F(1, 4), 'Y': F(3, 16)}    # recipe gallons per acre: 32 and 24 fl oz
SVC = 875                               # made-up cents per acre


def acres(work):
    return sum((F(str(w[1])) for w in work), F(0))


def planned(work, product):
    """Job rate x every sprayed acre, whichever tank sprayed it."""
    return RATE[product] * acres(work)


def flagged(plan, actual):
    """More than 5% off plan either way, or not in the recipe."""
    plan, actual = F(plan), F(actual)
    return actual > 0 if plan == 0 else abs(actual - plan) > plan / 20


def bill(work, qty, prod=None, app=None, service=True, price=None, tank=()):
    """work: list of (split key, acres, {product: tank strength}), one per sprayed pass (or part of a pass per tank).
    The split key names the field, or the field and day when its split changed. Strength is gallons per acre; only the
    ratio between passes matters; None = unknown. qty: {product: billed quantity}. tank: the products billed as "actual" or typed.
    Returns rows (name, unit, total 1/10000 units, total cents, {payer: cents}, {payer: units})."""
    prod = {**FIELDS, **(prod or {})}
    app = {**prod, **(app or {})}
    price = {**PRICE, **(price or {})}
    rows = []

    def row(name, unit, q, rate, amount, table):
        weights = {}
        for w in work:
            for p, share in table[w[0]].items():
                weights[p] = weights.get(p, F(0)) + amount(w) * share
        if not any(weights.values()):
            return
        total, units = cents(F(q) * rate), cents(F(q) * 10000)
        if total or (units and not rate):   # no cents, no line, unless the price itself is $0
            money, shown = take_rest(total, weights), take_rest(units, weights)
            if total:
                keep = [p for p in money if money[p]]
                spare = sum(shown[p] for p in shown if p not in keep)
                top = MAIN if MAIN in keep else max(keep, key=lambda p: (weights[p], -IDS[p]))
                money = {p: money[p] for p in keep}
                shown = {p: max(1, shown[p] + (spare if p == top else 0)) for p in keep}
            rows.append((name, unit, units, total, money, shown))

    def on_acres(w):
        return F(str(w[1]))
    for p, q in qty.items():
        def strength(w, p=p):
            return F(str(w[1])) * F(w[2].get(p, 0))

        known = all(w[2].get(p, 0) is not None for w in work)
        # No tank held it, or any amount is unknown: shared over every sprayed acre.
        by_tank = p in tank and known and any(strength(w) for w in work)
        row(p, 'gal', q, price[p], strength if by_tank else on_acres, prod)
    if service:
        row('Service', 'ac', acres(work), SVC, on_acres, app)
    return rows


def table(rows):
    out = ['| Line | Quantity | Total (cents) | P1 | P2 | P3 |', '|---|---|---|---|---|---|']
    tot = dict.fromkeys(PAYERS, 0)
    for name, unit, units, total, c, u in rows:
        for p in c:
            tot[p] += c[p]
        out.append(f'| {name} | {show(units)} {unit} | {total} | '
                   + ' | '.join(f'{c[p]} ({show(u[p])} {unit})' if p in c else '-' for p in PAYERS) + ' |')
    grand = sum(r[3] for r in rows)
    assert sum(tot.values()) == grand
    out.append(f'| **Total** | | **{grand}** | ' + ' | '.join(f'**{tot[p]}**' for p in PAYERS) + ' |')
    return '\n'.join(out), tot, grand


X, Y, XY = {'X': F(1, 4)}, {'Y': F(3, 16)}, {'X': F(1, 4), 'Y': F(3, 16)}
STD = [('A', 49, X), ('B', 110, X), ('C', 69, X)]
S2W = [('A', 49, X), ('B', 110, X), ('C', '68.7', X)]
S4W = [('A', 49, X), ('B', 110, Y), ('C', 69, Y)]
S4BW = [('A', 49, X), ('B', 40, X), ('B', 70, Y), ('C', 69, Y)]
S7W = [('A', 49, X), ('B Tue', 60, X), ('B Thu', 50, X), ('C', 69, X)]
S24W = [('A', 49, X), ('B', 100, X), ('C', 69, X)]
S26W = [('A', 110, X), ('B', 110, X), ('C', 69, X)]
S32W = [(f, a, XY) for f, a, _ in STD]
NO_P3 = {'C': HALF}
ROWS = {
    'S1': bill(STD, {'X': planned(STD, 'X')}),
    'S2': bill(S2W, {'X': planned(S2W, 'X')}),
    'S3': bill(STD, {'X': 57}, app={'B': SOLE, 'C': HALF}),
    'S4': bill(S4W, {'X': F('12.25'), 'Y': F('33.5625')}, tank=XY),
    'S4b': bill(S4BW, {'X': F('22.25'), 'Y': F('26.0625')}, tank=XY),
    'S5': bill(STD, {'X': 62}, tank=X),
    'S6': bill(STD, {'X': 57}, prod={'B': SOLE}),
    'S7': bill(S7W, {'X': 57}, prod={'B Tue': HALF, 'B Thu': SOLE}),
    'S9': bill(STD, {'X': 57}, prod=NO_P3),
    'S24': bill(S24W, {'X': planned(S24W, 'X')}),
    'S26': bill(S26W, {'X': planned(S26W, 'X')}),
    'S32': bill(S32W, {'X': 57, 'Y': planned(S32W, 'Y')}, service=False),
}
TABLES = {k: table(v) for k, v in ROWS.items()}

# Pins: any change here is a rule change and needs SCENARIOS.md, SPEC.md and the contract updated.
assert take_rest(3, {'P1': 70, 'P2': 30}) == {'P1': 3, 'P2': 0}, 'others round down, the grower takes the rest'
assert take_rest(3, {'P1': 30, 'P2': 70}) == {'P1': 1, 'P2': 2}
assert take_rest(1, {'P1': 0, 'P2': 60, 'P3': 40}) == {'P2': 1, 'P3': 0}, 'grower has no share: largest share takes the rest'
assert take_rest(1, {'P3': 50, 'P2': 50}) == {'P2': 1, 'P3': 0}, 'tie: lowest customer id'
assert take_rest(60375, THIRDS) == {'P1': 20127, 'P2': 20124, 'P3': 20124}, 'thirds'
assert cents(F(6895, 10)) == 690, 'half up on exact values'
# 5% check (either way, exactly 5% passes, a product not in the recipe always flags).
assert planned(STD, 'X') == 57 and not flagged(57, 58) and flagged(57, 62) and flagged(57, 54)
assert not flagged(100, 105) and not flagged(100, 95) and flagged(0, 1) and not flagged(0, 0)
assert flagged(planned(S4W, 'X'), '12.25') and flagged(planned(S24W, 'X'), 58) and flagged(planned(S26W, 'X'), 58)
# Every line is quantity x price rounded once.
assert TABLES['S1'][2] == cents(57 * F(4137)) + cents(228 * F(SVC))
assert TABLES['S2'][2] == cents(F('56.925') * 4137) + cents(F('227.7') * SVC)
assert TABLES['S4b'][2] == cents(F('22.25') * 4137) + cents(F('26.0625') * 2319) + cents(228 * F(SVC))
# S4: only the payers whose fields got a product pay for it (X went on field A only, which is P1's alone).
assert ROWS['S4'][0][4] == {'P1': 50678}
# S4 with "planned" picked for X instead: the plan was for every field, so all three payers share it as in S1.
assert bill(S4W, {'X': 57})[0] == ROWS['S1'][0]
# A product no tank held is shared over every sprayed acre. A stronger tank's field pays more; a trace pays a trace.
assert bill(STD, {'Y': 10}, tank=XY)[0] == bill(STD, {'Y': 10})[0]
MIXED = [('A', 10, {'X': F(1, 2)}), ('B2', 10, {'X': F(1, 4)})]
assert bill(MIXED, {'X': F('7.5')}, prod={'B2': pct(P2=100)}, service=False, tank=X)[0][5] == {'P1': 50000, 'P2': 25000}
# S5: picking "planned" on the flagged product gives S1 exactly; typed 60 bills 60.
assert bill(STD, {'X': 57}) == ROWS['S1'] and bill(STD, {'X': 60}, tank=X)[0][3] == 248220
# S7: a split change mid-job moves money between payers, never the job total.
assert TABLES['S7'][2] == TABLES['S1'][2] and TABLES['S6'][2] == TABLES['S1'][2]
# S24 "actual" instead of "planned" would bill 58 gal.
assert bill(S24W, {'X': 58})[0][3] == 239946
# S30: 1 gal at $10.01 bills exactly $10.01, however many fields; two 50/50 payers get 5.01 (grower) and 5.00.
assert bill([('A', 1, X), ('A', 1, X)], {'X': 1}, service=False, price={'X': 1001})[0][3] == 1001
assert bill([('B', 1, X)], {'X': 1}, service=False, price={'X': 1001})[0][4] == {'P1': 501, 'P2': 500}
# Nothing sprayed: no lines. A second kept pass bills its own acres. Two tanks on one field bill its acres once.
assert bill([], {'X': 0}) == [] and bill([('A', 0, X)], {'X': 0}) == []
assert bill([('A', 10, X), ('A', 10, X)], {'X': 5})[1][2] == 200000 and ROWS['S4b'][2][2] == 2280000
PART = [('A', 10, X), ('B2', 10, {'X': None})]
assert bill(PART, {'X': 10}, prod={'B2': pct(P2=100)}, service=False, tank=X)[0][5] == {'P1': 50000, 'P2': 50000}, 'unknown'
assert bill([('A', 1, X)], {'X': F(1, 10000)}, service=False) == [], 'a priced line of 0 cents is not made'
assert bill([('A', 1, X)], {'X': 1}, service=False, price={'X': 0})[0][3:] == (0, {'P1': 0}, {'P1': 10000}), '$0 item'
# A payer whose share is under a cent has no line; one who owes a cent shows at least 0.0001. The line still adds up.
assert bill([('B', 1, X)], {'X': 1}, service=False, price={'X': 1})[0][4:] == ({'P1': 1}, {'P1': 10000})
assert bill([('B', 1, X)], {'X': F(1, 10000)}, service=False, price={'X': 1000000})[0][4:] == ({'P2': 50, 'P1': 50}, {'P2': 1, 'P1': 1})
# Entry order never changes the money.
assert table(bill(list(reversed(S7W)), {'X': 57}, prod={'B Tue': HALF, 'B Thu': SOLE}))[0] == TABLES['S7'][0]
# S25: P2 paid 100,000 on S1's invoice, then the job is corrected to S24's acres.
assert (TABLES['S1'][1]['P2'], TABLES['S24'][1]['P2']) == (148920, 139374)
assert TABLES['S1'][1]['P3'] == TABLES['S24'][1]['P3'] == 43911, 'correcting field B leaves P3 alone'


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    if '--check' in sys.argv:
        doc = io.open(__file__.replace('scenarios-calc.py', 'SCENARIOS.md'), encoding='utf-8').read().replace('\r\n', '\n')
        bad = [k for k, (t, _, _) in TABLES.items()
               if (m := re.search(r'<!-- calc:' + k + r' -->\n((?:\|[^\n]*\n)+)', doc)) is None or m.group(1).rstrip('\n') != t]
        tags = re.findall(r'<!-- calc:(\w+) -->', doc)
        if sorted(tags) != sorted(TABLES):
            bad.append(f'tags {sorted(tags)} vs tables {sorted(TABLES)}')
        print('SCENARIOS tables match' if not bad else f'MISMATCH: {bad}')
        sys.exit(1 if bad else 0)
    for k, (t, _, _) in TABLES.items():
        print(f'<!-- calc:{k} -->\n{t}\n')
