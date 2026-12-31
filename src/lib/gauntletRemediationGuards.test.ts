import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const migration = (name: string) =>
  readFileSync(join(root, 'supabase', 'migrations', name), 'utf8').replace(/\r\n/g, '\n');

describe('full-gauntlet remediation contracts', () => {
  it('persists product add/remove only through the versioned ticket snapshot', () => {
    const sql = migration('20260714230100_blend_ticket_access_and_atomicity.sql');
    const detail = readFileSync(join(root, 'src', 'pages', 'BlendTicketDetail.tsx'), 'utf8');
    expect(sql).toContain('BLEND_TICKET_PRODUCT_SNAPSHOT_INVALID');
    expect(sql).toContain('trg_blend_ticket_product_parent_version');
    expect(sql).toContain('DELETE FROM public.blend_ticket_products btp');
    expect(detail.match(/\.from\('blend_ticket_products'\)/g)).toHaveLength(1);
    expect(detail).toContain('_expected_updated_at: ticket.updated_at');
  });

  it('refuses blend-ticket OCR before the legacy worker reads configuration', () => {
    const edge = readFileSync(
      join(root, 'supabase', 'functions', 'process-blend-ticket', 'index.ts'),
      'utf8',
    );
    expect(edge).toContain('const BLEND_TICKET_OCR_ENABLED = false;');
    expect(edge).toMatch(
      /Deno\.serve\(async \(req: Request\) => \{\s*if \(req\.method === "OPTIONS"\) \{\s*return preflightResponse\(req\);\s*\}\s*if \(!BLEND_TICKET_OCR_ENABLED\) \{\s*return jsonResponse\(\{\s*code: "BLEND_TICKET_OCR_DISABLED",[\s\S]*?\}, 410\);/,
    );
  });

  it('bounds legacy Edge image reads and excludes applicators from its OCR role gate', () => {
    const edge = readFileSync(
      join(root, 'supabase', 'functions', 'process-blend-ticket', 'index.ts'),
      'utf8',
    );
    const guards = readFileSync(
      join(root, 'supabase', 'functions', 'process-blend-ticket', 'guards.ts'),
      'utf8',
    );
    expect(guards).toContain('MAX_BLEND_IMAGE_BYTES');
    expect(guards).toContain('images.length > 20');
    expect(guards).toContain('readBodyWithLimit');
    expect(guards).toContain('signTimeoutMs = fetchTimeoutMs');
    expect(guards).toContain('Promise.race');
    expect(edge).toContain('fetchSignedBlendImage');
    expect(edge).toContain('lease_token');
    expect(edge).toContain('refreshLease');
    expect(edge).toContain('commit_blend_ticket_ocr_result');
    expect(edge).not.toContain('let imageUrl = image.image_url');
    expect(edge).toMatch(
      /requireActiveProfile\(adminClient, caller\.id, \[\s*"admin",\s*"sales_rep",?\s*\]\)/,
    );
    expect(edge).not.toMatch(
      /requireActiveProfile\(adminClient, caller\.id, \[[^\]]*"applicator"/,
    );
    expect(edge).not.toContain('response.arrayBuffer()');
  });
});
