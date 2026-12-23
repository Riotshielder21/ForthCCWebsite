"""Reads FCC's members from the JustGo API into Firestore (Cloud Run job fcc-justgo-sync, run daily by Cloud Scheduler).

JustGo is the source of truth for Paddle Scotland numbers, FCC membership status (including people who join FCC directly
on JustGo), suspensions and PVG/safeguarding credentials. Website-only data (subscriptions, key access, club years,
safety details) is never overwritten. Nothing is written to JustGo.
"""
import asyncio
import argparse
import datetime as dt
import json
import os
from urllib.parse import urlsplit

from firebase_admin import firestore
from justgo_api import JustGoClient, JustGoError, club_snapshot, firestore_database, integration_config

db = None


def require_sandbox_emulator():
    emulator = urlsplit("http://" + os.environ.get("FIRESTORE_EMULATOR_HOST", ""))
    if emulator.hostname not in ("localhost", "127.0.0.1", "::1") or not str(db.project).startswith("demo-"):
        raise JustGoError("Sandbox contacts may only be imported to a local Firestore emulator and a demo project.")


async def run_sync(*, sandbox_contacts=False, committee_map=None, history_reviewed=False):
    global db
    if committee_map is not None and (not sandbox_contacts or not history_reviewed):
        raise JustGoError("Committee ID mapping requires sandbox contacts and a completed historical-reference review.")
    if sandbox_contacts:
        if os.environ.get("JUSTGO_SANDBOX_CONFIRMED") != "true" or os.environ.get("JUSTGO_LIVE_CONFIRMED") == "true":
            raise JustGoError("Confirm that the JustGo API credentials are for the sandbox before importing.")
        db = firestore_database()
        require_sandbox_emulator()
    elif os.environ.get("JUSTGO_LIVE_CONFIRMED") != "true" or os.environ.get("JUSTGO_SANDBOX_CONFIRMED") == "true":
        raise JustGoError("Confirm that the JustGo API credentials are for the live tenant before syncing membership.")
    client = JustGoClient.from_env()
    client.require_enabled()
    snapshot = club_snapshot(client, integration_config())
    if not snapshot["listedIds"]:
        raise JustGoError("JustGo returned an empty club; review the scope before confirming a sync.")
    if not sandbox_contacts:
        db = firestore_database()
    await sync_snapshot_to_firestore(snapshot, sandbox_contacts=sandbox_contacts, committee_map=committee_map,
                                     history_reviewed=history_reviewed, live_confirmed=not sandbox_contacts)


def match_key(email, dob, first, last):
    return f"{email.lower()}|{dob}|{first.lower()} {last.lower()}".strip()


def membership_number_for(number):
    """The Paddle Scotland number staff see, kept separate from the permanent record ID so it can change."""
    number = str(number or "").strip()
    return f"FCC-{number}" if number.isdigit() and 4 <= len(number) <= 8 else ""


def allocate_record_id(collection, prefix, digits, minimum=1):
    """Reserve a permanent short ID using the same counter as website checkout."""
    counter = db.collection("counters").document(collection)
    records = db.collection(collection)

    @firestore.transactional
    def take(transaction):
        snapshot = counter.get(transaction=transaction)
        number = (snapshot.to_dict() or {}).get("next", 1) if snapshot.exists else 1
        if type(number) is not int or number < 1:
            raise ValueError(f"Invalid {collection} ID counter.")
        number = max(number, minimum, 9 if collection == "memberships" else 1)
        while records.document(f"{prefix}{number:0{digits}d}").get(transaction=transaction).exists:
            number += 1
        transaction.set(counter, {"next": number + 1}, merge=True)
        return f"{prefix}{number:0{digits}d}"

    return take(db.transaction())


def check_label(check):
    label = check["status"]
    if check.get("expiresOn"):
        label += f", expires {dt.date.fromisoformat(check['expiresOn']).strftime('%d/%m/%Y')}"
    return label[:120]


def as_utc(value):
    if value is None:
        return None
    if isinstance(value, dt.datetime):
        return value if value.tzinfo else value.replace(tzinfo=dt.timezone.utc)
    return dt.datetime.combine(value, dt.time(), dt.timezone.utc)


