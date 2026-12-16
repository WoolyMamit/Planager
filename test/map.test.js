// The map of you: notes Claude keeps about the user in a folder of their vault.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { openDb } from '../src/db.js';
import { UserError } from '../src/core/errors.js';
import {
  MAX_NOTE_BYTES, appendToNote, cleanNotePath, createNote, deleteNote, getChange, listChanges, listNotes, mapContext,
  noteDescription, readNotes, replaceInNote, rewriteNote, searchNotes, undoChange,
} from '../src/core/map.js';
import { plannerContext } from '../src/core/overview.js';
import { checkMapFolder, getSettings, updateSettings } from '../src/core/settings.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'planager-map-'));
const userError = (re) => (err) => err instanceof UserError && re.test(err.message);
const read = (folder, rel) => fs.readFileSync(path.join(folder, ...rel.split('/')), 'utf8');

describe('map folder setting', () => {
  it('accepts a full path, creates a missing last folder and expands ~', () => {
    const base = tmp();
    const folder = path.join(base, 'About me');
    assert.equal(checkMapFolder(folder), folder);
    assert.ok(fs.statSync(folder).isDirectory());
    assert.equal(checkMapFolder(''), '');
    const home = checkMapFolder(`~/${path.relative(os.homedir(), folder)}`);
    if (!path.relative(os.homedir(), folder).startsWith('..')) assert.equal(home, folder);
  });

  it('refuses relative paths, the home folder, a drive root, files and a missing parent', () => {
    const base = tmp();
    assert.throws(() => checkMapFolder('Notes/About me'), userError(/full path/));
    assert.throws(() => checkMapFolder(os.homedir()), userError(/not your home folder/));
    assert.throws(() => checkMapFolder('~'), userError(/not your home folder/));
    assert.throws(() => checkMapFolder(path.parse(base).root), userError(/top of a drive/));
    fs.writeFileSync(path.join(base, 'file.md'), 'x');
    assert.throws(() => checkMapFolder(path.join(base, 'file.md')), userError(/is a file/));
    assert.throws(() => checkMapFolder(path.join(base, 'missing', 'About me')), userError(/does not exist/));
    assert.equal(fs.existsSync(path.join(base, 'missing')), false);
  });

  it('is stored under settings.map and can be turned off', () => {
    const db = openDb(':memory:');
    const folder = path.join(tmp(), 'Map');
    assert.equal(updateSettings(db, { map: { folder } }).map.folder, folder);
    assert.equal(updateSettings(db, { map: { folder: '' } }).map.folder, '');
    assert.throws(() => updateSettings(db, { map: 'x' }), userError(/map must be an object/));
  });
});

describe('note paths', () => {
  it('normalizes to forward slashes and a .md ending', () => {
    assert.equal(cleanNotePath('Energy'), 'Energy.md');
    assert.equal(cleanNotePath(' Work\\Focus.md '), 'Work/Focus.md');
    assert.equal(cleanNotePath('People/Family/Mum.MD'), 'People/Family/Mum.MD');
  });

  it('refuses anything that leaves the folder, hides, or breaks on Windows or in links', () => {
    for (const bad of [
      '', '../x.md', 'a/../../x.md', 'a/./b.md', '/etc/passwd', 'C:\\Windows\\x.md', 'c:x.md', '.obsidian/app.md', 'Work/.hidden.md',
      'a/b/c/d.md', 'Energy?.md', 'What [[link]].md', 'Tag #x.md', 'a|b.md', 'CON.md', 'Work/nul.md', 'Trailing./x.md',
      'Work/ Leading.md', 'x\u202Egnp.md', 'x\u0000.md',
    ]) {
      assert.throws(() => cleanNotePath(bad), UserError, `should refuse ${JSON.stringify(bad)}`);
    }
  });
});

