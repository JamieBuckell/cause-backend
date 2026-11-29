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
  const f = setup('hampers/check', { handlers: { 'Dynamo.query': p => p.IndexName ? [campaign] : p.ExpressionAttributeValues[':sk'] === 'REF#' ? [family] : p.ExpressionAttributeValues[':sk'].startsWith('HAMPER_NOTE#') ? [{ text: '<b>Fragile</b>' }] : [] } });
  const data = JSON.parse((await f.invoke(event({ hamperId: 'HC04HL-012' }))).body);
  assert.equal(data.messages.error, 'This hamper has already been received!');
  assert.equal(data.notes[0].text, '<b>Fragile</b>');
});
