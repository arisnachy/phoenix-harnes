"""Offline regression tests for the public Academy data boundary."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
import json

spec = importlib.util.spec_from_file_location(
    "learning", Path(__file__).with_name("phoenix-local-learning.py"))
learning = importlib.util.module_from_spec(spec)
spec.loader.exec_module(learning)


class AcademyTests(unittest.TestCase):
    def test_extracts_real_schema_and_rejects_duplicate_tool(self):
        body = "### \x60read\x60\nRead a file.\n\n\x60\x60\x60json\n" \
               '{"type":"object","properties":{"path":{}},"required":["path"]}\n' \
               "\x60\x60\x60\n"
        rows = learning.catalog_examples(body + body)
        self.assertEqual(len(rows), 1)
        self.assertIn('"required": ["path"]', rows[0]["completion"])
        self.assertIn("not a successful tool receipt", rows[0]["completion"])

    def test_dataset_rejects_extra_fields_and_duplicate_prompts(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "rows.jsonl"
            row = {"prompt": "a", "completion": "b"}
            path.write_text(json.dumps({**row, "session": "private"}))
            with self.assertRaises(ValueError):
                learning.read_examples(path)
            path.write_text(json.dumps(row) + "\n" + json.dumps(row))
            with self.assertRaises(ValueError):
                learning.read_examples(path)

    def test_status_write_is_valid_json(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "status.json"
            learning.write_json(path, {"state": "running", "step": 0})
            learning.write_json(path, {"state": "completed", "step": 1})
            self.assertEqual(json.loads(path.read_text())["step"], 1)


if __name__ == "__main__":
    unittest.main()
