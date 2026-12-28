"""Checks the JustGo sync in an isolated emulator project: one register, no duplicates, website data preserved.

Run with the emulator up:  FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 venv/bin/python jobs/justgo/test-justgo-sync.py
"""
import asyncio
import datetime
import importlib.util
import os
import re
import sys
import uuid
from unittest.mock import patch

from google.auth.credentials import AnonymousCredentials
from google.cloud import firestore as gcf

if not os.environ.get("FIRESTORE_EMULATOR_HOST"):
    sys.exit("Set FIRESTORE_EMULATOR_HOST to a local Firestore emulator.")

sys.path.insert(0, os.path.dirname(__file__))
spec = importlib.util.spec_from_file_location("justgo_sync", os.path.join(os.path.dirname(__file__), "justgo-sync.py"))
sync = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync)
run = uuid.uuid4().hex[:6]
sync.db = gcf.Client(project=f"demo-fcc-sync-{run}", credentials=AnonymousCredentials())
base = int(run, 16) % 900000 + 100000  # six-digit Paddle Scotland numbers unique to this run
alex_email = f"alex.sync.{run}@example.test"
new_email = f"new.person.{run}@example.test"
number_existing, number_new = f"{base}1", f"{base}2"
number_junior, number_missing_guardian = f"{base}4", f"{base}5"

memberships = sync.db.collection("memberships")
website = memberships.document(f"MEM-SYNC-{run}")
website.set({
    "firstName": "Alex", "lastName": "Tester", "searchName": "alex tester", "email": alex_email, "dob": "1988-05-05",
    "phone": "07700 900111", "address": "1 River Road", "postcode": "EH1 1AA", "status": "active", "source": "website",
    "justgoSyncStatus": "pending", "renewalMethod": "website", "sex": "prefer-not-to-say",
    "emergencyContact": {"name": "Pat Friend", "phone": "07700 900222", "relationship": "Friend"},
    "subscriptionItems": [{"productId": "boat-hire", "name": "ANNUAL BOAT & KIT HIRE"}], "keyAccess": {"source": "purchase"}, "medical": "Asthma",
})

ahead_email = f"ahead.{run}@example.test"
number_ahead = f"{base}3"
ahead = memberships.document(f"MEM-AHEAD-{run}")
ahead.set({
    "firstName": "Ada", "lastName": "Ahead", "searchName": "ada ahead", "email": ahead_email, "dob": "1985-03-03",
    "status": "active", "source": "website", "justgoSyncStatus": "pending", "renewalMethod": "website",
    "validUntil": datetime.datetime(2099, 3, 1, tzinfo=datetime.timezone.utc),
})

def person(number, first, last, dob, email, valid_until, member_id, *, guardian=None, phone="", address="", postcode="", status="active", **extra):
    return {
        "memberId": member_id, "number": number, "firstName": first, "lastName": last, "dob": dob, "email": email, "phone": phone,
        "address": address, "postcode": postcode, "guardian": guardian or {"firstName": "", "lastName": "", "email": ""},
        "status": status, "suspended": False, "suspension": "", "validUntil": valid_until, "tier": "adult",
        "membershipStatus": "Active", "membershipName": "FCC Adult", "accountStatus": "Active", "emailVerified": True, "clubRoles": "Member",
        "checks": {"pvg": {"status": "Approved", "expiresOn": "2099-01-31", "grantedOn": "2020-01-01", "name": "PVG"},
                   "safeguarding": {"status": "Completed", "expiresOn": "", "grantedOn": "", "name": "Safeguarding"}}, **extra,
    }


make_person = person

identity_person = person(f"{base}90", "Alex", "Example", "1988-05-05", "alex@example.test", datetime.date(2099, 3, 1), str(uuid.uuid4()),
                phone="+44 7700 900123", postcode="EH1 1AA", address="1 River Road, Edinburgh")
identity_local = {"firstName": "Alex", "lastName": "Example", "dob": "1988-05-05", "email": "alex@example.test",
            "affiliationNumber": identity_person["number"], "phone": "07700 900123", "postcode": "EH11AA", "address": "1 River Road"}
evidence = sync.identity_evidence(identity_person, identity_local, {}, datetime.date(2026, 12, 23))
assert evidence["automatic"] and set(evidence["matched"]) == {"name", "date of birth", "Paddle Scotland number", "email", "phone", "postcode", "address"}
assert not sync.identity_evidence(identity_person, {**identity_local, "dob": ""}, {}, datetime.date(2026, 12, 23))["automatic"], "name alone needs review"
assert "date of birth" in sync.identity_evidence(identity_person, {**identity_local, "dob": "1989-05-05"}, {}, datetime.date(2026, 12, 23))["conflicts"]
assert "email" in sync.identity_evidence(identity_person, {**identity_local, "email": "changed@example.test"}, {}, datetime.date(2026, 12, 23))["conflicts"]
for field, value in (("phone", "07700 900999"), ("postcode", "EH2 2AA"), ("address", "2 Other Road")):
    assert field in sync.identity_evidence(identity_person, {**identity_local, field: value}, {}, datetime.date(2026, 12, 23))["conflicts"]
assert "JustGo account" in sync.identity_evidence(identity_person, {**identity_local, "justgoMemberId": str(uuid.uuid4())}, {}, datetime.date(2026, 12, 23))["conflicts"]
junior_identity = {**identity_person, "dob": "2015-01-01", "guardian": {"firstName": "Pat", "lastName": "Parent", "email": "parent@example.test"}}
junior_local = {"firstName": "Alex", "lastName": "Example", "dob": "2015-01-01"}
assert sync.identity_evidence(junior_identity, junior_local, {"email": "parent@example.test", "phone": "0123456789"}, datetime.date(2026, 12, 23))["automatic"], \
    "a guardian's phone is not compared with a junior's own phone"
class IdentityDocument:
    def __init__(self, member_id, fields):
        self.id, self.fields = member_id, fields

    def to_dict(self):
        return self.fields

