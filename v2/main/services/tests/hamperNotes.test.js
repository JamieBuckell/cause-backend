const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup, event } = require('./harness');
const family = { PK: 'TEST', SK: 'REF#family', GSI2SK: 'SK#HC04HL-012', bagsReceived: 3 };
function fixture(extra = {}) {
  return setup('hampers/notes', { handlers: { 'Dynamo.query': p => p.ExpressionAttributeValues[':sk'] === 'REF#' ? [family] : [] }, ...extra });
}
test('notes requires administrator access', async () => {
  const f = fixture();
  assert.equal((await f.invoke(event({}, {}, 'Nominator'))).statusCode, 401);
  assert.equal(f.calls.length, 0);
});
test('notes persists trimmed text separately from receipt data', async () => {
  const f = fixture();
  const result = await f.invoke(event({ campaignId: 'TEST', hamperId: 'hc04hl012', note: '  Fragile\nKeep upright  ' }));
  assert.equal(result.statusCode, 200, result.body);
  const record = f.calls.find(c => c.name === 'Dynamo.write').args[0];
  assert.equal(record.PK, 'TEST');
  assert.match(record.SK, /^HAMPER_NOTE#HC04HL-012#/);
  assert.equal(record.text, 'Fragile\nKeep upright');
  assert.equal(record.author, 'actor@example.org');
  assert.equal(JSON.parse(result.body).hamper.bagsReceived, 3);
});
for (const note of ['', '   ', 3, 'a'.repeat(2001)]) {
  test(`notes rejects invalid text of type ${typeof note} and length ${String(note).length}`, async () => {
    const f = fixture();
    assert.equal((await f.invoke(event({ campaignId: 'TEST', hamperId: 'HC04HL-012', note }))).statusCode, 400);
    assert.equal(f.calls.filter(c => c.name === 'Dynamo.write').length, 0);
  });
}
test('notes reports missing hampers and write failures', async () => {
  for (const f of [fixture({ handlers: {} }), fixture({ fail: 'Dynamo.write' })]) {
    assert.equal((await f.invoke(event({ campaignId: 'TEST', hamperId: 'HC04HL-012', note: 'Note' }))).statusCode, 400);
  }
});
test('scanner returns notes alongside already received warning', async () => {
  const campaign = { PK: 'TEST', type: 'campaign', campaignDetails: { campaignStart: '2000-01-01', campaignEnd: '2100-01-01' } };
  const f = setup('hampers/check', { handlers: { 'Dynamo.query': p => p.IndexName ? [campaign] : p.ExpressionAttributeValues[':sk'] === 'REF#' ? [family] : p.ExpressionAttributeValues[':sk'].startsWith('HAMPER_NOTE#') ? [{ SK: 'HAMPER_NOTE#HC04HL-012#2026-01-01#id', text: '<b>Fragile</b>' }] : [] } });
  const data = JSON.parse((await f.invoke(event({ hamperId: 'HC04HL-012' }))).body);
  assert.equal(data.messages.error, 'This hamper has already been received!');
  assert.equal(data.notes[0].text, '<b>Fragile</b>');
});

const prefix = 'HAMPER_NOTE#HC04HL-012#';
const oldNote = { PK: 'TEST', SK: `${prefix}2026-01-01T00:00:00Z#old`, type: 'hamper-note', text: 'Old note', createdAt: '2026-01-01T00:00:00Z', author: 'original@example.org' };
const newNote = { ...oldNote, SK: `${prefix}2026-01-02T00:00:00Z#new`, text: 'Newest note', createdAt: '2026-01-02T00:00:00Z' };
function notesFixture(endpoint = 'notes', initial = [oldNote, newNote], extra = {}) {
  const records = new Map(initial.map(row => [row.SK, { ...row }]));
  const campaign = { PK: 'TEST', type: 'campaign', campaignDetails: { campaignStart: '2000-01-01', campaignEnd: '2100-01-01' } };
  const f = setup(`hampers/${endpoint}`, { handlers: {
    'Dynamo.query': p => p.IndexName ? [campaign] : p.ExpressionAttributeValues[':sk'] === 'REF#' ? [family] : p.ExpressionAttributeValues[':sk'].startsWith('HAMPER_NOTE#') ? [...records.values()] : [],
    'Dynamo.get': key => { const row = records.get(key.SK); if (!row || row.PK !== key.PK) throw Error('Not found'); return { ...row }; },
    'Dynamo.write': row => { records.set(row.SK, { ...row }); return row; },
  }, ...extra });
  return { ...f, records };
}
const body = (action, noteId = newNote.SK, note = 'Updated note') => event({ campaignId: 'TEST', hamperId: 'HC04HL-012', action, noteId, note });
test('scanner shows only the newest note while history retains both', async () => {
  const scan = notesFixture('check');
  const data = JSON.parse((await scan.invoke(event({ hamperId: 'HC04HL-012' }))).body);
  assert.equal(data.notes.length, 1);
  assert.equal(data.notes[0].text, 'Newest note');
  const history = JSON.parse((await notesFixture().invoke(body('list'))).body).hamper;
  assert.equal(history.notes.length, 2);
  assert.equal(history.currentNoteId, newNote.SK);
});
test('editing preserves original author, creation time and which note is current', async () => {
  const f = notesFixture();
  const result = await f.invoke(body('edit', oldNote.SK, '  Revised older note  '));
  assert.equal(result.statusCode, 200, result.body);
  const edited = f.records.get(oldNote.SK);
  assert.equal(edited.text, 'Revised older note');
  assert.equal(edited.author, oldNote.author);
  assert.equal(edited.createdAt, oldNote.createdAt);
  assert.equal(edited.updatedBy, 'actor@example.org');
  assert.ok(edited.updatedAt);
  assert.equal(JSON.parse(result.body).hamper.currentNoteId, newNote.SK);
});
test('removing current note clears scanner and does not revive previous note', async () => {
  const f = notesFixture();
  const result = await f.invoke(body('remove'));
  const hamper = JSON.parse(result.body).hamper;
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(hamper.notes.length, 1);
  assert.equal(hamper.currentNoteId, null);
  assert.ok(f.records.get(newNote.SK).deletedAt);
  const scanner = notesFixture('check', [...f.records.values()]);
  const data = JSON.parse((await scanner.invoke(event({ hamperId: 'HC04HL-012' }))).body);
  assert.deepEqual(data.notes, []);
});
test('removing older note leaves newest note current; a new note becomes current after removal', async () => {
  const f = notesFixture();
  assert.equal(JSON.parse((await f.invoke(body('remove', oldNote.SK))).body).hamper.currentNoteId, newNote.SK);
  await f.invoke(body('remove'));
  const result = await f.invoke(body('add', undefined, 'New current message'));
  const hamper = JSON.parse(result.body).hamper;
  assert.equal(hamper.notes.length, 1);
  assert.equal(hamper.notes[0].text, 'New current message');
  assert.equal(hamper.currentNoteId, hamper.notes[0].id);
});
for (const action of ['edit', 'remove']) {
  test(`${action} rejects another hamper, missing note, deleted note and another campaign`, async () => {
    for (const [noteId, records] of [
      ['HAMPER_NOTE#OTHER-001#id', [oldNote, newNote]],
      [`${prefix}missing`, [oldNote]],
      [newNote.SK, [{ ...newNote, deletedAt: '2026-01-03' }]],
      [newNote.SK, [{ ...newNote, PK: 'OTHER' }]],
    ]) {
      const f = notesFixture('notes', records);
      assert.equal((await f.invoke(body(action, noteId))).statusCode, 400);
      assert.equal(f.calls.filter(c => c.name === 'Dynamo.write').length, 0);
    }
  });
  test(`${action} reports persistence failure and rejects non-admin`, async () => {
    const f = notesFixture('notes', [oldNote, newNote], { fail: 'Dynamo.write' });
    assert.equal((await f.invoke(body(action))).statusCode, 400);
    const input = body(action); input.requestContext.authorizer.claims['cognito:groups'] = 'Nominator';
    const denied = notesFixture();
    assert.equal((await denied.invoke(input)).statusCode, 401);
    assert.equal(denied.calls.length, 0);
  });
}

test('notes list joins campaign hampers with notes and people in a single query', async () => {
  const currentRemoved = { ...newNote, deletedAt: '2026-01-03' };
  const rows = [
    { ...family, type: 'family', allocatedTo: 'DONOR', GSI3SK: 'NOMINATOR', status: 'allocated-confirmed' },
    { PK: 'TEST', SK: 'EMAIL#D#person', type: 'donor', GSI2PK: 'DONOR', donorDetails: { firstName: 'Donor' } },
    { PK: 'TEST', SK: 'EMAIL#person', type: 'nominator', GSI2PK: 'NOMINATOR', nominatorDetails: { firstName: 'Nominator' } },
    oldNote, currentRemoved,
    { ...family, type: 'family', SK: 'REF#no-notes', GSI2SK: 'SK#HC04HL-013' },
    { ...family, type: 'family', SK: 'REF#deleted', GSI2SK: 'SK#HC04HL-014', status: 'deleted' },
    { ...oldNote, SK: 'HAMPER_NOTE#HC04HL-014#2026-01-01#id' },
    { ...family, type: 'family', SK: 'REF#removed-notes', GSI2SK: 'SK#HC04HL-015' },
    { ...oldNote, SK: 'HAMPER_NOTE#HC04HL-015#2026-01-01#id', deletedAt: '2026-01-02' },
  ];
  const f = fixture({ handlers: { 'Dynamo.query': () => rows } });
  const result = await f.invoke(event({ campaignId: 'TEST', action: 'list-all' }));
  assert.equal(result.statusCode, 200, result.body);
  const hampers = JSON.parse(result.body).hampers;
  assert.equal(hampers.length, 1);
  assert.equal(hampers[0].hamperId, 'HC04HL-012');
  assert.equal(hampers[0].notes[0].text, 'Old note');
  assert.equal(hampers[0].currentNoteId, null);
  assert.equal(hampers[0].donor.firstName, 'Donor');
  assert.equal(hampers[0].nominator.firstName, 'Nominator');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].args[0].ExpressionAttributeValues[':pk'], 'TEST');
  assert.equal(f.calls[0].args[0].ConsistentRead, true);
});
test('notes list handles empty campaigns, missing campaign and database failure', async () => {
  const f = fixture({ handlers: {} });
  const result = await f.invoke(event({ campaignId: 'EMPTY', action: 'list-all' }));
  assert.deepEqual(JSON.parse(result.body).hampers, []);
  const missing = fixture();
  assert.equal((await missing.invoke(event({ action: 'list-all' }))).statusCode, 400);
  assert.equal(missing.calls.length, 0);
  const failing = fixture({ fail: 'Dynamo.query' });
  assert.equal((await failing.invoke(event({ campaignId: 'TEST', action: 'list-all' }))).statusCode, 400);
});
