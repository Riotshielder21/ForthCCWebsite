"""Safely copy unmodified junior emergency contacts to their member records in the demo emulator."""

import csv
import json
import os
import sys

from google.auth.credentials import AnonymousCredentials
from google.cloud import firestore

from humanitix_emulator_import import HOST, PROJECT, phone_checks


def reconcile(path, apply=False):
    if os.environ.get("FIRESTORE_EMULATOR_HOST") != HOST or os.environ.get("GCLOUD_PROJECT") != PROJECT:
        raise RuntimeError("Refusing to run outside the isolated demo-fcc-import emulator.")
    with open(path, newline="", encoding="utf-8-sig") as source:
        rows = list(csv.DictReader(source))
    checks = phone_checks(rows)
    db = firestore.Client(project=PROJECT, credentials=AnonymousCredentials())
    orders = {document.to_dict().get("importTicketId"): document.to_dict() for document in db.collection("orders").stream()}
    result = {"updated" if apply else "would_update": 0, "already_recorded": 0, "needs_manual_review": 0}

    @firestore.transactional
    def update(transaction, member_ref, expected):
        member = member_ref.get(transaction=transaction)
        if not member.exists or member.to_dict().get("source") != "humanitix":
            return "needs_manual_review"
        data = member.to_dict()
        if data.get("emergencyContact") is not None:
            return "already_recorded" if data["emergencyContact"] == expected else "needs_manual_review"
        household_id = data.get("householdId")
        if not household_id:
            return "needs_manual_review"
        household = db.collection("households").document(household_id).get(transaction=transaction)
        if (not household.exists or member.update_time != member.create_time or household.update_time != household.create_time
                or household.to_dict().get("emergencyContact") != expected):
            return "needs_manual_review"
        if apply:
            transaction.update(member_ref, {"emergencyContact": expected})
        return "updated" if apply else "would_update"

    for row, phones in zip(rows, checks):
        if row["Ticket type"].strip().lower() not in ("junior membership", "juniour membership"):
            continue
        ticket = json.loads(row["QR code data"])
        order = orders.get(f"{ticket['eventId']}-{ticket['_id']}")
        if not order or len(order.get("membershipIds", [])) != 1:
            result["needs_manual_review"] += 1
            continue
        expected = {"name": row["Emergency Contact Name"].strip(), "phone": phones[1] or "",
                    "relationship": row["Emergency Contact Relationship to paddler"].strip()}
        outcome = update(db.transaction(), db.collection("memberships").document(order["membershipIds"][0]), expected)
        result[outcome] += 1
    print(json.dumps(result))


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3) or (len(sys.argv) == 3 and sys.argv[2] != "--apply"):
        raise SystemExit("Pass the CSV path and optionally --apply.")
    reconcile(sys.argv[1], apply=len(sys.argv) == 3)