exact = IdentityDocument("exact", identity_local)
weak = IdentityDocument("weak", {"firstName": "Alex", "lastName": "Example"})
assert sync.identity_candidates(identity_person, [exact], {}, datetime.date(2026, 12, 23))["match"].id == "exact"
assert sync.identity_candidates(identity_person, [weak], {}, datetime.date(2026, 12, 23))["review"][0]["document"].id == "weak"
partial = IdentityDocument("partial", {"firstName": "Alex", "dob": "1988-05-05"})
assert sync.identity_candidates(identity_person, [partial], {}, datetime.date(2026, 12, 23))["review"][0]["document"].id == "partial"
different_sibling = IdentityDocument("sibling", {"firstName": "Different", "lastName": "Example", "dob": "1990-01-01", "email": "alex@example.test"})
assert not sync.identity_candidates(identity_person, [different_sibling], {}, datetime.date(2026, 12, 23))["review"], \
    "a shared family email and surname do not make a different birth date a match"
conflicting_number = IdentityDocument("other", {"firstName": "Other", "lastName": "Person", "affiliationNumber": identity_person["number"]})
assert len(sync.identity_candidates(identity_person, [exact, conflicting_number], {}, datetime.date(2026, 12, 23))["review"]) == 2, \
    "a conflicting number must not be bypassed by another person's matching name and date of birth"
assert not sync.identity_candidates(identity_person, [], {}, datetime.date(2026, 12, 23))["review"]
separate_candidates = sync.identity_candidates(identity_person, [weak], {}, datetime.date(2026, 12, 23))["review"]
separate_data = {"identityVersion": sync.identity_version(identity_person), "approvedSeparate": {
    "candidates": {"weak": sync.local_identity_version(weak.to_dict(), {})}}}
assert sync.separate_identity_valid(identity_person, separate_candidates, {}, separate_data)
assert not sync.separate_identity_valid({**identity_person, "email": "changed@example.test"}, separate_candidates, {}, separate_data)
assert not sync.separate_identity_valid(identity_person, [], {}, separate_data)
weak.fields["dob"] = "1999-01-01"
assert not sync.separate_identity_valid(identity_person, separate_candidates, {}, separate_data)
weak.fields.pop("dob")
weak.fields["affiliationNumber"] = identity_person["number"]
number_candidates = sync.identity_candidates(identity_person, [weak], {}, datetime.date(2026, 12, 23))["review"]
assert not sync.separate_identity_valid(identity_person, number_candidates, {}, separate_data)
weak.fields.pop("affiliationNumber")

ids = {key: str(uuid.uuid4()) for key in ("alex", "ahead", "new", "junior", "missing", "gone", "bad")}
far, past = datetime.date(2099, 3, 1), datetime.date(2020, 3, 1)
people = [
    person(number_existing, "Alex", "Tester", "1988-05-05", alex_email, far, ids["alex"], phone="07700 900111", address="1 River Road, Edinburgh", postcode="EH1 1AA"),
    person(number_ahead, "Ada", "Ahead", "1985-03-03", ahead_email, past, ids["ahead"], status="expired"),
    person(number_new, "New", "Person", "1990-02-01", new_email, past, ids["new"], status="expired", phone="07333 333333", address="5 Sync Street", postcode="EH5 5SS"),
    person(number_junior, "Young", "Member", "2015-02-01", f"child.{run}@example.test", far, ids["junior"],
           guardian={"firstName": "Parent", "lastName": "Member", "email": f"parent.{run}@example.test"}),
    person(number_missing_guardian, "Unknown", "Child", "2016-02-01", f"unknown.{run}@example.test", far, ids["missing"]),
]
snapshot = {"people": people, "problems": [{"justgoMemberId": ids["bad"], "memberNumber": "", "problem": "No number yet"}],
            "listedIds": {*(entry["memberId"] for entry in people), ids["bad"]}}

# A member staff unlinked from FCC in JustGo, and one whose JustGo record is temporarily unusable.
gone = memberships.document(f"MEM-GONE-{run}")
gone.set({"firstName": "Gone", "lastName": "Away", "justgoMemberId": ids["gone"], "justgoSyncStatus": "synced", "status": "active",
          "affiliationNumber": f"{base}6"})
bad = memberships.document(f"MEM-BAD-{run}")
bad.set({"firstName": "Bad", "lastName": "Data", "justgoMemberId": ids["bad"], "justgoSyncStatus": "synced", "status": "active"})

heartbeat = sync.db.collection("settings").document("justgoSync")
heartbeat.delete()
for attempt in range(2):  # the second run proves the sync is repeatable
    asyncio.run(sync.sync_snapshot_to_firestore(snapshot, live_confirmed=True))
    assert heartbeat.get().to_dict()["lastSuccessAt"], "a completed run records its heartbeat"
    matches = list(memberships.where("email", "==", alex_email).stream())
    assert len(matches) == 1, f"run {attempt + 1}: expected one Alex record, found {len(matches)}"

alex = website.get().to_dict()
assert alex["affiliationNumber"] == number_existing, "JustGo number linked to the website record"
assert alex["justgoSyncStatus"] == "synced"
assert alex["membershipNumber"] == f"FCC-{number_existing}", "staff see the FCC membership number once synced"
assert alex["address"] == "1 River Road" and alex["phone"] == "07700 900111", "website contact details not overwritten"
assert alex["emergencyContact"]["name"] == "Pat Friend", "website emergency contact not overwritten"
assert alex["subscriptionItems"][0]["productId"] == "boat-hire" and alex["keyAccess"] and alex["medical"] == "Asthma", "website-only data kept"
assert alex["sex"] == "prefer-not-to-say", "JustGo sync must preserve the club's optional Sex answer"
assert alex["source"] == "website" and alex["searchName"] == "alex tester"
assert alex["status"] == "active"
assert alex["justgoMemberId"] == ids["alex"] and alex["justgoProfile"]["clubLinked"] is True and alex["justgoProfile"]["emailVerified"] is True
assert alex["checks"]["pvg"]["source"] == "justgo" and alex["checks"]["pvg"]["status"] == "Approved"
assert alex["checks"]["pvg"]["expiresOn"] == "2099-01-31" and alex["checks"]["pvg"]["label"] == "Approved, expires 31/01/2099"
assert alex["checks"]["safeguarding"]["label"] == "Completed"
assert alex["validUntil"] == datetime.datetime(2099, 3, 1, tzinfo=datetime.timezone.utc)

