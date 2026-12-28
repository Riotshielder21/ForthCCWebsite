"""Reads FCC's members from the JustGo API into Firestore (Cloud Run job fcc-justgo-sync, run daily by Cloud Scheduler).

JustGo is the source of truth for Paddle Scotland numbers, FCC membership status (including people who join FCC directly
on JustGo), suspensions and PVG/safeguarding credentials. Website-only data (subscriptions, key access, club years,
safety details) is never overwritten. Nothing is written to JustGo.
"""
import asyncio
import argparse
import datetime as dt
import hashlib
import json
import os
import re
import uuid
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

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


def identity_evidence(person, member, household, today):
    is_junior = person_is_junior(person, today)
    remote_name = identity_name(person)
    local_name = identity_name(member)
    local_email = member.get("email") or household.get("email", "")
    remote_email = contact_email(person)
    fields = {
        "name": (local_name, remote_name),
        "date of birth": (member.get("dob", ""), person["dob"]),
        "JustGo account": (str(member.get("justgoMemberId") or "").lower(), person["memberId"].lower()),
        "Paddle Scotland number": (str(member.get("affiliationNumber") or "").strip(), person["number"]),
        "email": (str(local_email or "").strip().casefold(), str(remote_email or "").strip().casefold()),
    }
    if not is_junior:
        local_phone = member.get("phone") or (household.get("phone") if household_contact_key(household.get("contactName"), "")[0] == " ".join(local_name) else "")
        normalise_phone = lambda value: str(value or "").replace("+44", "0", 1).replace("0044", "0", 1).translate(str.maketrans("", "", " ()-."))
        fields["phone"] = (normalise_phone(local_phone), normalise_phone(person.get("phone")))
        normalise_postcode = lambda value: "".join(str(value or "").upper().split())
        fields["postcode"] = (normalise_postcode(member.get("postcode") or household.get("postcode")), normalise_postcode(person.get("postcode")))
        normalise_address = lambda value: re.sub(r"[^\w]", "", str(value or "").split(",", 1)[0].split("\n", 1)[0].casefold())
        fields["address"] = (normalise_address(member.get("address") or household.get("address")), normalise_address(person.get("address")))
    available = lambda value: all(value) if isinstance(value, tuple) else bool(value)
    matched = [name for name, (local, remote) in fields.items() if available(local) and available(remote) and local == remote]
    conflicts = [name for name, (local, remote) in fields.items() if available(local) and available(remote) and local != remote]
    return {"matched": matched, "conflicts": conflicts, "automatic": "name" in matched and "date of birth" in matched and not conflicts}


def identity_name(person):
    return tuple(household_contact_key(person.get(field), "")[0] for field in ("firstName", "lastName"))


def identity_candidates(person, records, households, today):
    possible = []
    name = identity_name(person)
    remote_email = str(contact_email(person) or "").strip().casefold()
    for document in records:
        member = document.to_dict()
        household = households.get(member.get("householdId"), {})
        local_email = str(member.get("email") or household.get("email") or "").strip().casefold()
        same_id = str(member.get("justgoMemberId") or "").lower() == person["memberId"].lower()
        same_number = bool(member.get("affiliationNumber")) and str(member["affiliationNumber"]) == person["number"]
        local_name = identity_name(member)
        same_name = all(name) and local_name == name
        same_dob = bool(member.get("dob")) and member["dob"] == person["dob"]
        same_email = bool(local_email and remote_email) and local_email == remote_email
        same_name_part = any(local and local == remote for local, remote in zip(local_name, name))
        plausible_partial = same_name_part and (same_dob or (same_email and not member.get("dob")))
        if same_id or same_number or same_name or (same_dob and same_email) or plausible_partial:
            possible.append({"document": document, "evidence": identity_evidence(person, member, household, today), "identifier": same_id or same_number})
    automatic = [candidate for candidate in possible if candidate["evidence"]["automatic"]]
    if len(automatic) == 1 and not any(candidate["identifier"] and candidate["document"].id != automatic[0]["document"].id for candidate in possible):
        return {"match": automatic[0]["document"], "review": [], "possible": possible}
    return {"match": None, "review": possible, "possible": possible}


def identity_version(person):
    values = {key: person.get(key) for key in ("memberId", "number", "firstName", "lastName", "dob", "email", "phone", "address", "postcode")}
    values["guardianEmail"] = (person.get("guardian") or {}).get("email", "")
    return hashlib.sha256(json.dumps(values, sort_keys=True, ensure_ascii=True).encode("utf-8")).hexdigest()


def local_identity_version(member, household):
    keys = ("firstName", "lastName", "dob", "email", "phone", "address", "postcode", "affiliationNumber", "justgoMemberId",
            "householdId", "contactOnly", "membershipAccessEndsAt", "externalMembershipRenewal")
    values = {key: member.get(key) for key in keys}
    values["household"] = {key: household.get(key) for key in ("contactName", "email", "phone", "address", "postcode")}
    return hashlib.sha256(json.dumps(values, sort_keys=True, ensure_ascii=True, default=str).encode("utf-8")).hexdigest()


