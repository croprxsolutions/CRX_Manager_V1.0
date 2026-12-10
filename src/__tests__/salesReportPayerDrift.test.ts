import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('sales report payer calculation', () => {
  it('requires the fast path to be reviewed when its source helpers change', () => {
    const directory = join(process.cwd(), 'supabase/migrations')
    const migrations = readdirSync(directory).filter(name => name.endsWith('.sql')).sort()
    const expected: Record<string, string> = {
      _sales_line_payers: '20270117130000_standing_discount_in_order_profit.sql',
      _order_item_standing_discount_20270109: '20270117130000_standing_discount_in_order_profit.sql',
    }
    for (const [name, migration] of Object.entries(expected)) {
      const definition = new RegExp(`\\bCREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?${name}\\s*\\(`, 'i')
      const latest = migrations.filter(file => definition.test(readFileSync(join(directory, file), 'utf8'))).at(-1)
      expect(latest, `${name} changed: recheck the report fast path against the payer calculation`).toBe(migration)
    }
  })
})