assert alex["renewalMethod"] == "website", "syncing JustGo must not change a known website renewal method"
assert alex["justgoUpload"]["status"] == "done", "linking finishes the upload"

held = ahead.get().to_dict()
assert held["affiliationNumber"] == number_ahead, "the JustGo number is linked"
assert held["status"] == "active" and held["justgoSyncStatus"] == "pending" and held["renewalMethod"] == "website", \
    "a website renewal paid after JustGo's expiry stays active until it is uploaded"
ahead.update({"justgoSyncStatus": "synced"})
asyncio.run(sync.sync_snapshot_to_firestore(snapshot, live_confirmed=True))
held = ahead.get().to_dict()
assert held["status"] == "active" and held["validUntil"] == datetime.datetime(2099, 3, 1, tzinfo=datetime.timezone.utc), \
    "a previously synced website renewal keeps later paid coverage"
ahead.update({"justgoSyncStatus": "pending"})

def only_record(number):
    found = list(memberships.where("affiliationNumber", "==", number).stream())
    assert len(found) <= 1, f"expected at most one record for {number}, found {len(found)}"
    return found[0] if found else None

created = only_record(number_new).reference
assert re.fullmatch(r"M\d{4,}", created.id), f"new members get a short permanent ID, not {created.id}"
person = created.get().to_dict()
assert re.fullmatch(r"H\d{5,}", person["householdId"]), "new JustGo households use the shared short-ID counter"
assert person["affiliationNumber"] == number_new and person["membershipNumber"] == f"FCC-{number_new}", "new JustGo member created once"
assert person["source"] == "justgo" and person["status"] == "expired" and person["searchName"] == "new person"
assert person["dob"] == "1990-02-01" and "phone" not in person and "email" not in person
household = sync.db.collection("households").document(person["householdId"]).get().to_dict()
assert household["email"] == new_email and household["phone"] == "07333 333333" and household["address"] == "5 Sync Street"
assert "renewalMethod" not in person, "an imported JustGo record does not prove a direct debit or renewal method"

junior_record = only_record(number_junior)
june = junior_record.to_dict()
junior_household = sync.db.collection("households").document(june["householdId"]).get().to_dict()
assert "email" not in june and "phone" not in june, "a junior member never owns the contact fields"
assert junior_household["contactName"] == "Parent Member" and junior_household["email"] == f"parent.{run}@example.test"
assert only_record(number_missing_guardian) is None, "an under-18 without guardian details is skipped"

gone_now = gone.get().to_dict()
assert gone_now["justgoProfile"]["clubLinked"] is False and gone_now["status"] == "active", "an unlink is flagged for staff, not acted on"
assert gone_now["justgoProfile"]["reviewReason"]
assert "justgoProfile" not in bad.get().to_dict(), "an unusable but still listed record is not mistaken for an unlink"
beat = heartbeat.get().to_dict()
assert beat["problemCount"] == 1 and beat["problems"][0]["justgoMemberId"] == ids["bad"] and beat["membersUnlinked"] == 0, beat

# Welcome emails: the first sync is a baseline import; later renewals and new joiners are flagged once per term.
assert not alex.get("welcomeEmailDue") and not june.get("welcomeEmailDue"), "the first sync imports existing members without welcome emails"
number_joiner, joiner_email = f"{base}7", f"joiner.{run}@example.test"
joiner = make_person(number_joiner, "Jo", "Joiner", "1992-04-04", joiner_email, far, str(uuid.uuid4()))
people[0] = {**people[0], "validUntil": datetime.date(2100, 3, 1)}
people.append(joiner)
snapshot["listedIds"].add(joiner["memberId"])
asyncio.run(sync.sync_snapshot_to_firestore(snapshot, live_confirmed=True))
assert website.get().to_dict().get("welcomeEmailDue") is True, "a JustGo renewal after the first sync is due a welcome email"
joiner_record = only_record(number_joiner)
assert joiner_record.to_dict().get("welcomeEmailDue") is True, "someone who joins through JustGo is due a welcome email"
assert not ahead.get().to_dict().get("welcomeEmailDue"), "a membership JustGo has not renewed is not flagged"
website.update({"welcomeEmailDue": False})
asyncio.run(sync.sync_snapshot_to_firestore(snapshot, live_confirmed=True))
assert website.get().to_dict().get("welcomeEmailDue") is False, "a repeat sync of the same term does not ask again"
people.pop()

# A lifetime membership keeps no expiry and stays active whatever JustGo says.
website.update({"lifetimeMembership": {"reason": "Committee"}, "validUntil": gcf.DELETE_FIELD, "status": "active"})
people[0] = {**people[0], "status": "expired", "validUntil": past}
asyncio.run(sync.sync_snapshot_to_firestore(snapshot, live_confirmed=True))
lifer = website.get().to_dict()
assert lifer["status"] == "active" and "validUntil" not in lifer and not lifer.get("welcomeEmailDue"), lifer
assert lifer["lastJustgoSync"] and lifer["justgoProfile"]["clubLinked"] is True, "profile details still sync"

# A Paddle Scotland suspension blocks club activity even while a website renewal waits for upload.
people[1] = {**people[1], "suspended": True, "suspension": "Full", "status": "Suspended"}
asyncio.run(sync.sync_snapshot_to_firestore(snapshot, live_confirmed=True))
held = ahead.get().to_dict()
assert held["status"] == "Suspended" and held["justgoSyncStatus"] == "pending" and held["justgoProfile"]["suspended"] is True