def separate_identity_valid(person, candidates, households, data):
    approval = data.get("approvedSeparate") or {}
    reviewed = approval.get("candidates") or {}
    created_id = approval.get("createdMemberId") or ""
    expected_ids = set(reviewed) | ({created_id} if created_id else set())
    if "candidates" not in approval or data.get("identityVersion") != identity_version(person):
        return False
    if {candidate["document"].id for candidate in candidates} != expected_ids:
        return False
    for candidate in candidates:
        document = candidate["document"]
        member = document.to_dict()
        if document.id == created_id:
            if (str(member.get("justgoMemberId") or "").lower() != person["memberId"].lower()
                    or str(member.get("affiliationNumber") or "") != person["number"]
                    or local_identity_version(member, households.get(member.get("householdId"), {})) != approval.get("createdIdentityVersion")):
                return False
        elif candidate["identifier"] or local_identity_version(member, households.get(member.get("householdId"), {})) != reviewed[document.id]:
            return False
    return True


def identity_review_reference(person, sandbox_contacts):
    source = "sandbox" if sandbox_contacts else "live"
    return db.collection("attention").document(f"justgo-identity-{source}-{person['memberId']}")


def approved_identity_candidate(person, candidates, households):
    document = identity_review_reference(person, False).get()
    data = (document.to_dict() or {}).get("data") or {}
    approval = data.get("approvedMatch") or {}
    if data.get("identityVersion") != identity_version(person) or not approval.get("memberId"):
        return None
    if sorted(candidate["document"].id for candidate in candidates) != sorted(approval.get("candidateIds") or []):
        return None
    match = next((candidate for candidate in candidates if candidate["document"].id == approval["memberId"]), None)
    if not match or any(candidate["identifier"] and candidate["document"].id != approval["memberId"] for candidate in candidates):
        return None
    candidate = match["document"]
    household_id = candidate.to_dict().get("householdId") or ""
    if (household_id != approval.get("householdId", "")
            or local_identity_version(candidate.to_dict(), households.get(household_id, {})) != approval.get("localIdentityVersion")):
        return None
    return {"member": candidate, "review": document}


def queue_identity_review(person, candidates, households, household_versions, sandbox_contacts):
    reference = identity_review_reference(person, sandbox_contacts)
    suggestions = []
    for candidate in candidates[:20]:
        document = candidate["document"]
        household_id = document.to_dict().get("householdId") or ""
        suggestions.append({"memberId": document.id, "matched": candidate["evidence"]["matched"],
                            "conflicts": candidate["evidence"]["conflicts"], "memberVersion": document.update_time,
                            "householdId": household_id, "householdVersion": household_versions.get(household_id),
                            "localIdentityVersion": local_identity_version(document.to_dict(), households.get(household_id, {}))})
    detail = f"JustGo number {person['number']} may match website records: " + ", ".join(item["memberId"] for item in suggestions)
    detail += ". Verify identity before linking; no membership was changed."

    @firestore.transactional
    def save(transaction):
        document = reference.get(transaction=transaction)
        current = document.to_dict() or {}
        transaction.set(reference, {"kind": "justgo-identity", "key": person["memberId"], "title": "JustGo identity needs review",
                                   "detail": detail, "data": {"justgoMemberId": person["memberId"], "justgoNumber": person["number"],
                                                              "source": "sandbox" if sandbox_contacts else "live",
                                                              "identityVersion": identity_version(person), "reviewRevision": uuid.uuid4().hex,
                                                              "candidates": suggestions, "candidateCount": len(candidates)},
                                   "open": True, "createdAt": current.get("createdAt") if current.get("open") else firestore.SERVER_TIMESTAMP,
                                   "lastSeenAt": firestore.SERVER_TIMESTAMP, "occurrences": int(current.get("occurrences", 0)) + 1,
                                   "resolvedAt": None, "resolvedBy": "", "resolutionNote": ""})
    save(db.transaction())


def settle_identity_review(person, sandbox_contacts):
    reference = identity_review_reference(person, sandbox_contacts)

    @firestore.transactional
    def settle(transaction):
        document = reference.get(transaction=transaction)
        if document.exists and document.to_dict().get("open"):
            transaction.update(reference, {"open": False, "resolvedAt": firestore.SERVER_TIMESTAMP,
                                           "resolvedBy": "justgo-sync", "resolutionNote": "Current identity details now match."})
    settle(db.transaction())


