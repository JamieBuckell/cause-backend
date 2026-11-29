const Responses = require("../common/API_Responses");
const Dynamo = require("../common/Dynamo");
const Functions = require("../common/Functions");
const Scanner = require("../common/HamperScanner");
const Notes = require("../common/HamperNotes");
const { randomUUID } = require("crypto");

exports.handler = async event => {
  if (!Functions.hasPermission(event, "Admin")) {
    return Responses._401({ success: false, messages: { unauthorized: "Administrator access is required" } });
  }
  try {
    const parsed = JSON.parse(event.body || "{}");
    const campaignId = Functions.requireCampaign(parsed.campaignId);
    if (parsed.action === "list-all") {
      const rows = await Dynamo.query({
        ConsistentRead: true,
        KeyConditionExpression: "#pk = :pk",
        ExpressionAttributeNames: { "#pk": "PK" },
        ExpressionAttributeValues: { ":pk": campaignId },
      }, process.env.MAIN_DYNAMO_TABLE);
      const grouped = new Map();
      const people = new Map(rows.filter(row => ["donor", "nominator", "team-lead"].includes(row.type) && row.status !== "deleted").map(row => [row.GSI2PK, row]));
      for (const row of rows) {
        if (row.type !== "hamper-note" || !row.SK.startsWith("HAMPER_NOTE#")) continue;
        const id = row.SK.split("#")[1];
        if (!grouped.has(id)) grouped.set(id, []);
        grouped.get(id).push(row);
      }
      const hampers = rows.filter(row => row.type === "family" && row.status !== "deleted").flatMap(family => {
        const hamperId = family.GSI2SK?.replace(/^SK#/, "");
        if (!grouped.has(hamperId)) return [];
        const state = Notes.fromRows(grouped.get(hamperId));
        if (!state.notes.length) return [];
        return [{ hamperId, status: family.status, receiveStatus: family.receiveStatus,
          bagsReceived: family.bagsReceived ?? 0, totalUnit: family.totalUnit ?? 0,
          nominator: people.get(family.GSI3SK)?.nominatorDetails ?? null,
          donor: people.get(family.allocatedTo)?.donorDetails ?? null,
          ...state }];
      }).sort((a, b) => a.hamperId.localeCompare(b.hamperId));
      return Responses._200({ success: true, hampers });
    }
    const hamperId = Scanner.normalizeHamperId(parsed.hamperId);
    const table = process.env.MAIN_DYNAMO_TABLE;
    const action = parsed.action || (parsed.note !== undefined ? "add" : "list");
    if (!["list", "add", "edit", "remove"].includes(action)) {
      return Responses._400({ success: false, messages: { action: "Invalid note action" } });
    }
    if (["edit", "remove"].includes(action) && (typeof parsed.noteId !== "string" || !parsed.noteId.startsWith(`HAMPER_NOTE#${hamperId}#`))) {
      return Responses._400({ success: false, messages: { note: "Select a note belonging to this hamper" } });
    }
    if (["add", "edit"].includes(action) && (typeof parsed.note !== "string" || !parsed.note.trim() || parsed.note.trim().length > 2000)) {
      return Responses._400({ success: false, messages: { note: "Enter a note of between 1 and 2000 characters" } });
    }
    const hamper = await Scanner.findHamper(table, campaignId, hamperId);
    if (!hamper) return Responses._400({ success: false, messages: { hamperId: "Hamper ID not found in the selected campaign" } });
    const people = await Dynamo.query({
      KeyConditionExpression: "#pk = :pk AND begins_with(#sk, :sk)",
      ExpressionAttributeNames: { "#pk": "PK", "#sk": "SK" },
      ExpressionAttributeValues: { ":pk": campaignId, ":sk": "EMAIL#" },
    }, table);
    const donor = people.find(p => p.type === "donor" && p.GSI2PK === hamper.allocatedTo && p.status !== "deleted");
    const nominator = people.find(p => ["nominator", "team-lead"].includes(p.type) && p.GSI2PK === hamper.GSI3SK && p.status !== "deleted");
    const author = event.requestContext.authorizer.claims.email || "Administrator";
    if (["edit", "remove"].includes(action)) {
      let existing;
      try { existing = await Dynamo.get({ PK: campaignId, SK: parsed.noteId }, table); }
      catch (_) { return Responses._400({ success: false, messages: { note: "Note not found. Please search for the hamper again." } }); }
      if (existing.type !== "hamper-note" || existing.deletedAt) {
        return Responses._400({ success: false, messages: { note: "Note not found. Please search for the hamper again." } });
      }
      const timestamp = new Date().toISOString();
      await Dynamo.write(action === "remove"
        ? { ...existing, deletedAt: timestamp, deletedBy: author }
        : { ...existing, text: parsed.note.trim(), updatedAt: timestamp, updatedBy: author }, table);
    }
    if (action === "add") {
      const createdAt = new Date().toISOString();
      await Dynamo.write({ PK: campaignId, SK: `HAMPER_NOTE#${hamperId}#${createdAt}#${randomUUID()}`,
        type: "hamper-note", text: parsed.note.trim(), createdAt,
        author }, table);
    }
    const noteState = await Notes.load(table, campaignId, hamperId);
    return Responses._200({ success: true, hamper: {
      hamperId, campaignId, status: hamper.status, receiveStatus: hamper.receiveStatus,
      bagsReceived: hamper.bagsReceived ?? 0, receivedDate: hamper.receivedDate,
      totalUnit: hamper.totalUnit ?? 0, members: hamper.members ?? [],
      donor: donor ? { ...donor.donorDetails, email: donor.GSI3PK } : null,
      nominator: nominator?.nominatorDetails ?? null,
      ...noteState,
    } });
  } catch (error) {
    console.log("Hamper notes failed", error);
    return Responses._400({ success: false, messages: { error: error.scannerMessage || "Unable to load or save hamper notes. Please try again." } });
  }
};