family_email = f"family.{run}@example.test"
family_parent = make_person(f"{base}8", "Pat", "Family", "1980-01-02", family_email, far, str(uuid.uuid4()))
family_child = make_person(f"{base}9", "Little", "Family", "2015-02-01", "", far, str(uuid.uuid4()),
                            guardian={"firstName": "Pat", "lastName": "Family", "email": family_email})
other_adult = make_person(f"{base}0", "Riley", "Other", "1981-02-03", family_email, far, str(uuid.uuid4()))
family_snapshot = {"people": [family_child, other_adult, family_parent], "problems": [],
                   "listedIds": snapshot["listedIds"] | {family_parent["memberId"], family_child["memberId"], other_adult["memberId"]}}
asyncio.run(sync.sync_snapshot_to_firestore(family_snapshot, live_confirmed=True))
family_parent_record = only_record(family_parent["number"])
family_child_record = only_record(family_child["number"])
other_adult_record = only_record(other_adult["number"])
assert family_child_record.to_dict()["householdId"] == family_parent_record.to_dict()["householdId"], "child joins matching guardian even when listed first"
assert family_child_record.to_dict()["householdId"] != other_adult_record.to_dict()["householdId"], "shared email alone does not choose another adult"
ambiguous_email = f"ambiguous.{run}@example.test"
ambiguous_households = [sync.db.collection("households").document(f"HH-AMBIG-{index}-{run}") for index in (1, 2)]
for household in ambiguous_households:
    household.set({"contactName": "Pat Ambiguous", "email": ambiguous_email})
ambiguous_child = make_person(f"{base}10", "Young", "Ambiguous", "2015-03-01", "", far, str(uuid.uuid4()),
                              guardian={"firstName": "Pat", "lastName": "Ambiguous", "email": ambiguous_email})
asyncio.run(sync.sync_snapshot_to_firestore({"people": [ambiguous_child], "problems": [],
                                             "listedIds": family_snapshot["listedIds"] | {ambiguous_child["memberId"]}}, live_confirmed=True))
assert only_record(ambiguous_child["number"]) is None, "an ambiguous guardian household must be reviewed, not guessed"
for household in ambiguous_households:
    household.delete()
for record in (family_parent_record, family_child_record, other_adult_record):
    household_id = record.to_dict()["householdId"]
    record.reference.delete()
    sync.db.collection("households").document(household_id).delete()

review_db = gcf.Client(project=f"demo-fcc-identity-review-{run}", credentials=AnonymousCredentials())
sync.db = review_db
review_members = review_db.collection("memberships")
weak_person = make_person(f"{base}60", "Plausible", "Person", "1980-01-02", f"plausible.{run}@example.test", far, str(uuid.uuid4()))
weak_reference = review_members.document("M0042")
weak_reference.set({"firstName": "Plausible", "lastName": "Person", "email": weak_person["email"], "contactOnly": True})
weak_snapshot = {"people": [weak_person], "problems": [], "listedIds": {weak_person["memberId"]}}
for _ in range(2):
    asyncio.run(sync.sync_snapshot_to_firestore(weak_snapshot, live_confirmed=True))
    assert len(list(review_members.stream())) == 1 and "justgoMemberId" not in weak_reference.get().to_dict(), "a name-only match must not link or duplicate"
    entry = review_db.collection("attention").document(f"justgo-identity-live-{weak_person['memberId']}").get().to_dict()
    assert entry["open"] and entry["data"]["candidates"][0]["memberId"] == "M0042" and "name" in entry["data"]["candidates"][0]["matched"]
assert entry["occurrences"] == 2, "repeat runs update one review entry"
separate_review = review_db.collection("attention").document(f"justgo-identity-live-{weak_person['memberId']}")
candidate = entry["data"]["candidates"][0]
separate_review.update({"open": False, "data.approvedSeparate": {"candidates": {candidate["memberId"]: candidate["localIdentityVersion"]}}})
weak_reference.update({"phone": "07700 900999"})
asyncio.run(sync.sync_snapshot_to_firestore(weak_snapshot, live_confirmed=True))
assert separate_review.get().to_dict()["open"] and len(list(review_members.stream())) == 1, "changed candidates invalidate separate-person approval"
entry = separate_review.get().to_dict()
candidate = entry["data"]["candidates"][0]
separate_review.update({"open": False, "data.approvedSeparate": {"candidates": {candidate["memberId"]: candidate["localIdentityVersion"]}}})
real_separate_check = sync.separate_identity_valid
racing_candidate = review_members.document("racing-candidate")
def introduce_candidate(person, candidates, households, data):
    if not racing_candidate.get().exists:
        racing_candidate.set({"firstName": person["firstName"], "lastName": person["lastName"]})
    return real_separate_check(person, candidates, households, data)
try:
    with patch.object(sync, "separate_identity_valid", side_effect=introduce_candidate):
        asyncio.run(sync.sync_snapshot_to_firestore(weak_snapshot, live_confirmed=True))
    raise AssertionError("a new candidate during the write must abort the transaction")
except sync.JustGoError:
    assert not any(record.to_dict().get("justgoMemberId") == weak_person["memberId"] for record in review_members.stream())
racing_candidate.delete()
for _ in range(2):
    asyncio.run(sync.sync_snapshot_to_firestore(weak_snapshot, live_confirmed=True))
    records = list(review_members.stream())
    assert len(records) == 2, "a verified different person creates exactly one separate record"
    assert weak_reference.get().to_dict().get("justgoMemberId") is None
    assert sum(record.to_dict().get("justgoMemberId") == weak_person["memberId"] for record in records) == 1