describe('map notes', () => {
  let db;
  let folder;
  beforeEach(() => {
    db = openDb(':memory:');
    folder = path.join(tmp(), 'About me');
    updateSettings(db, { map: { folder } });
  });

  it('says plainly when the map is not set up', () => {
    const off = openDb(':memory:');
    assert.deepEqual(mapContext(off), { set_up: false });
    assert.deepEqual(listChanges(off), []);
    assert.throws(() => createNote(off, { path: 'A.md', content: 'x', reason: 'r' }), userError(/not set up/));
    assert.deepEqual(plannerContext(off).map_of_user, { set_up: false });
  });

  it('creates, appends, replaces, rewrites and deletes, recording each change', () => {
    const made = createNote(db, { path: 'Energy', content: '---\ndescription: When the user has energy\n---\n# Energy\n- slow mornings', reason: 'Stated' });
    assert.equal(made.path, 'Energy.md');
    assert.equal(read(folder, 'Energy.md'), '---\ndescription: When the user has energy\n---\n# Energy\n- slow mornings\n');
    appendToNote(db, { path: 'Energy.md', text: '- fried after work', reason: 'Stated' });
    // $& and $1 in new_text are kept as typed, not treated as replacement patterns.
    replaceInNote(db, { path: 'Energy.md', old_text: 'slow mornings', new_text: 'slow mornings ($& costs)', reason: 'Clarified' });
    assert.match(read(folder, 'Energy.md'), /slow mornings \(\$& costs\)\n- fried after work\n$/);
    const [note] = readNotes(db, ['Energy.md']);
    rewriteNote(db, { path: 'Energy.md', content: '# Energy\nShort now', version: note.version, reason: 'Tidy' });
    assert.equal(read(folder, 'Energy.md'), '# Energy\nShort now\n');
    deleteNote(db, { path: 'Energy.md', reason: 'Wrong' });
    assert.equal(fs.existsSync(path.join(folder, 'Energy.md')), false);
    assert.deepEqual(listChanges(db).map((c) => c.label), [
      'Deleted Energy.md', 'Rewrote Energy.md', 'Edited Energy.md', 'Added to Energy.md', 'Created Energy.md',
    ]);
    const first = getChange(db, listChanges(db).at(-1).id);
    assert.equal(first.before, null);
    assert.match(first.after, /slow mornings/);
  });

  it('refuses unclear or unsafe edits', () => {
    createNote(db, { path: 'Energy.md', content: '- a\n- a\n', reason: 'r' });
    assert.throws(() => createNote(db, { path: 'Energy.md', content: 'x', reason: 'r' }), userError(/already exists/));
    assert.throws(() => createNote(db, { path: 'energy.md', content: 'x', reason: 'r' }), userError(/Energy\.md already exists/));
    assert.throws(() => replaceInNote(db, { path: 'Energy.md', old_text: '- a', new_text: '- b', reason: 'r' }), userError(/appears 2 times/));
    assert.throws(() => replaceInNote(db, { path: 'Energy.md', old_text: 'zzz', new_text: '', reason: 'r' }), userError(/not in Energy\.md/));
    assert.throws(() => rewriteNote(db, { path: 'Energy.md', content: 'x', version: 'stale', reason: 'r' }), userError(/changed since you read it/));
    assert.throws(() => appendToNote(db, { path: 'Missing.md', text: 'x', reason: 'r' }), userError(/does not exist/));
    assert.throws(() => createNote(db, { path: 'B.md', content: 'x' }), userError(/reason is required/));
    assert.throws(() => createNote(db, { path: 'B.md', content: 'x'.repeat(MAX_NOTE_BYTES + 1), reason: 'r' }), userError(/over 64 KB/));
    assert.equal(listChanges(db).length, 1);
  });

  it('edits a note saved with Windows line endings', () => {
    fs.writeFileSync(path.join(folder, 'Win.md'), '# Win\r\n- one\r\n- two\r\n');
    replaceInNote(db, { path: 'Win.md', old_text: '- one\n- two', new_text: '- one\n- three', reason: 'r' });
    assert.equal(read(folder, 'Win.md'), '# Win\r\n- one\r\n- three\r\n');
  });

  it('never follows a link out of the folder', { skip: process.platform === 'win32' }, () => {
    const outside = path.join(path.dirname(folder), 'Private');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'Secret.md'), 'mine');
    fs.symlinkSync(outside, path.join(folder, 'Linked'));
    fs.symlinkSync(path.join(outside, 'Secret.md'), path.join(folder, 'Alias.md'));
    assert.match(readNotes(db, ['Linked/Secret.md'])[0].error, /goes through a link/);
    assert.match(readNotes(db, ['Alias.md'])[0].error, /goes through a link/);
    assert.throws(() => createNote(db, { path: 'Linked/New.md', content: 'x', reason: 'r' }), userError(/goes through a link/));
    assert.throws(() => deleteNote(db, { path: 'Alias.md', reason: 'r' }), userError(/goes through a link/));
    assert.deepEqual(fs.readdirSync(outside), ['Secret.md']);
    assert.deepEqual(listNotes(db).notes, []);
  });

  it('lists only visible notes, with descriptions from the property or the first line', () => {
    fs.mkdirSync(path.join(folder, '.obsidian'));
    fs.writeFileSync(path.join(folder, '.obsidian', 'app.md'), 'settings');
    fs.mkdirSync(path.join(folder, '.trash'));
    fs.writeFileSync(path.join(folder, '.trash', 'Old.md'), 'old');
    fs.writeFileSync(path.join(folder, 'picture.png'), 'png');
    fs.writeFileSync(path.join(folder, 'Plain.md'), '\n## Sleep\nBed by 23:00\n');
    createNote(db, { path: 'Work/Focus.md', content: '---\ndescription: "How the user works best"\ntags: [work]\n---\n# Focus', reason: 'r' });
    assert.deepEqual(listNotes(db).notes.map((n) => [n.path, n.description]), [['Plain.md', 'Sleep'], ['Work/Focus.md', 'How the user works best']]);
    assert.equal(noteDescription('---\ntags: x\n---\n- First point\n'), 'First point');
    assert.deepEqual(searchNotes(db, 'works best').map((r) => r.path), ['Work/Focus.md']);
    assert.deepEqual(searchNotes(db, 'BED 23').map((r) => [r.path, r.lines]), [['Plain.md', ['Bed by 23:00']]]);
  });

  it('undoes the latest change to a note, then the one before, but not past an outside edit', () => {
    createNote(db, { path: 'Energy.md', content: 'v1', reason: 'first' });
    replaceInNote(db, { path: 'Energy.md', old_text: 'v1', new_text: 'v2', reason: 'second' });
    let [latest, older] = listChanges(db);
    assert.deepEqual([latest.undoable, older.undoable], [true, false]);
    assert.throws(() => undoChange(db, older.id), userError(/has changed since/));
    undoChange(db, latest.id);
    assert.equal(read(folder, 'Energy.md'), 'v1\n');
    [, latest, older] = listChanges(db);
    assert.deepEqual([latest.undone, older.undoable], [true, true]);
    assert.throws(() => undoChange(db, latest.id), userError(/already undone/));

    // The user edits the note in Obsidian: Planager will not overwrite that.
    fs.writeFileSync(path.join(folder, 'Energy.md'), 'edited by hand\n');
    assert.equal(listChanges(db).find((c) => c.id === older.id).undoable, false);
    assert.throws(() => undoChange(db, older.id), userError(/has changed since/));
    assert.equal(read(folder, 'Energy.md'), 'edited by hand\n');
  });

  it('brings back a deleted note and removes a created one', () => {
    createNote(db, { path: 'Keep.md', content: 'keep me', reason: 'r' });
    const del = deleteNote(db, { path: 'Keep.md', reason: 'oops' });
    undoChange(db, del.change_id);
    assert.equal(read(folder, 'Keep.md'), 'keep me\n');
    const made = createNote(db, { path: 'Guess.md', content: 'a wrong guess', reason: 'r' });
    undoChange(db, made.change_id);
    assert.equal(fs.existsSync(path.join(folder, 'Guess.md')), false);
    const undoRow = listChanges(db)[0];
    assert.equal(undoRow.action, 'undo');
    assert.throws(() => undoChange(db, undoRow.id), userError(/cannot itself be undone/));
  });

  it('tells Claude what the user undid, and hides changes from an earlier folder', () => {
    const made = createNote(db, { path: 'Guess.md', content: 'morning person', reason: 'Guessed from one week' });
    undoChange(db, made.change_id);
    assert.deepEqual(mapContext(db).undone_by_user, [{ change: 'Created Guess.md', your_reason_was: 'Guessed from one week' }]);
    assert.equal(plannerContext(db).map_of_user.set_up, true);

    const other = path.join(tmp(), 'Another map');
    updateSettings(db, { map: { folder: other } });
    assert.deepEqual(listChanges(db), []);
    assert.equal(mapContext(db).undone_by_user, undefined);
  });

  it('leaves no record behind when writing the file fails', () => {
    createNote(db, { path: 'A.md', content: 'x', reason: 'r' });
    // A.md is a file, so a note inside "A.md/" cannot be written.
    assert.throws(() => createNote(db, { path: 'A.md/B.md', content: 'x', reason: 'r' }));
    assert.equal(listChanges(db).length, 1);
  });

  it('reports a missing folder instead of failing the planner context', () => {
    createNote(db, { path: 'A.md', content: 'x', reason: 'r' });
    fs.renameSync(folder, `${folder} moved`);
    assert.match(mapContext(db).error, /is missing/);
    assert.match(plannerContext(db).map_of_user.error, /is missing/);
    assert.equal(getSettings(db).map.folder, folder);
  });
});
