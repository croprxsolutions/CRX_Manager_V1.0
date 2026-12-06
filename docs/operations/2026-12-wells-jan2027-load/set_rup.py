"""Sets MANIFEST.csv column is_rup (restricted-use pesticide, from the product label) for the given row ids; all others false.
Usage: python -I set_rup.py <row_id> [<row_id> ...]   (Mason 2026-12-06: "Follow the labels")"""
import csv, io, sys, pathlib
p = pathlib.Path(__file__).parent / 'MANIFEST.csv'
rup = {int(x) for x in sys.argv[1:]}
assert rup, 'give the restricted-use row ids; an empty list would clear every flag'
hdr = next(csv.reader(io.StringIO(p.read_bytes().decode('utf-8'), newline='')))
assert len(hdr) == len(set(hdr)), 'repeated MANIFEST.csv column'
rows = list(csv.DictReader(io.StringIO(p.read_bytes().decode('utf-8'), newline='')))
assert rup <= {int(r['row_id']) for r in rows}
fields = [f for f in rows[0].keys() if f != 'is_rup'] + ['is_rup']
out = io.StringIO(newline='')
w = csv.DictWriter(out, fieldnames=fields, lineterminator='\n')
w.writeheader()
for r in rows:
    r['is_rup'] = 'true' if int(r['row_id']) in rup else 'false'
    w.writerow(r)
p.write_bytes(out.getvalue().encode('utf-8'))
print('rup rows:', sorted(rup))