new_candidate = review_members.document("new-candidate")
new_candidate.set({"firstName": weak_person["firstName"], "lastName": weak_person["lastName"]})
asyncio.run(sync.sync_snapshot_to_firestore(weak_snapshot, live_confirmed=True))
assert separate_review.get().to_dict()["open"] and len(list(review_members.stream())) == 3, "new candidates reopen a separate-person review"
new_candidate.delete()
separate_created = next(record for record in records if record.id != weak_reference.id)
separate_created.reference.delete()
review_db.collection("households").document(separate_created.to_dict()["householdId"]).delete()
separate_review.delete()
asyncio.run(sync.sync_snapshot_to_firestore(weak_snapshot, live_confirmed=True))
weak_reference.update({"dob": weak_person["dob"]})
asyncio.run(sync.sync_snapshot_to_firestore(weak_snapshot, live_confirmed=True))
assert weak_reference.get().to_dict()["status"] == "active"
assert review_db.collection("attention").document(f"justgo-identity-live-{weak_person['memberId']}").get().to_dict()["open"] is False, \
    "a review settles when the corrected records meet the automatic match rule"
first = make_person(f"{base}61", "Similar", "Person", "1982-02-02", f"first.{run}@example.test", far, str(uuid.uuid4()))
second = make_person(f"{base}62", "Similar", "Person", "1982-02-02", f"second.{run}@example.test", far, str(uuid.uuid4()))
asyncio.run(sync.sync_snapshot_to_firestore({"people": [first, second], "problems": [], "listedIds": {first["memberId"], second["memberId"]}}, live_confirmed=True))
similar = list(review_members.where("firstName", "==", "Similar").stream())
assert len(similar) == 1, "similar source records in one run must not create duplicates"
same_run_review = review_db.collection("attention").document(f"justgo-identity-live-{second['memberId']}").get().to_dict()
assert same_run_review["open"] and same_run_review["data"]["candidates"][0]["memberId"] == similar[0].id
single = review_members.document("single-existing")
single.set({"firstName": "Single", "lastName": "Holder", "dob": "1983-03-03"})
first_link = make_person(f"{base}63", "Single", "Holder", "1983-03-03", f"link1.{run}@example.test", far, str(uuid.uuid4()))
second_link = make_person(f"{base}64", "Single", "Holder", "1983-03-03", f"link2.{run}@example.test", far, str(uuid.uuid4()))
asyncio.run(sync.sync_snapshot_to_firestore({"people": [first_link, second_link], "problems": [],
                                             "listedIds": {first_link["memberId"], second_link["memberId"]}}, live_confirmed=True))
assert single.get().to_dict()["justgoMemberId"] == first_link["memberId"], "a second source person cannot replace a link made earlier in the run"
assert review_db.collection("attention").document(f"justgo-identity-live-{second_link['memberId']}").get().to_dict()["open"] is True
for collection in ("memberships", "households", "counters", "settings", "attention"):
    for document in review_db.collection(collection).stream():
        document.reference.delete()

live_db = gcf.Client(project=f"demo-fcc-live-transition-{run}", credentials=AnonymousCredentials())
sync.db = live_db
live_members = live_db.collection("memberships")
live_people = [make_person(f"{base}{40 + index}", name, "Contact", "1980-01-02", f"{name.lower()}.{run}@example.test", until,
                           str(uuid.uuid4()), **extra) for index, (name, until, extra) in enumerate([
    ("Active", far, {}), ("Expired", past, {"status": "expired"}),
    ("Suspended", far, {"status": "Suspended", "suspended": True, "suspension": "Full"})
])]
for entry in live_people:
    live_members.document(entry["firstName"]).set({"source": "justgo-sandbox", "contactOnly": True,
        "firstName": entry["firstName"], "lastName": entry["lastName"], "dob": entry["dob"], "email": entry["email"],
        "affiliationNumber": entry["number"], "externalMembershipRenewal": {"verifiedBy": "staff"}, "medical": "Website data"})
live_snapshot = {"people": live_people, "problems": [], "listedIds": {entry["memberId"] for entry in live_people}}
try:
    asyncio.run(sync.sync_snapshot_to_firestore(live_snapshot))
    raise AssertionError("an unconfirmed source must not update memberships")
except sync.JustGoError:
    pass
assert live_members.document("Active").get().to_dict()["contactOnly"] is True
with patch.dict(os.environ, {"JUSTGO_LIVE_CONFIRMED": "true", "JUSTGO_SANDBOX_CONFIRMED": "false"}):
    with patch.object(sync, "firestore_database", return_value=live_db), \
         patch.object(sync.JustGoClient, "from_env") as fake_live_client, \
         patch.object(sync, "integration_config", return_value={}), \
         patch.object(sync, "club_snapshot", return_value=live_snapshot):
        asyncio.run(sync.run_sync())
        fake_live_client.return_value.require_enabled.assert_called_once_with()