def review_external_renewal(member_reference, person, now):
    local_now = now.astimezone(ZoneInfo("Europe/London"))
    club_year = local_now.year if local_now.month >= 3 else local_now.year - 1
    attention = db.collection("attention").document(f"justgo-renewal-{member_reference.id}")

    @firestore.transactional
    def review(transaction):
        member_snapshot = member_reference.get(transaction=transaction)
        existing = attention.get(transaction=transaction)
        member = member_snapshot.to_dict() or {}
        previous = existing.to_dict() or {}
        recurring = any(item.get("membershipAutoRenew") is True and str(item.get("status") or "").lower() not in ("cancelled", "canceled", "ended")
                        for item in member.get("subscriptionItems", []))
        eligible = (member_snapshot.exists and str(member.get("justgoMemberId") or "").lower() == person["memberId"].lower()
                    and person["status"] == "active" and not person["suspended"] and as_utc(person["validUntil"])
                    and as_utc(person["validUntil"]) > now and not member.get("contactOnly") and not member.get("externalMembershipRenewal")
                    and member.get("renewalMethod") != "website" and not member.get("lifetimeMembership") and not recurring)
        if eligible and (not existing.exists or (not previous.get("open") and (previous.get("data") or {}).get("clubYear") != club_year)):
            transaction.set(attention, {"kind": "justgo-renewal", "key": member_reference.id, "title": "Check external renewal",
                "detail": "JustGo confirmed current membership. Verify whether it renews by Direct Debit before marking external renewal.",
                "data": {"memberId": member_reference.id, "clubYear": club_year}, "open": True,
                "createdAt": firestore.SERVER_TIMESTAMP, "lastSeenAt": firestore.SERVER_TIMESTAMP, "occurrences": 1,
                "resolvedAt": None, "resolvedBy": "", "resolutionNote": ""})
        elif not eligible and previous.get("open"):
            transaction.update(attention, {"open": False, "resolvedAt": firestore.SERVER_TIMESTAMP, "resolvedBy": "justgo-sync",
                                           "resolutionNote": "External renewal no longer needs this suggestion."})
    review(db.transaction())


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
    household_documents = list(households.stream())
    household_by_id = {document.id: document.to_dict() for document in household_documents}
    household_versions = {document.id: document.update_time for document in household_documents}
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
        for other in people:
            if other["memberId"] == person["memberId"]:
                continue
            same_name = identity_name(other) == identity_name(person)
            same_dob = other["dob"] == person["dob"]
            same_part = any(first and first == second for first, second in zip(identity_name(other), identity_name(person)))
            if same_name or (same_dob and same_part):
                raise JustGoError(f"Committee identity for {target} has a plausible duplicate in JustGo; review before import.")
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
    identity_problems = []
    touched = set()
    for person, key in zip(people, keys):
        number = person["number"]
        if sandbox_contacts and person["suspended"]:
            print("Skipping a record: sandbox suspension requires staff review.")
            skipped += 1
            continue
        decision = identity_candidates(person, documents, household_by_id, now.date())
        separate = None
        if not sandbox_contacts:
            separate_review = identity_review_reference(person, False).get()
            separate_data = (separate_review.to_dict() or {}).get("data") or {}
            if separate_data.get("approvedSeparate"):
                if not separate_identity_valid(person, decision["possible"], household_by_id, separate_data):
                    queue_identity_review(person, decision["possible"], household_by_id, household_versions, False)
                    touched.update(candidate["document"].id for candidate in decision["possible"])
                    identity_problems.append({"justgoMemberId": person["memberId"], "problem": "Separate identity approval changed; staff review required."})
                    skipped += 1
                    continue
                separate = separate_review
                created_id = separate_data["approvedSeparate"].get("createdMemberId")
                existing_separate = next((candidate["document"] for candidate in decision["possible"] if candidate["document"].id == created_id), None)
                decision = {"match": existing_separate, "review": []}
        approved = None if sandbox_contacts else approved_identity_candidate(person, decision["review"], household_by_id) if decision["review"] else None
        if approved:
            decision = {"match": approved["member"], "review": []}
        candidates = [candidate["document"] for candidate in decision["review"]]
        if candidates:
            queue_identity_review(person, decision["review"], household_by_id, household_versions, sandbox_contacts)
            touched.update(document.id for document in candidates)
            identity_problems.append({"justgoMemberId": person["memberId"], "problem": "Possible identity match needs staff review."})
            skipped += 1
            continue
        existing = decision["match"]
        if sandbox_contacts and existing:
            settle_identity_review(person, True)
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
            matched_ids = {document.id for document in (by_id.get(person["memberId"]), by_number.get(number), existing) if document}
            if len(matched_ids) != 1:
                raise JustGoError("A contact matches multiple local records; staff reconciliation is required.")
            same_name = all(household_contact_key(current.get(field), "")[0] == household_contact_key(person[field], "")[0]
                            for field in ("firstName", "lastName"))
            if not approved and (not same_name or not current.get("dob") or current["dob"] != person["dob"]):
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
                "membershipActive": person["status"] == "active" and not person["suspended"] and bool(valid_until and valid_until > now),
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
        new_household = None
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
                new_household = {**contact, **({"source": "justgo-sandbox"} if sandbox_contacts else {}),
                                 "updatedAt": firestore.SERVER_TIMESTAMP, "createdAt": firestore.SERVER_TIMESTAMP}
                batch.create(households.document(household_id), new_household)
                household_by_id[household_id] = new_household
                households_by_contact.setdefault(contact_key, set()).add(household_id)
            fields.update({"source": "justgo-sandbox" if sandbox_contacts else "justgo", "schemaVersion": 3, "createdAt": firestore.SERVER_TIMESTAMP})
        else:
            batch = db.batch()
        fields["searchName"] = " ".join(f"{fields.get('firstName') or current.get('firstName', '')} {fields.get('lastName') or current.get('lastName', '')}".lower().split())
        if existing:
            # A checkout/refund racing the sync must fail the run, not lose its coverage or staff-review state.
            batch.update(existing.reference, fields, option=db.write_option(last_update_time=existing.update_time))
            if approved:
                resulting = {**current, **fields}
                if resulting.get("contactOnly") is firestore.DELETE_FIELD:
                    resulting.pop("contactOnly")
                batch.update(approved["review"].reference, {"data.approvedMatch.localIdentityVersion": local_identity_version(resulting, household_by_id.get(current.get("householdId"), {})),
                             "resolutionNote": "Identity verified by staff and linked by the live sync."},
                             option=db.write_option(last_update_time=approved["review"].update_time))
            touched.add(existing.id)
        else:
            member_id = assignments.get(person["memberId"]) or allocate_record_id("memberships", "M", 4, minimum=9 if sandbox_contacts else 1)
            new_reference = memberships.document(member_id)
            batch.create(new_reference, fields)
        if separate:
            @firestore.transactional
            def commit_separate(transaction):
                review = separate.reference.get(transaction=transaction)
                if not review.exists or review.update_time != separate.update_time:
                    raise JustGoError("Separate identity review changed during sync; run again for staff review.")
                current_documents = list(memberships.stream(transaction=transaction))
                current_households = {document.id: document.to_dict() for document in households.stream(transaction=transaction)}
                possible = identity_candidates(person, current_documents, current_households, now.date())["possible"]
                if not separate_identity_valid(person, possible, current_households, review.to_dict().get("data") or {}):
                    raise JustGoError("Separate identity evidence changed during sync; run again for staff review.")
                if existing:
                    current_member = next((document for document in current_documents if document.id == existing.id), None)
                    if not current_member or current_member.update_time != existing.update_time:
                        raise JustGoError("Separate member record changed during sync; run again for staff review.")
                if new_household:
                    transaction.create(households.document(household_id), new_household)
                if existing:
                    transaction.update(existing.reference, fields)
                else:
                    transaction.create(new_reference, fields)
                resulting = {**current, **fields}
                if resulting.get("contactOnly") is firestore.DELETE_FIELD:
                    resulting.pop("contactOnly")
                resulting_household = new_household or current_households.get(resulting.get("householdId"), {})
                transaction.update(separate.reference, {"data.approvedSeparate.createdMemberId": existing.id if existing else member_id,
                                   "data.approvedSeparate.createdIdentityVersion": local_identity_version(resulting, resulting_household),
                                   "resolutionNote": "Separate identity verified by staff and processed by the live sync."})
            commit_separate(db.transaction())
        else:
            batch.commit()
        if not sandbox_contacts and not approved and not separate:
            settle_identity_review(person, False)
        if existing:
            refreshed = existing.reference.get()
            documents = [refreshed if document.id == refreshed.id else document for document in documents]
            by_id[person["memberId"]] = refreshed
            by_number[number] = refreshed
        else:
            new_document = new_reference.get()
            documents.append(new_document)
            if household_id not in household_versions:
                household_versions[household_id] = households.document(household_id).get().update_time
            if not sandbox_contacts:
                by_id[person["memberId"]] = new_document
            by_number[number] = new_document
            by_person.setdefault(key, []).append(new_document)
        if not sandbox_contacts:
            review_external_renewal(existing.reference if existing else new_reference, person, now)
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

    problems = [{"justgoMemberId": problem["justgoMemberId"], "problem": problem["problem"][:200]} for problem in [*snapshot["problems"], *identity_problems][:50]]
    db.collection("settings").document("justgoSync").set({
        "lastSuccessAt": firestore.SERVER_TIMESTAMP, "membersUpdated": writes, "membersSkipped": skipped + len(snapshot["problems"]),
        "membersUnlinked": unlinked, "problems": problems, "problemCount": len(snapshot["problems"]) + len(identity_problems),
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
