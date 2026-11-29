const FamilyEditLock = require("../common/FamilyEditLock");
const Responses = require("../common/API_Responses");
const Dynamo = require("../common/Dynamo");
const Hashing = require("../common/Hashing");
const Functions = require("../common/Functions");
const Notifications = require("../common/Notifications");

const { nanoid } = require("nanoid");
const moment = require("moment-timezone");

const checkValidReference = async (reference, existingFamiliesData) => {
  const existingRef = existingFamiliesData.find(
    (f) => f?.GSI2SK === `SK#${reference}`
  );

  const referenceMatch = reference.match(/(.*)-/);
  if (!referenceMatch) throw new Error("Invalid hamper reference");
  const usersReference = referenceMatch[1];
  let validHamperId = reference.replace(referenceMatch[0], "");
  if (existingRef) {
    console.log(reference, "already exists!");
    let isUnique = false;

    let hamperIncrement = 0;
    while (!isUnique) {
      hamperIncrement++;
      let checkIncrement = hamperIncrement.toString().padStart(3, "0");
      const existingRefCheck = existingFamiliesData.find(
        (f) => f?.GSI2SK === `SK#${usersReference}-${checkIncrement}`
      );
      isUnique = existingRefCheck === undefined;
    }
    validHamperId = hamperIncrement.toString().padStart(3, "0");
  }
  console.log(`Rolling with: ${usersReference}-${validHamperId}`);
  return `${usersReference}-${validHamperId}`;
};

