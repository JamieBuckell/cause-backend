const AWS = require("aws-sdk");
const db = new AWS.DynamoDB.DocumentClient();
const message = "This hamper has been allocated to a donor and cannot be changed. Please contact an administrator.";
const isAllocated = family => Boolean(family?.allocatedTo && family.allocatedTo !== "unallocated");

// Update only member details, and reject stale edits if allocation, ownership,
// reference or deletion changed after the family was read.
async function updateMembers(before, next, table) {
  const names = {}, values = {}, conditions = [];
  for (const [i, field] of ["type", "GSI2PK", "GSI2SK", "GSI3PK", "GSI3SK", "allocatedTo", "status", "members"].entries()) {
    names[`#f${i}`] = field;
    if (before[field] === undefined) conditions.push(`attribute_not_exists(#f${i})`);
    else {
      conditions.push(`#f${i} = :f${i}`);
      values[`:f${i}`] = before[field];
    }
  }
  await db.update({
    TableName: table, Key: { PK: before.PK, SK: before.SK },
    UpdateExpression: "SET members = :members, familyDetail = :detail, totalUnit = :units",
    ConditionExpression: conditions.join(" AND "),
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: { ...values, ":members": next.members, ":detail": next.familyDetail, ":units": next.totalUnit },
  }).promise();
  return next;
}
module.exports = { isAllocated, message, updateMembers };