activated = live_members.document("Active").get().to_dict()
assert "contactOnly" not in activated and activated["status"] == "active" and activated["membershipTier"] == "adult", activated
assert activated["externalMembershipRenewal"]["verifiedBy"] == "staff" and activated["medical"] == "Website data"
assert "renewalMethod" not in activated, "live membership status does not establish a Direct Debit"
assert live_members.document("Expired").get().to_dict()["contactOnly"] is True
assert live_members.document("Suspended").get().to_dict()["contactOnly"] is True
prompt_person = make_person(f"{base}47", "Prompt", "Member", "1980-04-04", f"prompt.{run}@example.test", far, str(uuid.uuid4()))
prompt_snapshot = {"people": [prompt_person], "problems": [], "listedIds": {prompt_person["memberId"]}}
march = datetime.datetime(2027, 3, 1, 12, tzinfo=datetime.timezone.utc)
asyncio.run(sync.sync_snapshot_to_firestore(prompt_snapshot, now=march, live_confirmed=True))
prompt_member = next(live_members.where("justgoMemberId", "==", prompt_person["memberId"]).stream())
assert prompt_member.to_dict()["justgoProfile"]["membershipActive"] is True
prompt_ref = live_db.collection("attention").document(f"justgo-renewal-{prompt_member.id}")
assert prompt_ref.get().to_dict()["open"] and prompt_ref.get().to_dict()["data"]["memberId"] == prompt_member.id
assert not prompt_member.to_dict().get("externalMembershipRenewal"), "an active JustGo sync must not infer a mandate"
asyncio.run(sync.sync_snapshot_to_firestore(prompt_snapshot, now=march, live_confirmed=True))
assert prompt_ref.get().to_dict()["occurrences"] == 1, "repeat syncs do not duplicate the suggestion"
prompt_ref.update({"open": False, "resolvedBy": "staff", "resolutionNote": "Reviewed"})
asyncio.run(sync.sync_snapshot_to_firestore(prompt_snapshot, now=march, live_confirmed=True))
assert prompt_ref.get().to_dict()["open"] is False, "a staff dismissal is not reopened in the same club year"
next_year = datetime.datetime(2028, 3, 1, 12, tzinfo=datetime.timezone.utc)
asyncio.run(sync.sync_snapshot_to_firestore(prompt_snapshot, now=next_year, live_confirmed=True))
assert prompt_ref.get().to_dict()["open"] is True and prompt_ref.get().to_dict()["data"]["clubYear"] == 2028
prompt_member.reference.update({"externalMembershipRenewal": {"verifiedBy": "staff"}})
asyncio.run(sync.sync_snapshot_to_firestore(prompt_snapshot, now=next_year, live_confirmed=True))
assert prompt_ref.get().to_dict()["open"] is False, "the next sync closes a verified suggestion"
inconsistent = make_person(f"{base}45", "Inconsistent", "Contact", "1980-01-02", f"inconsistent.{run}@example.test", far,
                           str(uuid.uuid4()), status="active", suspended=True, suspension="Full")
inconsistent_ref = live_members.document("Inconsistent")
inconsistent_ref.set({"source": "justgo-sandbox", "contactOnly": True, "firstName": inconsistent["firstName"],
                      "lastName": inconsistent["lastName"], "dob": inconsistent["dob"], "email": inconsistent["email"],
                      "affiliationNumber": inconsistent["number"]})
asyncio.run(sync.sync_snapshot_to_firestore({"people": [inconsistent], "problems": [], "listedIds": {inconsistent["memberId"]}}, live_confirmed=True))
assert inconsistent_ref.get().to_dict()["contactOnly"] is True and inconsistent_ref.get().to_dict()["status"] == "Suspended"
conflict = make_person(f"{base}44", "Wrong", "Distinct", "1980-01-02", f"conflict.{run}@example.test", far, str(uuid.uuid4()))
conflict_ref = live_members.document("Conflict")
conflict_ref.set({"source": "justgo-sandbox", "contactOnly": True, "firstName": "Different", "lastName": "Distinct",
                  "dob": conflict["dob"], "email": conflict["email"], "affiliationNumber": conflict["number"]})
asyncio.run(sync.sync_snapshot_to_firestore({"people": [conflict], "problems": [], "listedIds": {conflict["memberId"]}}, live_confirmed=True))
assert conflict_ref.get().to_dict()["contactOnly"] is True and "status" not in conflict_ref.get().to_dict()
conflict_review = live_db.collection("attention").document(f"justgo-identity-live-{conflict['memberId']}").get().to_dict()
assert conflict_review["open"] and conflict_review["data"]["candidates"][0]["memberId"] == "Conflict"
assert "name" in conflict_review["data"]["candidates"][0]["conflicts"]
conflict_review_ref = live_db.collection("attention").document(f"justgo-identity-live-{conflict['memberId']}")

def approve_conflict():
    review = conflict_review_ref.get().to_dict()
    candidate = review["data"]["candidates"][0]
    conflict_review_ref.update({"open": False, "data.approvedMatch": {"memberId": candidate["memberId"],
        "memberVersion": candidate["memberVersion"], "householdId": candidate["householdId"], "householdVersion": candidate["householdVersion"],
        "localIdentityVersion": candidate["localIdentityVersion"], "candidateIds": [entry["memberId"] for entry in review["data"]["candidates"]]}})

approve_conflict()
conflict_ref.update({"phone": "07700 900999"})
asyncio.run(sync.sync_snapshot_to_firestore({"people": [conflict], "problems": [], "listedIds": {conflict["memberId"]}}, live_confirmed=True))
assert conflict_ref.get().to_dict()["contactOnly"] is True and conflict_review_ref.get().to_dict()["open"] is True, \
    "a changed local record invalidates the approval"
approve_conflict()
changed_conflict = {**conflict, "email": f"changed.{run}@example.test"}
asyncio.run(sync.sync_snapshot_to_firestore({"people": [changed_conflict], "problems": [], "listedIds": {conflict["memberId"]}}, live_confirmed=True))
assert conflict_ref.get().to_dict()["contactOnly"] is True and conflict_review_ref.get().to_dict()["open"] is True, \
    "a changed JustGo identity invalidates the approval"
approve_conflict()
for _ in range(2):
    asyncio.run(sync.sync_snapshot_to_firestore({"people": [changed_conflict], "problems": [], "listedIds": {conflict["memberId"]}}, live_confirmed=True))
    assert conflict_ref.get().to_dict()["status"] == "active" and "contactOnly" not in conflict_ref.get().to_dict()
    review_state = conflict_review_ref.get().to_dict()
    assert review_state["open"] is False, "a verified, unchanged match remains approved on repeated syncs"
live_members.document("NewCandidate").set({"firstName": changed_conflict["firstName"], "lastName": changed_conflict["lastName"],
                                           "dob": changed_conflict["dob"], "email": f"other-candidate.{run}@example.test"})
