import assert from "node:assert/strict";
import { renamesMigration, renameWarning, WARNING } from "./migration-rename-warn.mjs";

const mv = "git mv supabase/migrations/20270101000000_a.sql supabase/migrations/20270102000000_a.sql";
assert.equal(renamesMigration(mv), true);
assert.equal(renamesMigration("mv supabase/migrations/a.sql supabase\\migrations\\b.sql"), true);
assert.equal(renamesMigration("git -C C:/x mv supabase/migrations/a.sql supabase/migrations/b.sql"), true);
assert.equal(renamesMigration('Rename-Item "supabase\\migrations\\a.sql" b.sql'), true);
assert.equal(renamesMigration('git -C "C:\\Users\\Mason Wells\\CRX Manager" mv supabase/migrations/a.sql supabase/migrations/b.sql'), true);
assert.equal(renamesMigration("git -c core.quotePath=false mv supabase/migrations/a.sql supabase/migrations/b.sql"), true);
assert.equal(renamesMigration("git --no-pager mv supabase/migrations/a.sql supabase/migrations/b.sql"), true);
assert.equal(renamesMigration("echo mv supabase/migrations/a.sql"), false);
assert.equal(renamesMigration("cd x && git mv supabase/migrations/a.sql supabase/migrations/b.sql"), true);
assert.equal(renamesMigration("git mv src/a.ts src/b.ts"), false);
assert.equal(renamesMigration("cat supabase/migrations/a.sql"), false);
assert.equal(renamesMigration("git add supabase/migrations/a.sql"), false);
assert.equal(renamesMigration("echo done; git status"), false);

const open = async () => ({ number: 7, state: "OPEN" });
assert.match(await renameWarning(mv, ".", { view: open }), /PR #7 is open\. Renumbering is the merge captain's job/);
assert.ok((await renameWarning(mv, ".", { view: open })).includes(WARNING));
assert.equal(await renameWarning(mv, ".", { view: async () => ({ number: 7, state: "MERGED" }) }), "");
assert.equal(await renameWarning(mv, ".", { view: async () => { throw new Error("gh missing"); } }), "");
let asked = false;
assert.equal(await renameWarning("ls", ".", { view: async () => { asked = true; return { state: "OPEN" }; } }), "");
assert.equal(asked, false, "no gh call unless a migration rename is spotted");
console.log("migration-rename-warn tests passed");
