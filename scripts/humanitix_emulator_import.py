"""Import clear Humanitix memberships into an isolated demo Firestore emulator."""

import collections
import csv
import datetime
import json
import os
import re
import subprocess
import sys
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo

from google.auth.credentials import AnonymousCredentials
from google.cloud import firestore


PROJECT = "demo-fcc-import"
HOST = "127.0.0.1:8080"
APPROVED_BUYERS = {"3JK3LSYN": ("ashley", "nelson", "ash", "nelson"),
                   "NEXK7QET": ("danielle", "macleod", "danielle", "danielle")}
APPROVED_GUARDIANS = {"MMWP2R65": "Kate Hedges", "B5BLNMWF": "Laura Bell"}
PROVISIONAL_GUARDIANS = {"2VGT8AQN": "Jane Fiddes"}
APPROVED_FREE_ORDERS = {"JBMC2JLN"}
REVIEW_IDENTITIES = {"NPMP68SW": ("sally-ann", "johns", "sally-ann johns")}
NAME_SHORTENINGS = {
    ("ash", "ashley"), ("ben", "benjamin"), ("dan", "daniel"), ("jim", "james"), ("liz", "elizabeth"),
    ("matt", "matthew"), ("rob", "robert"), ("sam", "samuel"), ("sam", "samantha"), ("tom", "thomas")
}
GUARDIAN_RELATIONSHIPS = {"mother", "mum", "father", "dad", "parent", "guardian", "parent/guardian"}
APPROVED_SHARED_TICKETS = {
    frozenset({("VC9KYGJC", "1st"), ("VC9KYGJC", "2nd")}),
    frozenset({("K4QGW9TR", "1st"), ("MGWMDKVN", "1st")}),
    frozenset({("X626FG4L", "1st"), ("UE8DATCS", "1st")}),
    frozenset({("RXFFGCKR", "1st"), ("RXFFGCKR", "2nd")}),
    frozenset({("XE8Q593H", "1st"), ("XE8Q593H", "2nd")}),
    frozenset({("BEKC8LHE", "1st"), ("BEKC8LHE", "2nd")}),
    frozenset({("CL8R7ELB", "1st"), ("CL8R7ELB", "2nd")})
}
APPROVED_NONBUYER_ADULTS = {("VC9KYGJC", "2nd"): ("shannon", "dean"), ("RXFFGCKR", "2nd"): ("peter", "milne")}


def same_buyer_name(first, last, buyer):
    if last.casefold() != buyer[1].casefold():
        return False
    member_first, buyer_first = first.casefold(), buyer[0].casefold()
    if member_first == buyer_first:
        return True
    shorter, longer = sorted((member_first, buyer_first), key=len)
    return (shorter, longer) in NAME_SHORTENINGS or (len(shorter) >= 4 and longer.startswith(shorter))


def comparable_phone(value):
    digits = "".join(character for character in value if character.isascii() and character.isdigit())
    if digits.startswith("0044") and len(digits) == 14:
        return "0" + digits[4:]
    if digits.startswith("44") and len(digits) == 12:
        return "0" + digits[2:]
    return digits


def amount(value):
    try:
        result = Decimal(value.strip().removeprefix("£")) * 100
        if result != result.to_integral_value() or result < 0:
            raise ValueError("Invalid monetary amount")
        return int(result)
    except InvalidOperation as error:
        raise ValueError("Invalid monetary amount") from error


def order_document_id(row, order_count):
    reference = row["Order id"].strip()
    if not re.fullmatch(r"[A-Z0-9]{6,32}", reference):
        raise ValueError("The Humanitix order ID is invalid.")
    if order_count == 1:
        return reference
    ticket = row.get("Ticket no.", "").strip()
    if not re.fullmatch(r"[1-9][0-9]*(?:st|nd|rd|th)", ticket):
        raise ValueError("The Humanitix ticket number is invalid.")
    return f"{reference}-{ticket}"


def phone_checks(rows):
    phones = [[row["Buyer mobile"], row["Emergency Contact Phone"]] for row in rows]
    result = subprocess.run(["node", "scripts/humanitix-phone-validation.mjs"], input=json.dumps(phones), text=True, capture_output=True, check=True)
    return json.loads(result.stdout)