def contact_email(person):
    return person["guardian"]["email"] or person["email"]


def household_contact_key(name, email):
    return " ".join(str(name or "").casefold().split()), str(email or "").strip().casefold()


def person_is_junior(person, today):
    dob = dt.date.fromisoformat(person["dob"])
    return today.year - dob.year - ((today.month, today.day) < (dob.month, dob.day)) < 18


def committee_assignments(people, mapping, today):
    expected = {f"M{number:04d}" for number in range(1, 9)}
    if not isinstance(mapping, dict) or set(mapping) != expected:
        raise JustGoError("The committee mapping must contain exactly M0001 through M0008.")
    assignments = {}
    for member_id, identity in mapping.items():
        if not isinstance(identity, dict) or set(identity) - {"firstName", "lastName", "number"}:
            raise JustGoError(f"Invalid committee identity for {member_id}.")
        first = household_contact_key(identity.get("firstName"), "")[0]
        last = household_contact_key(identity.get("lastName"), "")[0]
        number = str(identity.get("number") or "").strip()
        if not first or not last or (number and not number.isdigit()):
            raise JustGoError(f"Committee identity for {member_id} needs a name and optional numeric JustGo number.")
        matches = [person for person in people if household_contact_key(person["firstName"], "")[0] == first
                   and household_contact_key(person["lastName"], "")[0] == last and (not number or person["number"] == number)]
        if len(matches) != 1:
            raise JustGoError(f"Committee identity for {member_id} is missing or ambiguous; verify the JustGo number.")
        person = matches[0]
        guardian = person["guardian"]
        if person["memberId"] in assignments or person["suspended"] or (person_is_junior(person, today)
                and not (guardian["firstName"] and guardian["lastName"] and guardian["email"])) or (not person_is_junior(person, today) and not person["email"]):
            raise JustGoError(f"Committee identity for {member_id} needs staff review before import.")
        assignments[person["memberId"]] = member_id
    return assignments


