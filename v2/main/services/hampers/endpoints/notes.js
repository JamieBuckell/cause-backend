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
    const hamperId = Scanner.normalizeHamperId(parsed.hamperId);
    const table = process.env.MAIN_DYNAMO_TABLE;
    if (parsed.note !== undefined && (typeof parsed.note !== "string" || !parsed.note.trim() || parsed.note.trim().length > 2000)) {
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
    if (parsed.note !== undefined) {
      const createdAt = new Date().toISOString();
      await Dynamo.write({ PK: campaignId, SK: `HAMPER_NOTE#${hamperId}#${createdAt}#${randomUUID()}`,
        type: "hamper-note", text: parsed.note.trim(), createdAt,
        author: event.requestContext.authorizer.claims.email || "Administrator" }, table);
    }
    return Responses._200({ success: true, hamper: {
      hamperId, campaignId, status: hamper.status, receiveStatus: hamper.receiveStatus,
      bagsReceived: hamper.bagsReceived ?? 0, receivedDate: hamper.receivedDate,
      totalUnit: hamper.totalUnit ?? 0, members: hamper.members ?? [],
      donor: donor ? { ...donor.donorDetails, email: donor.GSI3PK } : null,
      nominator: nominator?.nominatorDetails ?? null,
      notes: await Notes.list(table, campaignId, hamperId),
    } });
  } catch (error) {
    console.log("Hamper notes failed", error);
    return Responses._400({ success: false, messages: { error: error.scannerMessage || "Unable to load or save hamper notes. Please try again." } });
  }
};