exports.handler = async (event, context, cb) => {
  try {
    if (
      !Functions.hasPermission(event, "Admin") &&
      !Functions.hasPermission(event, "TeamLead") &&
      !Functions.hasPermission(event, "Nominator")
    ) {
      return Responses._401({
        messages: {
          unauthorized: "You are not authorized to view this section",
        },
      });
    }

    console.log("We are authorised...");

    const escapeRegEx = new RegExp(/(<([^>]+)>)/gi);
    const mainTableName = process.env.MAIN_DYNAMO_TABLE;

    const parsed = event.nominators ? event : JSON.parse(event.body);
    const userEmail = event.requestContext.authorizer.claims.email;

    if (!parsed) {
      return Responses._400({
        message: "Failed to read submitted data: " + JSON.stringify(parsed),
      });
    }
    console.log("data is parsed", parsed);

    const campaignId = parsed.campaign.toString().replace(escapeRegEx, "");
    let nominatorRequest = parsed.nominator;

    const campaignParams = {
      TableName: mainTableName,
      FilterExpression: "#pk = :pk",
      ExpressionAttributeNames: {
        "#pk": "PK",
      },
      ExpressionAttributeValues: {
        ":pk": campaignId ?? "UNKNOWN",
      },
    };
    let allCampaignData = await Dynamo.scan(campaignParams).catch((err) => {
      console.log("error in dynamo query", err);
      throw err;
    });
    console.log("campaign data recieved...", allCampaignData.length);

    let nominatorData;
    if (
      !nominatorRequest ||
      (!Functions.hasPermission(event, "Admin") &&
        !Functions.hasPermission(event, "TeamLead"))
    ) {
      nominatorData = allCampaignData.find(
        (o) =>
          (o?.type === "nominator" || o?.type === "team-lead") &&
          o.SK === `EMAIL#${userEmail}`
      );
    } else {
      nominatorData = allCampaignData.find(
        (o) =>
          (o?.type === "nominator" || o?.type === "team-lead") &&
          o.GSI2PK === nominatorRequest
      );
    }

    if (!nominatorData?.PK) {
      console.log("Unauthorised nomination", campaignId, nominatorData);
      return Responses._400({ message: "Unauthorised nomination" });
    }
    console.log("Nominator found", nominatorData);

    const nominatorId = nominatorData.GSI2PK;
    const organisationId = nominatorData.GSI3PK;
    if (!Functions.hasPermission(event, "Admin")) {
      const actor = allCampaignData.find(row => row.SK === `EMAIL#${userEmail}` &&
        ["nominator", "team-lead"].includes(row.type) && row.status !== "deleted");
      if (!actor?.GSI3PK || actor.GSI3PK !== organisationId ||
          (!Functions.hasPermission(event, "TeamLead") && actor.GSI2PK !== nominatorId)) {
        return Responses._401({ messages: { unauthorized: "You cannot manage these nominations" } });
      }
    }


    const organisationData = allCampaignData.find(
      (o) => o?.type === "organisation" && o.GSI2PK === organisationId
    );

    if (!organisationData?.PK) {
      console.log("Organisation not found", campaignId, nominatorData);
      return Responses._400({ message: "Unauthorised nomination" });
    }
    console.log("Organisation found", organisationData);

    const campaignData = allCampaignData.find((o) => o?.type === "campaign");

    if (!campaignData?.PK) {
      console.log("Unauthorised nomination", campaignId, nominatorData);
      return Responses._400({ message: "Unauthorised nomination" });
    }
    console.log("Campaign found", campaignData);

    let existingFamiliesData = allCampaignData.filter(
      (o) => o?.type === "family" && o.GSI3PK === organisationId
    );
    console.log(existingFamiliesData.length, "Existing families");

    if (
      !Functions.hasPermission(event, "Admin") &&
      !organisationData?.organisation?.ignoreClose
    ) {
      console.log("Don't ignore the close");
      let closingDate =
        campaignData?.campaignDetails?.nominationsClosed ??
        campaignData?.campaignDetails?.campaignEnd;

      if (moment().isAfter(moment(closingDate))) {
        console.log("Nominations are closed", organisationId);
        return Responses._400({
          messages: { error: "The nominations process is now closed." },
        });
      }
      console.log("we're good, don't panic");
    }

    // Validate the entire request before making any writes.
    if (!Functions.hasPermission(event, "Admin") && parsed.nominations.some(n =>
      FamilyEditLock.isAllocated(existingFamiliesData.find(f => f.GSI2PK === n.familyId)))) {
      return Responses._401({ messages: { unauthorized: FamilyEditLock.message } });
    }

    if (parsed.nominations.length) {
      console.log("Loop the nomindations", parsed.nominations.length);
      for (const [i, n] of parsed.nominations.entries()) {
        console.log("i, n", i, n);
        const familyId = n?.familyId ?? nanoid(12);
        const familyIndex = existingFamiliesData.findIndex(
          (f) => f.GSI2PK === familyId
        );
        const familyData = existingFamiliesData[familyIndex];

        if (!familyData || familyData.status === "deleted") {
          return Responses._400({ messages: { error: "Family not found" } });
        }
        if (!Functions.hasPermission(event, "Admin") && !Functions.hasPermission(event, "TeamLead") && familyData.GSI3SK !== nominatorId) {
          return Responses._401({ messages: { unauthorized: "You cannot update this family" } });
        }
        const before = { ...familyData };
        var totalUnit = 0;

        const familyMembersData = [];

        // Add the members...
        if (n.members.length) {
          console.log("Add the memebrs...");
          const familyMembers = n.members.filter((m) => m.who);

          for (const [j, m] of familyMembers.entries()) {
            console.log("j, m", j, m);
            const memberData = {
              age: m.age ?? "",
              ageType: m.ageType ?? "",
              who: m.who ?? "",
              whoOther: m.whoOther ?? "",
              additionalInfo: m.additionalInfo ?? "",
            };
            console.log("memberData", memberData);
            familyMembersData.push(memberData);
            totalUnit++;
          }
        }
        familyData.members = familyMembersData;
        familyData.familyDetail = Functions.createDetailPreview(
          "familyDetail",
          {
            members: familyMembersData,
          }
        );
        familyData.totalUnit = totalUnit;

        console.log("Update the family!");
        const newRequest = await FamilyEditLock.updateMembers(before, familyData, mainTableName).catch(
          (err) => {
            console.log("error in dynamo write", err);
            throw err;
          }
        );

        if (!newRequest) {
          return Responses._400({ message: "Failed to write db by ID" });
        }

        existingFamiliesData[familyIndex] = familyData;
      }

      if (
        !Functions.hasPermission(event, "Admin") &&
        !Functions.hasPermission(event, "TeamLead")
      ) {
        existingFamiliesData = existingFamiliesData.filter(
          (f) => f?.GSI3SK === nominatorId
        );
      }

      return Responses._200({
        messages: {
          success: `Famil${
            parsed.nominations.length > 1 ? "ies" : "y"
          } updated successful`,
        },
        families: existingFamiliesData,
      });
    }

    return Responses._400({
      messages: { notfound: "Invalid Family" },
    });
  } catch (e) {
    console.log(`An unexpected error occurred ${e}`);
    return Responses._400({
      messages: { unexpected: e.code === "ConditionalCheckFailedException"
        ? "This hamper changed while saving or has been allocated to a donor. Refresh and try again."
        : "An unexpected error occurred" },
    });
  }
};