def shared_family_groups(rows, checked_phones):
    grouped = collections.defaultdict(list)
    for index, row in enumerate(rows):
        email = row["Buyer email"].strip().lower()
        if email:
            grouped[email].append(index)
    families = {}
    for email, indices in grouped.items():
        if len(indices) < 2 or len(indices) > 20:
            continue
        types = [rows[index]["Ticket type"].strip().lower() for index in indices]
        adults = [index for index in indices if rows[index]["Ticket type"].strip().lower() == "adult membership"]
        if len(adults) > 1 or not any(kind in ("junior membership", "juniour membership") for kind in types):
            continue
        if any(kind not in ("adult membership", "junior membership", "juniour membership") for kind in types):
            continue
        buyers = {(rows[index]["Buyer first name"].strip().casefold(), rows[index]["Buyer last name"].strip().casefold()) for index in indices}
        addresses = {(rows[index]["Address street"].strip().casefold(), rows[index]["Address postcode"].strip().replace(" ", "").casefold())
                     for index in indices if rows[index]["Address street"].strip() and rows[index]["Address postcode"].strip()}
        phones = {checked_phones[index][0] for index in indices if checked_phones[index][0]}
        if len(buyers) != 1 or not all(next(iter(buyers))) or len(addresses) > 1 or len(phones) > 1:
            continue
        primary = adults[0] if adults else indices[0]
        parent = (rows[primary]["Buyer first name"].strip(), rows[primary]["Buyer last name"].strip())
        if adults:
            first = rows[primary]["New member first name"].strip() or rows[primary]["First name"].strip()
            last = rows[primary]["New member last name"].strip() or rows[primary]["Last name"].strip()
            if not same_buyer_name(first, last, parent):
                continue
        elif any(rows[index]["Emergency Contact Name"].strip().casefold() != " ".join(parent).casefold()
                 or rows[index]["Emergency Contact Relationship to paddler"].strip().casefold() not in GUARDIAN_RELATIONSHIPS for index in indices):
            continue
        families[email] = {"indices": indices, "primary": primary, "parent": parent}
    return families


def approved_shared_emails(rows):
    grouped = collections.defaultdict(list)
    for row in rows:
        email = row["Buyer email"].strip().lower()
        if email:
            grouped[email].append((row["Order id"].strip(), row["Ticket no."].strip()))
    return {email for email, tickets in grouped.items() if len(tickets) > 1 and len(set(tickets)) == len(tickets)
            and frozenset(tickets) in APPROVED_SHARED_TICKETS}


def imported_notes_and_consents(row):
    medical = row.get("Relevant medical Information that you'd like the coach to know about?", "").strip()
    support = row.get("Additional support needs for the paddler that you'd like the coach to know about?", "").strip()
    notes = "\n".join(part for part in (medical, f"Additional support needs: {support}" if support else "") if part)
    answers = [{"question": question, "answer": value.strip().lower()} for question, value in row.items()
               if isinstance(question, str) and isinstance(value, str)
               and (question.startswith("I allow my/my child's photo") or question.startswith("I give consent")
                    or question.startswith("I agree that Forth Canoe Club will keep a record"))
               and value.strip().lower() in ("true", "false")]
    return notes, answers


def imported_address_region(row):
    return {"state": row.get("Address state", "").strip(), "country": row.get("Address country", "").strip()}


