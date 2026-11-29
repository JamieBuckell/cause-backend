const Dynamo = require("./Dynamo");
exports.load = async (table, campaignId, hamperId) => {
  const rows = await Dynamo.query({
    ConsistentRead: true,
    KeyConditionExpression: "#pk = :pk AND begins_with(#sk, :sk)",
    ExpressionAttributeNames: { "#pk": "PK", "#sk": "SK" },
    ExpressionAttributeValues: { ":pk": campaignId, ":sk": `HAMPER_NOTE#${hamperId}#` },
  }, table);
  return exports.fromRows(rows);
};
exports.fromRows = rows => {
  rows = [...rows].sort((a, b) => (b.SK || "").localeCompare(a.SK || ""));
  // Keep removed records as tombstones so an older note never becomes current.
  const latest = rows[0];
  return {
    currentNoteId: latest && !latest.deletedAt ? latest.SK : null,
    notes: rows.filter(row => !row.deletedAt).map(({ SK, text, createdAt, author, updatedAt, updatedBy }) =>
      ({ id: SK, text, createdAt, author, updatedAt, updatedBy })),
  };
};
exports.current = async (...args) => {
  const state = await exports.load(...args);
  return state.currentNoteId ? state.notes.filter(note => note.id === state.currentNoteId) : [];
};