asyncio.run(sync.sync_snapshot_to_firestore({"people": [changed_conflict], "problems": [], "listedIds": {conflict["memberId"]}}, live_confirmed=True))
assert conflict_review_ref.get().to_dict()["open"] is True, "a new plausible candidate invalidates the earlier approval"
live_members.document("Active").update({"contactOnly": True, "membershipAccessEndsAt": datetime.datetime(2020, 1, 1, tzinfo=datetime.timezone.utc)})
try:
    asyncio.run(sync.sync_snapshot_to_firestore({"people": [live_people[0]], "problems": [], "listedIds": {live_people[0]["memberId"]}}, live_confirmed=True))
    raise AssertionError("a revoked contact must not be reactivated automatically")
except sync.JustGoError:
    pass
assert live_members.document("Active").get().to_dict()["contactOnly"] is True
for collection in ("memberships", "settings", "attention"):
    for document in live_db.collection(collection).stream():
        document.reference.delete()

sandbox_db = gcf.Client(project=f"demo-fcc-sandbox-contacts-{run}", credentials=AnonymousCredentials())
sync.db = sandbox_db
sandbox_members = sandbox_db.collection("memberships")
existing = sandbox_members.document("existing")
existing_data = {"firstName": "Alex", "lastName": "Tester", "dob": "1988-05-05", "email": alex_email,
                 "status": "active", "renewalMethod": "website", "validUntil": datetime.datetime(2099, 3, 1, tzinfo=datetime.timezone.utc)}
existing.set(existing_data)
parent = make_person(f"{base}11", "Pat", "Parent", "1980-01-02", family_email, far, str(uuid.uuid4()))
child = make_person(f"{base}12", "Young", "Parent", "2015-02-01", "", far, str(uuid.uuid4()),
                    guardian={"firstName": "Pat", "lastName": "Parent", "email": family_email})
suspended_contact = make_person(f"{base}13", "Sam", "Suspended", "1980-01-02", f"suspended.{run}@example.test", far,
                                str(uuid.uuid4()), suspended=True, suspension="Full", status="Suspended")
contacts = {"people": [child, people[0], parent, suspended_contact], "problems": [],
            "listedIds": {child["memberId"], people[0]["memberId"], parent["memberId"], suspended_contact["memberId"]}}
for attempt in range(2):
    with patch.dict(os.environ, {"JUSTGO_SANDBOX_CONFIRMED": "true"}):
        with patch.object(sync, "firestore_database", return_value=sandbox_db), \
             patch.object(sync.JustGoClient, "from_env") as fake_client, \
             patch.object(sync, "integration_config", return_value={}), \
             patch.object(sync, "club_snapshot", return_value=contacts):
            asyncio.run(sync.run_sync(sandbox_contacts=True))
            fake_client.return_value.require_enabled.assert_called_once_with()
    assert existing.get().to_dict() == existing_data, "an existing paid record must not change"
    imported = list(sandbox_members.where("source", "==", "justgo-sandbox").stream())
    assert len(imported) == 2, "repeat imports must not duplicate records"
    assert not list(sandbox_members.where("affiliationNumber", "==", suspended_contact["number"]).stream()), \
        "a sandbox suspension requires staff review before creating a contact"
    for document in imported:
        data = document.to_dict()
        assert int(document.id[1:]) >= 9, "sandbox imports do not consume the first eight member IDs"
        assert data["contactOnly"] is True
        assert data["sandboxLastMembershipEnd"] == datetime.datetime(2099, 3, 1, tzinfo=datetime.timezone.utc)
        assert not any(key in data for key in ("status", "validUntil", "renewalMethod", "welcomeEmailDue", "justgoMemberId", "justgoSyncStatus", "justgoProfile", "checks")), data
    assert len({document.to_dict()["householdId"] for document in imported}) == 1, "a junior shares their imported guardian's household"
    assert not sandbox_db.collection("settings").document("justgoSync").get().exists, "sandbox imports do not mark the live sync healthy"
for collection in ("memberships", "households", "counters"):
    for document in sandbox_db.collection(collection).stream():
        document.reference.delete()

committee_db = gcf.Client(project=f"demo-fcc-committee-{run}", credentials=AnonymousCredentials())
sync.db = committee_db
committee_people = [make_person(f"{base}{20 + index}", f"Committee{index}", "Tester", f"1980-01-{index:02d}",
                               f"committee{index}.{run}@example.test", far, str(uuid.uuid4())) for index in range(1, 9)]
regular = make_person(f"{base}30", "Regular", "Tester", "1979-02-02", f"regular.{run}@example.test", far, str(uuid.uuid4()))
committee_snapshot = {"people": [regular, *reversed(committee_people)], "problems": [],
                      "listedIds": {person["memberId"] for person in [regular, *committee_people]}}
committee_map = {f"M{index:04d}": {"firstName": f"COMMITTEE{index}", "lastName": "tester"} for index in range(1, 9)}
try:
    asyncio.run(sync.sync_snapshot_to_firestore(committee_snapshot, sandbox_contacts=True, committee_map=committee_map, history_reviewed=False))
    raise AssertionError("mapping needs historical-reference review")
except sync.JustGoError:
    pass
try:
    asyncio.run(sync.sync_snapshot_to_firestore(committee_snapshot, sandbox_contacts=False, committee_map=committee_map, history_reviewed=True))
    raise AssertionError("mapping must not be used by the normal sync")
except sync.JustGoError:
    pass
for invalid_map in ({**committee_map, "M0001": committee_map["M0002"]}, {key: value for key, value in committee_map.items() if key != "M0008"},
                    {**committee_map, "M0001": {"firstName": "Missing", "lastName": "Person"}}):
    try:
        sync.committee_assignments(committee_people, invalid_map, datetime.date(2026, 12, 23))
        raise AssertionError("duplicate, incomplete or missing mappings must fail")
    except sync.JustGoError:
        pass
assert not list(committee_db.collection("memberships").stream()), "preflight does not create records"
ambiguous = {**committee_snapshot, "people": [*committee_snapshot["people"], {**committee_people[0], "memberId": str(uuid.uuid4()), "number": f"{base}31"}]}
try:
    asyncio.run(sync.sync_snapshot_to_firestore(ambiguous, sandbox_contacts=True, committee_map=committee_map, history_reviewed=True))
    raise AssertionError("ambiguous names must not be assigned")