def parse_record(row, phones=None, family_parent=None, approved_shared=False):
    email = row["Buyer email"].strip().lower()
    tier = {"adult membership": "adult", "junior membership": "junior", "juniour membership": "junior"}.get(row["Ticket type"].strip().lower())
    if not tier:
        raise ValueError("The ticket type needs review.")
    first = row["New member first name"].strip() or row["First name"].strip()
    last = row["New member last name"].strip() or row["Last name"].strip()
    buyer = (row["Buyer first name"].strip(), row["Buyer last name"].strip())
    same_buyer = same_buyer_name(first, last, buyer)
    approved = APPROVED_BUYERS.get(row["Order id"].strip()) == tuple(part.casefold() for part in (first, last, *buyer))
    ticket_key = (row["Order id"].strip(), row.get("Ticket no.", "").strip())
    approved_nonbuyer = approved_shared and APPROVED_NONBUYER_ADULTS.get(ticket_key) == (first.casefold(), last.casefold())
    if not first or not last or (tier == "adult" and not same_buyer and not approved and not approved_nonbuyer):
        raise ValueError("The member and buyer names need review.")
    approved_guardian = APPROVED_GUARDIANS.get(row["Order id"].strip(), "")
    provisional_guardian = PROVISIONAL_GUARDIANS.get(row["Order id"].strip(), "")
    emergency_name = row["Emergency Contact Name"].strip()
    shared_parent = tier == "junior" and family_parent and same_buyer_name(buyer[0], buyer[1], family_parent)
    review_identity = (REVIEW_IDENTITIES.get(row["Order id"].strip()) == (first.casefold(), last.casefold(), emergency_name.casefold())
                       or (shared_parent and same_buyer and not row["New member first name"].strip() and not row["New member last name"].strip())
                       or (tier == "junior" and same_buyer and not row["New member first name"].strip()
                           and not row["New member last name"].strip() and emergency_name.casefold() == f"{first} {last}".casefold()
                           and row["Emergency Contact Relationship to paddler"].strip().casefold() in GUARDIAN_RELATIONSHIPS))
    buyer_phone = comparable_phone(row["Buyer mobile"])
    emergency_phone = comparable_phone(row["Emergency Contact Phone"])
    identified_guardian = (tier == "junior" and same_buyer and emergency_name
                           and emergency_name.casefold() != f"{first} {last}".casefold()
                           and row["Emergency Contact Relationship to paddler"].strip().casefold() in GUARDIAN_RELATIONSHIPS
                           and len(buyer_phone) >= 10 and buyer_phone == emergency_phone)
    if (approved_guardian or provisional_guardian) and (approved_guardian or provisional_guardian).casefold() != emergency_name.casefold():
        raise ValueError("The approved guardian no longer matches the emergency contact.")
    if tier == "junior" and same_buyer and not row["New member first name"].strip() and not approved_guardian and not provisional_guardian and not review_identity and not identified_guardian:
        raise ValueError("The junior attendee name may be the buyer's name.")
    if tier == "junior" and f"{buyer[0]} {buyer[1]}".casefold() != emergency_name.casefold() and not approved_guardian and not provisional_guardian and not identified_guardian and not shared_parent:
        raise ValueError("The junior's buyer and emergency contact differ; the guardian needs review.")
    source_dob = row["Date of birth"].strip()
    try:
        dob = datetime.date.fromisoformat(source_dob)
    except ValueError:
        dob = None
    try:
        paid_at = datetime.datetime.strptime(row["Order date & time"].strip(), "%Y-%m-%d %I:%M %p").replace(tzinfo=ZoneInfo("Europe/London"))
    except ValueError as error:
        raise ValueError("The payment date is missing or invalid.") from error
    age = paid_at.year - dob.year - ((paid_at.month, paid_at.day) < (dob.month, dob.day)) if dob else None
    review_dob = not dob or (tier == "adult" and not 18 <= age <= 110) or (tier == "junior" and not 8 <= age < 18)
    if not datetime.date(2026, 3, 1) <= paid_at.date() < datetime.date(2027, 3, 1):
        raise ValueError("The payment date is outside the club year.")
    if row["Status"].strip().lower() != "complete" or amount(row["Refunds"]) != 0:
        raise ValueError("The payment status or refund needs review.")
    review_email = not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email)
    ticket = json.loads(row["QR code data"])
    if not all(re.fullmatch(r"[a-f0-9]{24}", ticket.get(field, "")) for field in ("eventId", "_id")):
        raise ValueError("The Humanitix ticket identifier is invalid.")
    missing_contact = any(not row[key].strip() for key in ("Buyer mobile", "Address street", "Address postcode", "Emergency Contact Name", "Emergency Contact Phone", "Emergency Contact Relationship to paddler"))
    review_contact = missing_contact or bool(provisional_guardian) or approved_nonbuyer or (phones is not None and not all(phones))
    if approved_nonbuyer and phones is not None:
        phones = [None, phones[1]]
    paid, price = amount(row["Paid"]), amount(row["Price"])
    if paid > price:
        raise ValueError("The paid amount needs review.")
    if paid == 0 and (row["Order id"].strip() not in APPROVED_FREE_ORDERS or not row.get("Discount code used", "").strip()
                      or amount(row.get("Discount redeemed", "0")) != price):
        raise ValueError("The paid amount needs review.")
    notes, _historical_consents = imported_notes_and_consents(row)
    review_consent = bool(re.search(r"\b(?:do not|don.t|do n.t|no)\s+(?:give\s+)?consent\b", notes, re.IGNORECASE))
    return {"email": email, "first": first, "last": last, "dob": source_dob, "paid_at": paid_at,
            "ticket": ticket, "paid": paid, "price": price, "tier": tier, "buyer": buyer,
            "guardian_name": approved_guardian or provisional_guardian or (" ".join(family_parent) if shared_parent else "") or (emergency_name if identified_guardian else " ".join(buyer)),
            "review_identity": review_identity, "review_dob": review_dob, "review_email": review_email, "review_contact": review_contact,
            "guardian_unconfirmed": bool(provisional_guardian), "review_consent": review_consent, "phones": phones}


