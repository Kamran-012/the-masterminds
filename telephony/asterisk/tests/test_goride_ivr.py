import json
import tempfile
import unittest
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from telephony.asterisk.agi.goride_ivr import load_locations, normalize_nepal_phone


class GoRideIvrTests(unittest.TestCase):
    def test_normalizes_local_and_country_code_phone(self):
        self.assertEqual(normalize_nepal_phone("9800000000"), "9800000000")
        self.assertEqual(normalize_nepal_phone("+977-9800000000"), "9800000000")

    def test_rejects_non_nepal_mobile_caller_id(self):
        with self.assertRaises(ValueError):
            normalize_nepal_phone("12345")

    def test_location_directory_requires_three_digit_codes(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "locations.json"
            path.write_text(json.dumps({"101": "Traffic Chowk"}), encoding="utf-8")
            self.assertEqual(load_locations(path), {"101": "Traffic Chowk"})
            path.write_text(json.dumps({"1": "Traffic Chowk"}), encoding="utf-8")
            with self.assertRaises(ValueError):
                load_locations(path)


if __name__ == "__main__":
    unittest.main()