async def sync_snapshot_to_firestore(snapshot, now=None, *, sandbox_contacts=False, committee_map=None, history_reviewed=False, live_confirmed=False):
    if sandbox_contacts and live_confirmed:
        raise JustGoError("A sandbox import cannot be treated as a live JustGo sync.")
    if sandbox_contacts:
        require_sandbox_emulator()
    if committee_map is not None and (not sandbox_contacts or not history_reviewed):
        raise JustGoError("Committee ID mapping requires sandbox contacts and a completed historical-reference review.")
    if not sandbox_contacts and not live_confirmed:
        raise JustGoError("Only a confirmed live JustGo sync may update membership status.")
    print("Starting Firestore sync...")
    now = as_utc(now) or dt.datetime.now(dt.timezone.utc)
    memberships = db.collection("memberships")
    households = db.collection("households")
    household_by_id = {document.id: document.to_dict() for document in households.stream()}
    households_by_contact = {}
    for household_id, data in household_by_id.items():
        key = household_contact_key(data.get("contactName"), data.get("email"))
        if all(key):
            households_by_contact.setdefault(key, set()).add(household_id)
    # The first sync imports everyone already in JustGo; only joins and renewals after that get a welcome email.
    welcome_new_terms = bool((db.collection("settings").document("justgoSync").get().to_dict() or {}).get("lastSuccessAt"))

    # Match each person to an existing record (a member who joined on the website, or an earlier sync)
    # so one person never has two records.
    by_id, by_number, by_person, documents = {}, {}, {}, []
    for doc in memberships.stream():
        data = doc.to_dict()
        documents.append(doc)
        if data.get("justgoMemberId"):
            by_id[str(data["justgoMemberId"]).lower()] = doc
        if data.get("affiliationNumber"):
            number = str(data["affiliationNumber"])
            if number in by_number:
                raise JustGoError("Duplicate local affiliation numbers require staff reconciliation.")
            by_number[number] = doc
        household = household_by_id.get(data.get("householdId"), {})
        key = match_key(data.get("email") or household.get("email", ""), data.get("dob", ""), data.get("firstName", ""), data.get("lastName", ""))
        by_person.setdefault(key, []).append(doc)

    people = sorted(snapshot["people"], key=lambda person: person_is_junior(person, now.date()))
    keys = [match_key(contact_email(person), person["dob"], person["firstName"], person["lastName"]) for person in people]
    if len(set(keys)) != len(keys):
        raise JustGoError("Duplicate people in JustGo require staff reconciliation.")
    assignments = committee_assignments(people, committee_map, now.date()) if committee_map is not None else {}
    for person, key in zip(people, keys):
        target = assignments.get(person["memberId"])
        if not target:
            continue
        matches = [document for document in (by_id.get(person["memberId"]), by_number.get(person["number"]), *by_person.get(key, [])) if document]
        if any(document.id != target for document in matches):
            raise JustGoError(f"Committee identity for {target} already matches a different local record; reconcile before import.")
        occupied = memberships.document(target).get()
        if occupied.exists and (not matches or occupied.to_dict().get("source") != "justgo-sandbox"
                                or occupied.to_dict().get("affiliationNumber") != person["number"]
                                or occupied.to_dict().get("dob") != person["dob"]
                                or household_contact_key(occupied.to_dict().get("firstName"), "")[0] != household_contact_key(person["firstName"], "")[0]
                                or household_contact_key(occupied.to_dict().get("lastName"), "")[0] != household_contact_key(person["lastName"], "")[0]):
            raise JustGoError(f"Committee ID {target} is already occupied; reconcile before import.")

    writes = created = linked = skipped = 0
    touched = set()
    for person, key in zip(people, keys):
        number = person["number"]
        if sandbox_contacts and person["suspended"]:
            print("Skipping a record: sandbox suspension requires staff review.")
            skipped += 1
            continue
        candidates = by_person.get(key, [])
        if len(candidates) > 1:
            raise JustGoError("A JustGo member matches multiple local people; staff reconciliation is required.")
        existing = by_id.get(person["memberId"]) or by_number.get(number) or (candidates[0] if candidates else None)
        if sandbox_contacts and existing:
            skipped += 1
            continue
        current = existing.to_dict() if existing else {}
        if current.get("justgoMemberId") and str(current["justgoMemberId"]).lower() != person["memberId"]:
            raise JustGoError("A local record is linked to a different JustGo member; staff reconciliation is required.")
        valid_until = as_utc(person["validUntil"])
        held_until = as_utc(current.get("validUntil"))
        website_ahead = (current.get("justgoSyncStatus") == "pending" or current.get("renewalMethod") == "website") and held_until and (not valid_until or held_until > valid_until)
        staff_review = (current.get("justgoUpload") or {}).get("status") in ("revoked", "review", "processing")
        activate_contact = not sandbox_contacts and current.get("contactOnly") is True and person["status"] == "active" and not person["suspended"]
        if activate_contact:
            matched_ids = {document.id for document in (by_id.get(person["memberId"]), by_number.get(number), *candidates) if document}
            if len(matched_ids) != 1:
                raise JustGoError("A contact matches multiple local records; staff reconciliation is required.")
            same_name = all(household_contact_key(current.get(field), "")[0] == household_contact_key(person[field], "")[0]
                            for field in ("firstName", "lastName"))
            if not same_name or not current.get("dob") or current["dob"] != person["dob"]:
                raise JustGoError("A contact's JustGo identity does not match their name and date of birth; staff reconciliation is required.")
            if not valid_until or valid_until <= now or current.get("membershipAccessEndsAt") is not None or current.get("lifetimeMembership") or staff_review:
                raise JustGoError("A contact's JustGo membership needs staff reconciliation before activation.")
        # A lifetime membership granted by staff has no expiry for JustGo to replace.
        lifetime = bool(current.get("lifetimeMembership"))
        fields = {
            "affiliationNumber": number, "membershipNumber": membership_number_for(number), "justgoMemberId": person["memberId"],
            "lastJustgoSync": firestore.SERVER_TIMESTAMP, "updatedAt": firestore.SERVER_TIMESTAMP,
            "justgoProfile": {
                "clubLinked": True, "clubRoles": person["clubRoles"], "accountStatus": person["accountStatus"],
                "emailVerified": person["emailVerified"], "suspended": person["suspended"], "suspension": person["suspension"],
                "membershipStatus": person["membershipStatus"], "membershipName": person["membershipName"], "tier": person["tier"],
                "syncedAt": firestore.SERVER_TIMESTAMP,
            },
        }
        if sandbox_contacts:
            fields = {"affiliationNumber": number, "membershipNumber": membership_number_for(number),
                      "contactOnly": True, "updatedAt": firestore.SERVER_TIMESTAMP,
                      **({"sandboxLastMembershipEnd": as_utc(person["validUntil"])} if person["validUntil"] else {})}
        checks = dict(current.get("checks") or {})
        for name, check in ({} if sandbox_contacts else person["checks"]).items():
            checks[name] = {"source": "justgo", **check, "label": check_label(check), "updatedAt": firestore.SERVER_TIMESTAMP}
        if checks:
            fields["checks"] = checks
        if not sandbox_contacts and not website_ahead and not staff_review and not lifetime:
            fields.update({
                "validUntil": valid_until, "status": person["status"], "justgoSyncStatus": "synced",
                "justgoUpload": {**(current.get("justgoUpload") or {}), "status": "done", "needsStaff": False, "nextAttemptAt": None},
            })
            if activate_contact:
                fields["contactOnly"] = firestore.DELETE_FIELD
                if not current.get("membershipTier") and person["tier"] in ("adult", "junior", "family"):
                    fields["membershipTier"] = person["tier"]
            # The website sends it (POST /api/jobs/welcome-emails) and records the term, so a repeat sync never resends.
            if welcome_new_terms and person["status"] == "active" and valid_until and (not held_until or valid_until > held_until):
                fields["welcomeEmailDue"] = True
        if person["suspended"] and not sandbox_contacts:
            # A Paddle Scotland suspension always blocks club activity, even while a website renewal waits for upload.
            fields["status"] = "Suspended"
        for field in ("firstName", "lastName", "dob"):
            if not current.get(field):
                fields[field] = person[field]
        if not existing:
            is_junior = person_is_junior(person, now.date())
            guardian = person["guardian"]
            if is_junior:
                if not (guardian["firstName"] and guardian["lastName"] and guardian["email"]):
                    print("Skipping a record: JustGo has no parent/guardian name and email. Staff follow-up required." if sandbox_contacts
                          else f"Skipping {number}: JustGo has no parent/guardian name and email. Staff follow-up required.")
                    skipped += 1
                    continue
                # JustGo's member record has no guardian phone or address; staff complete them on the website.
                contact = {"contactName": f"{guardian['firstName']} {guardian['lastName']}", "contactRelationship": "Parent/guardian",
                           "email": guardian["email"], "phone": "", "address": "", "postcode": ""}
            else:
                if not person["email"]:
                    print("Skipping a record: JustGo has no email for this adult. Staff follow-up required." if sandbox_contacts
                          else f"Skipping {number}: JustGo has no email for this adult. Staff follow-up required.")
                    skipped += 1
                    continue
                contact = {"contactName": f"{person['firstName']} {person['lastName']}", "contactRelationship": "Member",
                           "email": person["email"], "phone": person["phone"], "address": person["address"], "postcode": person["postcode"]}
            contact_key = household_contact_key(contact["contactName"], contact["email"])
            matches = households_by_contact.get(contact_key, set()) if is_junior else set()
            if len(matches) > 1:
                print("Skipping a record: more than one household matches the guardian. Staff follow-up required." if sandbox_contacts
                      else f"Skipping {number}: more than one household matches the guardian. Staff follow-up required.")
                skipped += 1
                continue
            household_id = next(iter(matches), None)
            if sandbox_contacts and household_id and household_by_id[household_id].get("source") != "justgo-sandbox":
                print("Skipping a record: the guardian matches an existing household. Staff follow-up required.")
                skipped += 1
                continue
            household_id = household_id or allocate_record_id("households", "H", 5)
            fields["householdId"] = household_id
            batch = db.batch()
            if household_id not in household_by_id:
                household = {**contact, **({"source": "justgo-sandbox"} if sandbox_contacts else {}),
                             "updatedAt": firestore.SERVER_TIMESTAMP, "createdAt": firestore.SERVER_TIMESTAMP}
                batch.create(households.document(household_id), household)
                household_by_id[household_id] = household
                households_by_contact.setdefault(contact_key, set()).add(household_id)
            fields.update({"source": "justgo-sandbox" if sandbox_contacts else "justgo", "schemaVersion": 3, "createdAt": firestore.SERVER_TIMESTAMP})
        else:
            batch = db.batch()
        fields["searchName"] = " ".join(f"{fields.get('firstName') or current.get('firstName', '')} {fields.get('lastName') or current.get('lastName', '')}".lower().split())
        if existing:
            # A checkout/refund racing the sync must fail the run, not lose its coverage or staff-review state.
            batch.update(existing.reference, fields, option=db.write_option(last_update_time=existing.update_time))
            touched.add(existing.id)
        else:
            member_id = assignments.get(person["memberId"]) or allocate_record_id("memberships", "M", 4, minimum=9 if sandbox_contacts else 1)
            batch.create(memberships.document(member_id), fields)
        batch.commit()
        writes += 1
        created += 0 if existing else 1
        linked += 1 if existing else 0

    if sandbox_contacts:
        print(f"Sandbox contact import complete. {created} created; {skipped + len(snapshot['problems'])} skipped or need staff review.")
        return {"created": created, "skipped": skipped, "problems": len(snapshot["problems"])}

    # People JustGo no longer lists at FCC have been unlinked (by staff, or by leaving in JustGo). Their status is
    # left alone; staff decide whether coverage or refunds need attention. Records with unusable JustGo data are
    # still listed, so they are not mistaken for unlinks.
    listed = {str(member_id).lower() for member_id in snapshot["listedIds"]}
    unlinked = 0
    for doc in documents:
        data = doc.to_dict()
        member_id = str(data.get("justgoMemberId") or "").lower()
        if doc.id in touched or not member_id or member_id in listed or (data.get("justgoProfile") or {}).get("clubLinked") is False:
            continue
        doc.reference.update({
            "justgoProfile.clubLinked": False, "justgoProfile.unlinkedDetectedAt": firestore.SERVER_TIMESTAMP,
            "justgoProfile.reviewReason": "No longer linked to FCC in JustGo; check whether this was intended.",
            "updatedAt": firestore.SERVER_TIMESTAMP,
        }, option=db.write_option(last_update_time=doc.update_time))
        unlinked += 1

    problems = [{"justgoMemberId": problem["justgoMemberId"], "problem": problem["problem"][:200]} for problem in snapshot["problems"][:50]]
    db.collection("settings").document("justgoSync").set({
        "lastSuccessAt": firestore.SERVER_TIMESTAMP, "membersUpdated": writes, "membersSkipped": skipped + len(snapshot["problems"]),
        "membersUnlinked": unlinked, "problems": problems, "problemCount": len(snapshot["problems"]),
    }, merge=True)
    print(f"Sync complete. {writes} members updated ({created} new, {linked} matched); {skipped} need staff follow-up; "
          f"{len(snapshot['problems'])} JustGo records unusable; {unlinked} newly unlinked from FCC.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--sandbox-contacts", action="store_true", help="Import sandbox contacts only into a local demo Firestore emulator.")
    parser.add_argument("--committee-map", help="Private JSON mapping for M0001 through M0008; sandbox contacts only.")
    parser.add_argument("--confirm-id-history-reviewed", action="store_true", help="Confirm the reserved IDs' historical references have been reviewed.")
    args = parser.parse_args()
    if not JustGoClient.from_env().enabled:
        print("JustGo API is disabled (JUSTGO_API_ENABLED is not true); sync skipped, no request was sent.")
    else:
        mapping = None
        if args.committee_map:
            with open(args.committee_map, encoding="utf-8") as mapping_file:
                mapping = json.load(mapping_file)
        asyncio.run(run_sync(sandbox_contacts=args.sandbox_contacts, committee_map=mapping, history_reviewed=args.confirm_id_history_reviewed))