def choose_record(rows):
    emails = collections.Counter(row["Buyer email"].strip().lower() for row in rows)
    held = 0
    for row in rows:
        if row["Buyer email"].strip() and emails[row["Buyer email"].strip().lower()] > 1:
            held += 1
            continue
        return row, parse_record(row), held
    raise ValueError("No unheld ticket is available.")


def run(path):
    if os.environ.get("FIRESTORE_EMULATOR_HOST") != HOST or os.environ.get("GCLOUD_PROJECT") != PROJECT:
        raise RuntimeError("Refusing to run outside the isolated demo-fcc-import emulator.")
    with open(path, newline="", encoding="utf-8-sig") as source:
        rows = list(csv.DictReader(source))
    db = firestore.Client(project=PROJECT, credentials=AnonymousCredentials())
    checked_phones = phone_checks(rows)
    emails = collections.Counter(row["Buyer email"].strip().lower() for row in rows)
    order_counts = collections.Counter(row["Order id"].strip() for row in rows)
    approved = approved_shared_emails(rows)
    families = {email: family for email, family in shared_family_groups(rows, checked_phones).items() if email in approved}
    family_emails = {row["Buyer email"].strip().lower() for row in rows if row["Buyer email"].strip().lower() in approved
                     and row["Ticket type"].strip().lower() in ("junior membership", "juniour membership")}
    if family_emails - families.keys():
        raise ValueError("An approved junior household has inconsistent buyer or contact details and needs review.")
    shared_records = {}
    for row_index, (row, phones) in enumerate(zip(rows, checked_phones)):
        address = row["Buyer email"].strip().lower()
        if address not in approved:
            continue
        family = families.get(address)
        try:
            shared_records[row_index] = parse_record(row, phones, family["parent"] if family else None, approved_shared=True)
        except ValueError as error:
            print(json.dumps({"imported": 0, "issue": str(error), "member": f"{row['First name'].strip()} {row['Last name'].strip()}",
                              "order": row["Order id"].strip()}))
            return
    held = sum(bool(row["Buyer email"].strip()) and emails[row["Buyer email"].strip().lower()] > 1
               and row["Buyer email"].strip().lower() not in approved for row in rows)
    imported = 0
    reviews = []
    household_ids = {}
    for row_index, (row, phones) in enumerate(zip(rows, checked_phones)):
        address = row["Buyer email"].strip().lower()
        family = families.get(address)
        if address and emails[address] > 1 and address not in approved:
            continue
        try:
            record = shared_records[row_index] if address in approved else parse_record(row, phones)
        except ValueError as error:
            print(json.dumps({"imported": imported, "shared_email_rows_held": held, "records_for_review": reviews, "issue": str(error),
                              "member": f"{row['First name'].strip()} {row['Last name'].strip()}", "order": row["Order id"].strip()}))
            return
        household_id = household_ids.get(address) if family else None
        primary_index = family["primary"] if family else row_index
        primary_record = shared_records[primary_index] if family else record
        import_record(db, row, record, imported, household_id=household_id, household_row=rows[primary_index],
                      household_record=primary_record, family=bool(family), order_count=order_counts[row["Order id"].strip()])
        if family and not household_id:
            household_ids[address] = f"H{imported + 1:05d}"
        if record["review_identity"] or record["review_dob"] or record["review_email"] or record["review_contact"]:
            reasons = [reason for condition, reason in ((record["review_identity"], "Identity"), (record["review_dob"], "Date of birth"),
                       (record["review_email"], "Email"), (record["review_contact"], "Contact details")) if condition]
            reviews.append({"order": row["Order id"].strip(), "reason": ", ".join(reasons) + " need staff confirmation."})
        if record["review_consent"]:
            reviews.append({"order": row["Order id"].strip(), "reason": "Historical consent refusal needs staff review."})
        imported += 1
    print(json.dumps({"imported": imported, "shared_email_rows_held": held, "records_for_review": reviews, "issue": None}))