except sync.JustGoError:
    pass
assert not list(committee_db.collection("memberships").stream()), "ambiguous mappings fail before writes"
partial_duplicate = {**committee_people[0], "firstName": "Another", "memberId": str(uuid.uuid4()), "number": f"{base}33",
                     "email": f"another-duplicate.{run}@example.test"}
try:
    asyncio.run(sync.sync_snapshot_to_firestore({**committee_snapshot, "people": [*committee_snapshot["people"], partial_duplicate]},
                                                sandbox_contacts=True, committee_map=committee_map, history_reviewed=True))
    raise AssertionError("a plausible committee duplicate must stop the import before writing")
except sync.JustGoError:
    pass
assert not list(committee_db.collection("memberships").stream())
same_name = {**committee_people[0], "memberId": str(uuid.uuid4()), "number": f"{base}32", "email": f"another.{run}@example.test"}
try:
    sync.committee_assignments([*committee_people, same_name], committee_map, datetime.date(2026, 12, 23))
    raise AssertionError("a repeated name requires a JustGo number")
except sync.JustGoError:
    pass
numbered_map = {**committee_map, "M0001": {**committee_map["M0001"], "number": committee_people[0]["number"]}}
assert sync.committee_assignments([*committee_people, same_name], numbered_map, datetime.date(2026, 12, 23))[committee_people[0]["memberId"]] == "M0001"
occupied = committee_db.collection("memberships").document("M0004")
occupied.set({"firstName": "Other", "lastName": "Person", "source": "website", "status": "active"})
try:
    asyncio.run(sync.sync_snapshot_to_firestore(committee_snapshot, sandbox_contacts=True, committee_map=committee_map, history_reviewed=True))
    raise AssertionError("occupied IDs must not be overwritten")
except sync.JustGoError:
    pass
assert len(list(committee_db.collection("memberships").stream())) == 1, "collisions fail before any other import"
occupied.delete()
other_record = committee_db.collection("memberships").document("M0042")
other_record.set({"firstName": committee_people[0]["firstName"], "lastName": committee_people[0]["lastName"],
                  "dob": committee_people[0]["dob"], "affiliationNumber": committee_people[0]["number"], "source": "website"})
try:
    asyncio.run(sync.sync_snapshot_to_firestore(committee_snapshot, sandbox_contacts=True, committee_map=committee_map, history_reviewed=True))
    raise AssertionError("existing member records must not be moved or duplicated")
except sync.JustGoError:
    pass
assert len(list(committee_db.collection("memberships").stream())) == 1, "existing-person conflicts fail before other imports"
other_record.delete()
for attempt in range(2):
    asyncio.run(sync.sync_snapshot_to_firestore(committee_snapshot, sandbox_contacts=True, committee_map=committee_map, history_reviewed=True))
    for index in range(1, 9):
        document = committee_db.collection("memberships").document(f"M{index:04d}").get()
        assert document.exists and document.to_dict()["firstName"] == f"Committee{index}", "the mapped person receives their requested ID"
        assert document.to_dict()["contactOnly"] is True and "status" not in document.to_dict()
    imported = list(committee_db.collection("memberships").where("affiliationNumber", "==", regular["number"]).stream())
    assert len(imported) == 1 and int(imported[0].id[1:]) >= 9, "ordinary IDs continue after the reserved range"
for collection in ("memberships", "households", "counters"):
    for document in committee_db.collection(collection).stream():
        document.reference.delete()

sync.db = gcf.Client(project="fcc-production", credentials=AnonymousCredentials())
for source_flags in ({"JUSTGO_LIVE_CONFIRMED": "false", "JUSTGO_SANDBOX_CONFIRMED": "false"},
                     {"JUSTGO_LIVE_CONFIRMED": "true", "JUSTGO_SANDBOX_CONFIRMED": "true"}):
    with patch.dict(os.environ, source_flags):
        with patch.object(sync.JustGoClient, "from_env", side_effect=AssertionError("must reject before using JustGo")):
            try:
                asyncio.run(sync.run_sync())
                raise AssertionError("the live tenant must be explicitly and unambiguously confirmed")
            except sync.JustGoError:
                pass
try:
    asyncio.run(sync.sync_snapshot_to_firestore(contacts, sandbox_contacts=True))
    raise AssertionError("sandbox import must reject non-demo projects")
except sync.JustGoError:
    pass
with patch.dict(os.environ, {"JUSTGO_SANDBOX_CONFIRMED": "false"}):
    with patch.object(sync, "firestore_database", side_effect=AssertionError("must reject before opening Firestore")):
        try:
            asyncio.run(sync.run_sync(sandbox_contacts=True))
            raise AssertionError("sandbox credentials must be explicitly confirmed")
        except sync.JustGoError:
            pass
with patch.dict(os.environ, {"JUSTGO_SANDBOX_CONFIRMED": "true"}):
    with patch.object(sync, "firestore_database", return_value=sync.db):
        with patch.object(sync.JustGoClient, "from_env", side_effect=AssertionError("must reject before using JustGo")):
            try:
                asyncio.run(sync.run_sync(sandbox_contacts=True))
                raise AssertionError("sandbox import must reject non-demo projects before reading JustGo")
            except sync.JustGoError:
                pass
sync.db = gcf.Client(project=f"demo-fcc-sync-{run}", credentials=AnonymousCredentials())

gone.delete()
bad.delete()
website.delete()
ahead.delete()
created.delete()
sync.db.collection("households").document(person["householdId"]).delete()
junior_record.reference.delete()
sync.db.collection("households").document(june["householdId"]).delete()
sync.db.collection("households").document(joiner_record.to_dict()["householdId"]).delete()
joiner_record.reference.delete()
print("JustGo sync checks passed: linking, no duplicates, website data preserved, gaps filled, credentials, unlinks, suspensions, repeatable.")
