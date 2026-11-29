const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup, event } = require('./harness');
const campaign = { PK: 'TEST', type: 'campaign', campaignDetails: { nominationsClosed: '2999-01-01' } };
const org = { PK: 'TEST', type: 'organisation', GSI2PK: 'org' };
const actor = { PK: 'TEST', SK: 'EMAIL#actor@example.org', type: 'nominator', GSI2PK: 'nom', GSI3PK: 'org' };
const family = { PK: 'TEST', SK: 'REF#family', type: 'family', GSI2PK: 'family', GSI2SK: 'SK#MC35MW-007', GSI3PK: 'org', GSI3SK: 'nom', allocatedTo: 'donor', status: 'allocated-unconfirmed', members: [{ who: 'Adult' }] };
const body = { campaign: 'TEST', nominations: [{ familyId: 'family', members: [{ who: 'Child', age: 10 }] }] };
function fixture(endpoint, row = family, extra = {}) {
  return setup(`families/${endpoint}`, { handlers: {
    'Dynamo.scan': () => endpoint === 'delete' ? [row] : [campaign, org, actor, row],
    'Dynamo.query': () => [actor],
    ...extra,
  } });
}
const mutations = f => f.calls.filter(c => /DocumentClient\.(update|transactWrite)|Dynamo\.(write|delete|batchWrite)/.test(c.name));
for (const role of ['Nominator', 'TeamLead']) {
  for (const status of ['allocated-unconfirmed', 'allocated-confirmed', 'received', 'unallocated']) {
    for (const endpoint of ['update', 'delete']) test(`${role} cannot ${endpoint} donor-allocated hamper with status ${status}`, async () => {
      const f = fixture(endpoint, { ...family, status });
      const result = await f.invoke(event(body, { familyId: 'family' }, role));
      assert.equal(result.statusCode, 401, result.body);
      assert.match(result.body, /allocated to a donor/);
      assert.equal(mutations(f).length, 0);
    });
  }
  for (const allocatedTo of ['unallocated', '', undefined]) test(`${role} can update an unallocated hamper (${allocatedTo})`, async () => {
    const f = fixture('update', { ...family, allocatedTo, status: 'unallocated' });
    const result = await f.invoke(event(body, {}, role));
    assert.equal(result.statusCode, 200, result.body);
    assert.equal(mutations(f).length, 1);
  });
  test(`${role} mixed batch is rejected before any family changes`, async () => {
    const f = fixture('update', family, { 'Dynamo.scan': () => [campaign, org, actor, { ...family, GSI2PK: 'free', allocatedTo: 'unallocated' }, family] });
    const result = await f.invoke(event({ ...body, nominations: [{ ...body.nominations[0], familyId: 'free' }, ...body.nominations] }, {}, role));
    assert.equal(result.statusCode, 401);
    assert.equal(mutations(f).length, 0);
  });
}
test('administrator can correct member details after allocation', async () => {
  const f = fixture('update');
  assert.equal((await f.invoke(event(body))).statusCode, 200);
  const params = mutations(f)[0].args[0];
  assert.equal(params.ExpressionAttributeValues[':members'][0].who, 'Child');
  assert.ok(!params.UpdateExpression.includes('allocatedTo'));
});
test('concurrent allocation rejects stale update with a refresh message', async () => {
  const f = fixture('update', { ...family, allocatedTo: 'unallocated' }, { 'DocumentClient.update': params => {
    assert.equal(params.ExpressionAttributeNames['#f5'], 'allocatedTo');
    assert.match(params.ConditionExpression, /#f5 = :f5/);
    assert.equal(params.ExpressionAttributeValues[':f5'], 'unallocated');
    throw Object.assign(new Error('Allocated concurrently'), { code: 'ConditionalCheckFailedException' });
  } });
  const result = await f.invoke(event(body, {}, 'Nominator'));
  assert.equal(result.statusCode, 400);
  assert.match(result.body, /Refresh and try again/);
});
