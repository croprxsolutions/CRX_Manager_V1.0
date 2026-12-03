import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase', 'migrations');

function readSql(filename: string): string {
  return readFileSync(join(migrationsDir, filename), 'utf8');
}

function flattenSql(sql: string): string {
  return sql.replace(/^\s*--[^\r\n]*/gm, '').replace(/\s+/g, ' ').trim();
}

function bodyMd5(sql: string, name: string): string {
  const definition = new RegExp(`CREATE OR REPLACE FUNCTION (?:public\\.)?${name}\\(\\)[\\s\\S]*?AS (\\$\\w*\\$)([\\s\\S]*?)\\1`, 'i');
  const body = sql.match(definition)?.[2];
  if (!body) throw new Error(`Missing body for ${name}`);
  return createHash('md5').update(body.replace(/\r/g, '')).digest('hex');
}

function workloadDefinition(sql: string): string {
  const definition = sql.match(
    /CREATE OR REPLACE FUNCTION public\.get_team_workload\(\).*? AS \$function\$ .*? \$function\$;/,
  );
  if (!definition) throw new Error('Missing definition for get_team_workload');
  return definition[0];
}

const migrationFile = readSql('20270415150000_require_active_team_workload_caller.sql');
const priorWorkloadFile = readSql('20261204110000_ki18_batch2_chicago_boards.sql');
const priorMentionFile = readSql('20260206201328_add_team_board_collaboration_features.sql');
const migration = flattenSql(migrationFile);
const teamWorkload = workloadDefinition(migration);

describe('Team Board migration guards', () => {
  const preflight = migration.match(/DO \$preflight\$ (.*?) \$preflight\$;/)?.[1];
  const postflight = migration.match(/DO \$postflight\$ (.*?) \$postflight\$;/)?.[1];

  it('sets a five-second lock timeout and requires the same transaction throughout', () => {
    expect(migration).toMatch(/^SET LOCAL lock_timeout = '5s'; CREATE TEMP TABLE team_workload_comment_mentions_tx ON COMMIT DROP AS SELECT pg_current_xact_id\(\) AS transaction_id; DO \$preflight\$/);
    expect(preflight).toContain("to_regclass('pg_temp.team_workload_comment_mentions_tx') IS NULL");
    expect(postflight).toContain('(SELECT transaction_id FROM pg_temp.team_workload_comment_mentions_tx) IS DISTINCT FROM pg_current_xact_id()');
  });

  it('pins both prior bodies and security settings before replacing them', () => {
    expect(preflight).toContain(`md5(replace(v_workload.prosrc, chr(13), '')) IS DISTINCT FROM '${bodyMd5(priorWorkloadFile, 'get_team_workload')}'`);
    expect(preflight).toContain("v_workload.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp'] OR v_workload.prosecdef IS DISTINCT FROM true OR v_workload.proowner IS DISTINCT FROM 'postgres'::regrole");
    expect(preflight).toContain("FROM unnest(v_workload.proacl) AS g)::text IS DISTINCT FROM '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}'");
    expect(preflight).toContain(`md5(replace(prosrc, chr(13), '')) = '${bodyMd5(priorMentionFile, 'notify_mentioned_users_in_comment')}'`);
    expect(preflight).toContain("proconfig = ARRAY['search_path=public, pg_temp'] AND prosecdef AND proowner = 'postgres'::regrole");
    expect(migration.indexOf('$preflight$;')).toBeLessThan(migration.indexOf(teamWorkload));
  });

  it('requires the legacy comment audit trigger, function body and note lookup index', () => {
    expect(preflight).toContain("JOIN pg_catalog.pg_proc AS p ON p.oid = t.tgfoid WHERE t.tgrelid = 'public.team_note_comments'::regclass AND t.tgname = 'log_comment_changes'");
    expect(preflight).toContain("t.tgfoid = to_regprocedure('public.log_comment_activity()') AND t.tgenabled = 'O' AND t.tgtype = 29 AND t.tgattr::text = '' AND t.tgqual IS NULL");
    expect(preflight).toContain(`md5(replace(p.prosrc, chr(13), '')) = '${bodyMd5(priorMentionFile, 'log_comment_activity')}'`);
    expect(preflight).toContain("a.attrelid = i.indrelid AND a.attnum = i.indkey[0] WHERE i.indexrelid = to_regclass('public.idx_note_activity_log_note_id') AND i.indrelid = 'public.note_activity_log'::regclass AND a.attname = 'note_id' AND i.indisvalid AND i.indpred IS NULL");
  });

  it('pins the new bodies and rejects anonymous or PUBLIC execution after replacement', () => {
    for (const name of ['get_team_workload', 'notify_mentioned_users_in_comment']) {
      expect(postflight).toContain(`('public.${name}()', '${bodyMd5(migrationFile, name)}')`);
    }
    expect(postflight).toContain("md5(replace(v_fn.prosrc, chr(13), '')) IS DISTINCT FROM v_expected.body_md5");
    expect(postflight).toContain("has_function_privilege('anon', v_fn.oid, 'EXECUTE')");
    expect(postflight).toContain("acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'");
    expect(postflight).toContain("FROM unnest(v_fn.proacl) AS g)::text IS DISTINCT FROM '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}'");
  });

  it('checks that precisely the intended insert and mentions-update triggers are enabled', () => {
    expect(postflight).toContain('AND tgfoid = v_mentions_fn) <> 2');
    expect(postflight).toContain("tgname = 'notify_on_comment_mention' AND tgenabled = 'O' AND tgtype = 5 AND tgattr::text = '' AND tgqual IS NULL");
    expect(postflight).toContain("a.attname = 'mentions' AND NOT a.attisdropped");
    expect(postflight).toContain("t.tgname = 'notify_on_comment_mention_update' AND t.tgenabled = 'O' AND t.tgtype = 17 AND t.tgattr::text = a.attnum::text AND t.tgqual IS NOT NULL");
    expect(postflight).toContain("lower(pg_get_triggerdef(t.oid)) ~ ' when [(]+old[.]mentions is distinct from new[.]mentions[)]+ execute function '");
  });

  it('requires private receipt storage with RLS and effective owner privileges', () => {
    expect(postflight).toContain("v_receipts regclass := 'public.team_comment_mention_receipts'::regclass");
    expect(postflight).toContain("WHERE oid = v_receipts AND relrowsecurity AND relowner = 'postgres'::regrole");
    expect(postflight).toContain("OR NOT has_table_privilege('postgres', v_receipts, 'INSERT') OR NOT has_table_privilege('postgres', v_receipts, 'SELECT')");
    expect(postflight).toContain("OR EXISTS ( SELECT 1 FROM (VALUES ('anon'), ('authenticated'), ('service_role')) AS api(role_name) WHERE has_table_privilege(api.role_name::name, v_receipts, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN') OR has_any_column_privilege(api.role_name::name, v_receipts, 'SELECT, INSERT, UPDATE, REFERENCES')");
  });

  it('requires the receipt primary key and cascading foreign key to the comment', () => {
    expect(postflight).toContain("comment_col.attname = 'comment_id' JOIN pg_catalog.pg_attribute AS user_col ON user_col.attrelid = c.conrelid AND user_col.attname = 'user_id'");
    expect(postflight).toContain("WHERE c.conrelid = v_receipts AND c.contype = 'p' AND c.conkey = ARRAY[comment_col.attnum, user_col.attnum]");
    expect(postflight).toContain("target_col.attrelid = c.confrelid AND target_col.attname = 'id' WHERE c.conrelid = v_receipts AND c.contype = 'f' AND c.convalidated AND c.confrelid = 'public.team_note_comments'::regclass AND c.confdeltype = 'c' AND c.conkey = ARRAY[comment_col.attnum] AND c.confkey = ARRAY[target_col.attnum]");
  });
});