def import_record(db, row, record, index, *, household_id=None, household_row=None, household_record=None, family=False, order_count=1):
    external_id = f"{record['ticket']['eventId']}-{record['ticket']['_id']}"
    order_ref = db.collection("orders").document(order_document_id(row, order_count))
    member_ref = db.collection("memberships").document(f"M{index + 9:04d}")
    household_ref = db.collection("households").document(household_id or f"H{index + 1:05d}")
    term_ref = db.collection("membershipTerms").document(f"{member_ref.id}_2026")
    existing_ticket = db.collection("orders").where(filter=firestore.FieldFilter("importTicketId", "==", external_id)).limit(1).get()
    if existing_ticket or any(ref.get().exists for ref in (order_ref, member_ref, term_ref)) or (not household_id and household_ref.get().exists):
        raise RuntimeError("Demo IDs or source ticket already exist; refusing to overwrite.")
    if household_id and not household_ref.get().exists:
        raise RuntimeError("The previously imported family household is missing.")
    at = record["paid_at"]
    end = datetime.datetime(2027, 3, 1, tzinfo=datetime.timezone.utc)
    emergency = {"name": row["Emergency Contact Name"].strip(), "phone": record["phones"][1] or "",
                 "relationship": row["Emergency Contact Relationship to paddler"].strip()}
    tier = record["tier"]
    is_free = record["paid"] == 0
    notes, historical_consents = imported_notes_and_consents(row)
    source_address = imported_address_region(row)
    review_identity = record["review_identity"]
    review_dob = record["review_dob"]
    review_email = record["review_email"]
    review_contact = record["review_contact"]
    blocks_access = review_identity or review_dob or review_email or record["guardian_unconfirmed"]
    needs_review = blocks_access or review_contact
    item = {"id": f"membership-{tier}", "lineId": "membership", "name": f"Club Membership - {tier.title()}", "category": "MEMBERSHIP",
            "type": "annual-oneoff", "membershipTier": tier, "clubYear": 2026, "pricePence": record["price"]}
    batch = db.batch()
    if not household_id:
        contact_row = household_row or row
        contact_record = household_record or record
        contact_emergency = {"name": contact_row["Emergency Contact Name"].strip(), "phone": contact_record["phones"][1] or "",
                             "relationship": contact_row["Emergency Contact Relationship to paddler"].strip()}
        contact_tier = contact_record["tier"]
        contact_at = contact_record["paid_at"]
        batch.create(household_ref, {"contactName": contact_record["guardian_name"] if contact_tier == "junior" else f"{contact_record['first']} {contact_record['last']}",
                                     "contactRelationship": contact_emergency["relationship"] if contact_tier == "junior" else "Parent/Guardian" if family else "Member",
                                     "email": "" if contact_record["review_email"] else contact_record["email"], "phone": contact_record["phones"][0] or "",
                                     "address": ", ".join(filter(None, (contact_row["Address street"].strip(), contact_row["Address suburb"].strip()))),
                                     "postcode": contact_row["Address postcode"].strip(), "emergencyContact": contact_emergency,
                                     "createdAt": contact_at, "updatedAt": contact_at})
    batch.create(member_ref, {"firstName": "" if review_identity else record["first"], "lastName": "" if review_identity else record["last"],
                              "searchName": "" if review_identity else f"{record['first']} {record['last']}".lower(),
                              "dob": "" if review_identity or review_dob else record["dob"], "householdId": household_ref.id,
                              "status": "pending-review" if blocks_access else "active", "membershipTier": tier, "clubYears": [2026],
                              "validUntil": end, "source": "humanitix", "schemaVersion": 4, "createdAt": at, "updatedAt": at,
                              "medical": notes, "welcomeEmailDue": False,
                              **({"humanitixSourceAddress": source_address} if any(source_address.values()) else {}),
                              **({"emergencyContact": emergency} if tier == "junior" else {}),
                              **({"historicalConsents": {"source": "humanitix", "recordedAt": at, "answers": historical_consents}} if historical_consents else {}),
                              **({"contactOnly": True} if blocks_access else {}),
                              **({"importReview": {"identityUnconfirmed": review_identity, "dateOfBirthUnconfirmed": review_dob, "emailUnconfirmed": review_email,
                                  "contactUnconfirmed": review_contact, "guardianUnconfirmed": record["guardian_unconfirmed"],
                                  "attentionId": f"membership-import-{external_id}",
                                  **({"sourceDateOfBirth": record["dob"]} if review_identity or review_dob else {}),
                                  **({"sourceAge": row["Age"].strip()[:80]} if review_dob and row.get("Age", "").strip() else {}),
                                  **({"sourceEmail": record["email"]} if review_email else {}),
                                  **({"sourceEmergencyPhone": row["Emergency Contact Phone"].strip()} if not record["phones"][1] else {}),
                                  **({"sourceBuyerPhone": row["Buyer mobile"].strip()} if not record["phones"][0] else {})}} if needs_review else {}),
                              **({"basketMembershipRenewal": {"verifiedAt": datetime.datetime.now(datetime.timezone.utc), "verifiedBy": "local-test-user"}} if is_free else {})})
    batch.create(term_ref, {"membershipId": member_ref.id, "clubYear": 2026, "tier": tier, "source": "humanitix", "start": at, "end": end,
                            "orderRef": order_ref.id, "updatedAt": at})
    batch.create(order_ref, {"schemaVersion": 2, "email": "" if review_email else record["email"], "status": "paid", "createdAt": at, "paidAt": at,
                             "items": [item], "people": [{"membershipId": member_ref.id, "householdId": household_ref.id, "lineIds": ["membership"]}],
                             "membershipIds": [member_ref.id], "totalPence": record["paid"], "subtotalPence": record["price"],
                             "discountPence": record["price"] - record["paid"], "discountCode": row.get("Discount code used", "").strip(), "paymentMethod": "credit",
                             "payment": {"method": "complimentary" if is_free else "other", "amountPence": record["paid"], "receivedAt": at, "reference": row["Order id"].strip(),
                                         "note": "Humanitix 100% discount; imported for local testing." if is_free else "Humanitix card payment; imported for local testing."},
                             "fulfilment": {"recordsWritten": True, "emailSent": False}, "importSource": "humanitix", "importTicketId": external_id})
    if needs_review:
        now = datetime.datetime.now(datetime.timezone.utc)
        attention = db.collection("attention").document(f"membership-import-{external_id}")
        concerns = ", ".join(label for condition, label in ((review_identity, "identity"), (review_dob, "date of birth"), (review_email, "email"), (review_contact, "contact details")) if condition)
        detail = f"Confirm {concerns} for {member_ref.id}." + ("" if blocks_access else " Ask the member to update their contact details.")
        batch.create(attention, {"kind": "membership-import", "key": external_id, "title": "Imported membership details need review",
                                 "detail": detail,
                                 "orderRef": order_ref.id, "subscriptionId": "", "email": "" if review_email else record["email"],
                                 "data": {"memberId": member_ref.id, "requiresIdentity": blocks_access, "requiresGuardian": record["guardian_unconfirmed"]},
                                 "open": True, "createdAt": now, "lastSeenAt": now, "occurrences": 1,
                                 "resolvedAt": None, "resolvedBy": "", "resolutionNote": ""})
    if record["review_consent"]:
        now = datetime.datetime.now(datetime.timezone.utc)
        attention = db.collection("attention").document(f"membership-import-consent-{external_id}")
        batch.create(attention, {"kind": "membership-import-consent", "key": external_id, "title": "Imported consent needs review",
                                 "detail": f"Review the historical consent refusal in the source notes for {member_ref.id} and confirm the member's wishes.",
                                 "orderRef": order_ref.id, "subscriptionId": "", "email": "" if review_email else record["email"],
                                 "data": {"memberId": member_ref.id}, "open": True, "createdAt": now, "lastSeenAt": now, "occurrences": 1,
                                 "resolvedAt": None, "resolvedBy": "", "resolutionNote": ""})
    batch.set(db.collection("counters").document("memberships"), {"next": index + 10})
    batch.set(db.collection("counters").document("households"), {"next": index + 2})
    batch.commit()
    member = member_ref.get().to_dict()
    term = term_ref.get().to_dict()
    order = order_ref.get().to_dict()
    assert member["householdId"] == household_ref.id and member["validUntil"] == end
    assert term["orderRef"] == order_ref.id and term["membershipId"] == member_ref.id
    assert order["payment"]["amountPence"] == record["paid"] and order["membershipIds"] == [member_ref.id]


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Pass the CSV path.")
    try:
        run(sys.argv[1])
    except (ValueError, RuntimeError) as error:
        raise SystemExit(str(error)) from error