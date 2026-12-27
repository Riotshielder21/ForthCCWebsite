import datetime
import unittest

from scripts.humanitix_emulator_import import amount, approved_shared_emails, choose_record, imported_address_region, imported_notes_and_consents, order_document_id, parse_record, phone_checks, same_buyer_name, shared_family_groups


def record(email="member@example.test"):
    return {"Buyer email": email, "Ticket type": "Adult membership", "New member first name": "Sam", "New member last name": "Example",
            "First name": "Sam", "Last name": "Example", "Buyer first name": "Sam", "Buyer last name": "Example", "Date of birth": "1990-01-01",
            "Order id": "EXAMPLE1", "Order date & time": "2026-11-20 5:49 pm", "Status": "complete", "Refunds": "£0.00", "Paid": "£13.50", "Price": "£27.00",
            "QR code data": '{"eventId":"aaaaaaaaaaaaaaaaaaaaaaaa","_id":"bbbbbbbbbbbbbbbbbbbbbbbb"}', "Buyer mobile": "07123456789",
            "Address street": "1 Road", "Address postcode": "EH1 1AA", "Emergency Contact Name": "Alex Example", "Emergency Contact Phone": "07123456789",
            "Emergency Contact Relationship to paddler": "Friend"}


class ImportProbeTests(unittest.TestCase):
    def test_order_ids_use_source_reference_and_distinguish_multiple_tickets(self):
        row = {**record(), "Order id": "K4QGW9TR", "Ticket no.": "1st"}
        self.assertEqual(order_document_id(row, 1), "K4QGW9TR")
        self.assertEqual(order_document_id(row, 2), "K4QGW9TR-1st")
        row["Ticket no."] = "../invalid"
        with self.assertRaisesRegex(ValueError, "ticket number"):
            order_document_id(row, 2)

    def test_shared_family_groups_require_consistent_parent_and_do_not_group_adults(self):
        parent = record("family@example.test")
        parent.update({"First name": "Pat", "New member first name": "Pat", "Buyer first name": "Pat"})
        child = record("family@example.test")
        child.update({"Ticket type": "Junior membership", "Date of birth": "2015-01-01", "Buyer first name": "Pat"})
        phones = [["+447911123456", "+447911123457"]] * 2
        families = shared_family_groups([parent, child], phones)
        self.assertEqual(families["family@example.test"]["primary"], 0)
        self.assertEqual(families["family@example.test"]["parent"], ("Pat", "Example"))
        self.assertFalse(shared_family_groups([parent, record("family@example.test")], phones))
        child["Buyer first name"] = "Different"
        self.assertFalse(shared_family_groups([parent, child], phones))

    def test_siblings_can_share_a_verified_guardian_household(self):
        first = record("parent@example.test")
        first.update({"Ticket type": "Junior membership", "Buyer first name": "Alex", "Emergency Contact Name": "Alex Example",
                      "Emergency Contact Relationship to paddler": "Mother"})
        second = {**first, "First name": "Taylor", "New member first name": "Taylor"}
        phones = [["+447911123456", "+447911123456"]] * 2
        self.assertEqual(len(shared_family_groups([first, second], phones)["parent@example.test"]["indices"]), 2)
        second["Emergency Contact Name"] = "Different Person"
        self.assertFalse(shared_family_groups([first, second], phones))

    def test_parent_named_on_junior_ticket_stays_unidentified_for_staff_review(self):
        row = record("parent@example.test")
        row.update({"Ticket type": "Junior membership", "Date of birth": "2015-01-01", "New member first name": "",
                    "New member last name": "", "Emergency Contact Name": "Other Parent", "Emergency Contact Relationship to paddler": "Mum"})
        parsed = parse_record(row, family_parent=("Sam", "Example"))
        self.assertTrue(parsed["review_identity"])
        self.assertEqual(parsed["guardian_name"], "Sam Example")

    def test_only_the_approved_shared_tickets_can_share_an_email(self):
        first = {**record("shared@example.test"), "Order id": "VC9KYGJC", "Ticket no.": "1st"}
        second = {**first, "Ticket no.": "2nd"}
        self.assertEqual(approved_shared_emails([first, second]), {"shared@example.test"})
        second["Ticket no."] = "3rd"
        self.assertEqual(approved_shared_emails([first, second]), set())

    def test_approved_nonbuyer_adult_does_not_inherit_buyers_phone(self):
        row = {**record(), "Order id": "VC9KYGJC", "Ticket no.": "2nd", "New member first name": "Shannon",
               "New member last name": "Dean", "Buyer first name": "Michael", "Buyer last name": "Brignall"}
        parsed = parse_record(row, ["+447911123456", "+447911123457"], approved_shared=True)
        self.assertEqual(parsed["phones"], [None, "+447911123457"])
        self.assertTrue(parsed["review_contact"])
        with self.assertRaisesRegex(ValueError, "names need review"):
            parse_record(row, ["+447911123456", "+447911123457"])

    def test_holds_duplicate_emails_and_preserves_paid_amount(self):
        row, selected, held = choose_record([record("shared@example.test"), record("shared@example.test"), record()])
        self.assertEqual(held, 2)
        self.assertEqual(selected["paid"], 1350)
        self.assertEqual(selected["paid_at"].utcoffset(), datetime.timedelta(0))
        self.assertEqual(row["Buyer email"], "member@example.test")

    def test_stops_on_ambiguous_buyer(self):
        row = record()
        row["Buyer first name"] = "Different"
        with self.assertRaisesRegex(ValueError, "names need review"):
            choose_record([row])

    def test_currency_does_not_round_fractions_of_pence(self):
        with self.assertRaises(ValueError):
            amount("£1.001")

    def test_junior_requires_an_identifiable_guardian(self):
        row = record()
        row.update({"Ticket type": "Junior membership", "Date of birth": "2015-01-01", "Buyer first name": "Alex",
                    "Emergency Contact Name": "Alex Example", "Emergency Contact Relationship to paddler": "Parent"})
        self.assertEqual(parse_record(row)["tier"], "junior")
        row["Emergency Contact Name"] = "Different Person"
        with self.assertRaisesRegex(ValueError, "guardian needs review"):
            parse_record(row)

    def test_approval_is_specific_to_the_order(self):
        row = record()
        row.update({"Order id": "NEXK7QET", "New member first name": "Danielle", "New member last name": "Macleod",
                    "Buyer first name": "Danielle", "Buyer last name": "Danielle"})
        self.assertEqual(parse_record(row)["first"], "Danielle")
        row["Order id"] = "OTHER"
        with self.assertRaisesRegex(ValueError, "names need review"):
            parse_record(row)
        row["Order id"] = "NEXK7QET"
        row["Buyer last name"] = "Different"
        with self.assertRaisesRegex(ValueError, "names need review"):
            parse_record(row)

    def test_adult_ticket_with_child_dob_needs_review(self):
        row = record()
        row["Date of birth"] = "2026-01-01"
        self.assertTrue(parse_record(row)["review_dob"])

    def test_reasonable_first_name_shortening_keeps_surname_required(self):
        self.assertTrue(same_buyer_name("Thomas", "Woolnough", ("Tom", "Woolnough")))
        self.assertTrue(same_buyer_name("Ashley", "Nelson", ("Ash", "Nelson")))
        self.assertTrue(same_buyer_name("Christopher", "Example", ("Chris", "Example")))
        self.assertFalse(same_buyer_name("Thomas", "Woolnough", ("Tom", "Different")))
        self.assertFalse(same_buyer_name("Timothy", "Example", ("Tim", "Example")))
        self.assertFalse(same_buyer_name("Ann", "Example", ("Andrew", "Example")))

    def test_missing_dob_needs_attention_but_bad_payment_date_stops_import(self):
        row = record()
        row["Date of birth"] = ""
        self.assertTrue(parse_record(row)["review_dob"])
        row["Date of birth"] = "1990-01-01"
        row["Order date & time"] = "bad date"
        with self.assertRaisesRegex(ValueError, "payment date"):
            parse_record(row)

    def test_confirmed_guardian_is_used_only_for_the_approved_order_and_contact(self):
        row = record()
        row.update({"Order id": "MMWP2R65", "Ticket type": "Junior membership", "Date of birth": "2011-11-04",
                    "Emergency Contact Name": "Kate Hedges", "Emergency Contact Relationship to paddler": "Parent"})
        self.assertEqual(parse_record(row)["guardian_name"], "Kate Hedges")
        row["Emergency Contact Name"] = "Different Person"
        with self.assertRaisesRegex(ValueError, "approved guardian"):
            parse_record(row)
        row["Order id"] = "OTHER"
        row["Emergency Contact Phone"] = "07911123458"
        with self.assertRaisesRegex(ValueError, "guardian needs review"):
            parse_record(row)

    def test_confirmed_free_order_requires_a_full_discount(self):
        row = record()
        row.update({"Order id": "JBMC2JLN", "Paid": "£0.00", "Discount code used": "FULL", "Discount redeemed": "£27.00"})
        self.assertEqual(parse_record(row)["paid"], 0)
        row["Discount redeemed"] = "£13.50"
        with self.assertRaisesRegex(ValueError, "paid amount"):
            parse_record(row)
        row["Discount redeemed"] = "£27.00"
        row["Order id"] = "OTHER"
        with self.assertRaisesRegex(ValueError, "paid amount"):
            parse_record(row)

    def test_confirmed_guardian_can_be_used_when_the_buyer_is_the_junior(self):
        row = record()
        row.update({"Order id": "B5BLNMWF", "Ticket type": "Junior membership", "Date of birth": "2016-06-03",
                    "New member first name": "", "New member last name": "", "Emergency Contact Name": "Laura Bell",
                    "Emergency Contact Relationship to paddler": "Mum"})
        self.assertEqual(parse_record(row)["guardian_name"], "Laura Bell")
        row["Order id"] = "OTHER"
        row["Emergency Contact Phone"] = "07911123458"
        with self.assertRaisesRegex(ValueError, "buyer.s name"):
            parse_record(row)

    def test_confirmed_unresolved_junior_is_flagged_for_identity_review(self):
        row = record()
        row.update({"Order id": "NPMP68SW", "Ticket type": "Junior membership", "Date of birth": "2014-02-25",
                    "First name": "Sally-Ann", "Last name": "Johns", "Buyer first name": "Sally-Ann", "Buyer last name": "Johns",
                    "New member first name": "", "New member last name": "", "Emergency Contact Name": "Sally-Ann Johns"})
        self.assertTrue(parse_record(row)["review_identity"])
        row["Emergency Contact Name"] = "Someone Else"
        with self.assertRaises(ValueError):
            parse_record(row)

    def test_junior_named_as_buyer_can_use_matching_parent_contact(self):
        row = record()
        row.update({"Ticket type": "Junior membership", "Date of birth": "2016-12-25", "New member first name": "",
                    "New member last name": "", "Emergency Contact Name": "Kiera Example", "Emergency Contact Relationship to paddler": "Mum",
                    "Buyer mobile": "+447911123457", "Emergency Contact Phone": "07911 123457"})
        self.assertEqual(parse_record(row)["guardian_name"], "Kiera Example")
        row["Emergency Contact Phone"] = "07911 123458"
        with self.assertRaisesRegex(ValueError, "buyer.s name"):
            parse_record(row)
        row["Emergency Contact Phone"] = "07911 123457"
        row["Emergency Contact Relationship to paddler"] = "Friend"
        with self.assertRaisesRegex(ValueError, "buyer.s name"):
            parse_record(row)

    def test_junior_with_same_name_as_parent_needs_identity_review(self):
        row = record()
        row.update({"Ticket type": "Junior membership", "Date of birth": "2014-01-31", "New member first name": "",
                    "New member last name": "", "Emergency Contact Name": "Sam Example", "Emergency Contact Relationship to paddler": "Mother"})
        self.assertTrue(parse_record(row)["review_identity"])

    def test_phone_checks_accept_valid_overseas_and_flag_invalid_numbers(self):
        row = record()
        row["Buyer mobile"] = "+4917657316791"
        row["Emergency Contact Phone"] = "NOT A PHONE"
        checked = phone_checks([row])[0]
        self.assertEqual(checked[0], "+4917657316791")
        self.assertIsNone(checked[1])
        self.assertTrue(parse_record(row, checked)["review_contact"])

    def test_bad_email_requires_staff_review(self):
        row = record()
        row["Buyer email"] = "not-an-email"
        self.assertTrue(parse_record(row)["review_email"])

    def test_junior_ticket_spelling_variant_is_recognised(self):
        row = record()
        row.update({"Ticket type": "Juniour membership", "Date of birth": "2015-01-01", "Buyer first name": "Alex",
                    "Emergency Contact Name": "Alex Example", "Emergency Contact Relationship to paddler": "Parent"})
        self.assertEqual(parse_record(row)["tier"], "junior")

    def test_provisional_guardian_with_different_phone_requires_review(self):
        row = record()
        row.update({"Order id": "2VGT8AQN", "Ticket type": "Juniour membership", "Date of birth": "", "New member first name": "",
                    "New member last name": "", "Emergency Contact Name": "Jane Fiddes", "Emergency Contact Relationship to paddler": "Mother",
                    "Emergency Contact Phone": "07911 123458"})
        parsed = parse_record(row, ["+447911123457", "+447911123458"])
        self.assertEqual(parsed["guardian_name"], "Jane Fiddes")
        self.assertTrue(parsed["guardian_unconfirmed"])
        self.assertTrue(parsed["review_contact"])
        self.assertTrue(parsed["review_dob"])

    def test_support_notes_and_explicit_historical_answers_are_preserved(self):
        row = {"Relevant medical Information that you'd like the coach to know about?": "Medical note",
               "Additional support needs for the paddler that you'd like the coach to know about?": "Support note",
               "I allow my/my child's photo to be taken": "", "I give consent for participation": "true",
               "I give consent for treatment": "false"}
        notes, answers = imported_notes_and_consents(row)
        self.assertEqual(notes, "Medical note\nAdditional support needs: Support note")
        self.assertEqual([answer["answer"] for answer in answers], ["true", "false"])

    def test_source_region_and_country_are_preserved_separately(self):
        self.assertEqual(imported_address_region({"Address state": " Midlothian ", "Address country": " GB "}), {"state": "Midlothian", "country": "GB"})
        self.assertEqual(imported_address_region({}), {"state": "", "country": ""})

    def test_free_text_consent_refusal_is_flagged_for_review(self):
        row = record()
        row["Relevant medical Information that you'd like the coach to know about?"] = "I do not give consent"
        self.assertTrue(parse_record(row)["review_consent"])


if __name__ == "__main__":
    unittest.main()