describe('#2962 Team Board workload access', () => {
  it('checks the active caller before reading data and preserves the existing workload query', () => {
    const previous = workloadDefinition(flattenSql(priorWorkloadFile));
    const activeProfileGate = "IF NOT public.is_active_profile() THEN "
      + "RAISE EXCEPTION 'INSUFFICIENT_ROLE: active account required' USING ERRCODE = '42501'; END IF;";

    expect(teamWorkload).toContain(`BEGIN ${activeProfileGate} SELECT jsonb_agg`);
    expect(teamWorkload.replace(`${activeProfileGate} `, '')).toBe(
      previous.replace("SET search_path TO 'public', 'pg_temp'", 'SET search_path = public, pg_temp'),
    );
  });

  it('retains authenticated and service-role execution and denies anonymous execution', () => {
    expect(migration).toContain('REVOKE EXECUTE ON FUNCTION public.get_team_workload() FROM PUBLIC, anon;');
    expect(migration).toContain('GRANT EXECUTE ON FUNCTION public.get_team_workload() TO authenticated, service_role;');
  });
});

describe('#2961 Team Board comment mentions', () => {
  const mentionNotification = migration.match(
    /CREATE OR REPLACE FUNCTION public\.notify_mentioned_users_in_comment\(\).*? AS \$function\$ .*? \$function\$;/,
  )?.[0];

  it('keeps the insert trigger and runs a separate update trigger only for changed mentions', () => {
    expect(flattenSql(priorMentionFile)).toContain(
      'CREATE TRIGGER notify_on_comment_mention AFTER INSERT ON team_note_comments '
        + 'FOR EACH ROW EXECUTE FUNCTION notify_mentioned_users_in_comment();',
    );
    expect(migration).not.toMatch(/(?:DROP|CREATE(?: OR REPLACE)?) TRIGGER (?:IF EXISTS )?notify_on_comment_mention\b/);
    expect(migration).toContain(
      'CREATE TRIGGER notify_on_comment_mention_update AFTER UPDATE OF mentions ON public.team_note_comments '
        + 'FOR EACH ROW WHEN (OLD.mentions IS DISTINCT FROM NEW.mentions) '
        + 'EXECUTE FUNCTION public.notify_mentioned_users_in_comment();',
    );
  });

  it('deduplicates added IDs and guards both casts against malformed UUIDs', () => {
    expect(mentionNotification).toContain(
      "WITH added AS ( SELECT CASE WHEN pg_input_is_valid(current_mention.id, 'uuid') THEN current_mention.id::uuid END AS user_id "
        + 'FROM unnest(NEW.mentions) AS current_mention(id) EXCEPT '
        + "SELECT CASE WHEN pg_input_is_valid(prior_mention.id, 'uuid') THEN prior_mention.id::uuid END "
        + 'FROM unnest(previous_mentions) AS prior_mention(id) )',
    );
  });

  it('only notifies on edits by active profiles on undeleted comments and notes', () => {
    expect(mentionNotification).toContain("IF TG_OP = 'UPDATE' THEN IF NEW.deleted_at IS NOT NULL OR NOT public.is_active_profile() THEN RETURN NEW; END IF; previous_mentions := OLD.mentions; mentioner_id := auth.uid(); END IF;");
    expect(mentionNotification).toContain("FROM public.team_notes WHERE id = NEW.note_id AND (TG_OP = 'INSERT' OR deleted_at IS NULL); IF NOT FOUND THEN RETURN NEW; END IF;");
  });

  it('excludes the author and editor and leaves insert notification text and the note link intact', () => {
    expect(mentionNotification).toContain('mentioner_id uuid := NEW.created_by;');
    expect(mentionNotification).toContain('WHERE added.user_id <> NEW.created_by AND added.user_id <> mentioner_id');
    const notePayload = `'mention', 'You were mentioned', commenter_name || ' mentioned you in "' || note_title || '"', 'team_note', NEW.note_id`;
    expect(flattenSql(priorMentionFile)).toContain(notePayload);
    expect(mentionNotification).toContain(notePayload.replace('commenter_name', 'mentioner_name'));
  });

  it('claims mentions only for existing and active recipient profiles', () => {
    expect(mentionNotification).toContain('WHERE added.user_id <> NEW.created_by AND added.user_id <> mentioner_id AND EXISTS ( SELECT 1 FROM public.profiles AS p WHERE p.id = added.user_id AND p.is_active = true )');
  });

  it('records the insert author or signed-in editor as the notification sender', () => {
    expect(mentionNotification).toContain('mentioner_id uuid := NEW.created_by;');
    expect(mentionNotification).toContain('previous_mentions := OLD.mentions; mentioner_id := auth.uid(); END IF;');
    expect(mentionNotification).toMatch(/INSERT INTO public\.notifications \( id, user_id, [^)]*related_entity_id, created_by \) SELECT .* NEW\.note_id, mentioner_id FROM claimed;/);
  });

  it('sends an alert only after claiming the comment and recipient, independently of inbox deletion', () => {
    expect(migration).toContain('PRIMARY KEY (comment_id, user_id)');
    expect(migration).toContain('notification_id uuid NOT NULL DEFAULT gen_random_uuid(),');
    expect(migration).toContain('ALTER TABLE public.team_comment_mention_receipts ENABLE ROW LEVEL SECURITY;');
    expect(migration).toContain('REVOKE ALL ON TABLE public.team_comment_mention_receipts FROM PUBLIC, anon, authenticated, service_role;');
    expect(mentionNotification).toContain('INSERT INTO public.team_comment_mention_receipts (comment_id, user_id) SELECT NEW.id, added.user_id');
    expect(mentionNotification).toMatch(/ON CONFLICT \(comment_id, user_id\) DO NOTHING RETURNING notification_id, user_id \) INSERT INTO public\.notifications \( id, user_id, [^)]*\) SELECT claimed\.notification_id, claimed\.user_id, .* FROM claimed;/);
  });

  it('uses the original per-comment audit snapshot for older notifications', () => {
    expect(mentionNotification).toContain("AND (TG_OP = 'INSERT' OR NOT EXISTS ( SELECT 1 FROM public.note_activity_log AS activity");
    expect(mentionNotification).toContain("WHERE activity.note_id = OLD.note_id AND activity.user_id = OLD.created_by AND activity.action_type = 'commented' AND activity.changes #>> '{comment,id}' = NEW.id::text");
    expect(mentionNotification).toContain("THEN activity.changes #> '{comment,mentions}' ELSE '[]'::jsonb END");
    expect(mentionNotification).toContain("CASE WHEN pg_input_is_valid(original_mention.id, 'uuid') THEN original_mention.id::uuid END = added.user_id");
  });
});
