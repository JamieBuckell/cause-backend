const Dynamo = require("./Dynamo");
exports.list = async (table, campaignId, hamperId) => {
  const rows = await Dynamo.query({
    ConsistentRead: true,
    KeyConditionExpression: "#pk = :pk AND begins_with(#sk, :sk)",
    ExpressionAttributeNames: { "#pk": "PK", "#sk": "SK" },
    ExpressionAttributeValues: { ":pk": campaignId, ":sk": `HAMPER_NOTE#${hamperId}#` },
  }, table);
  return rows.map(({ text, createdAt, author }) => ({ text, createdAt, author }));
};
