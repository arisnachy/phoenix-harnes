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
    def test_more_passes_cannot_mask_lost_contract(self):
        cases = [("private query", ""), ("second", ""), ("third", "")]
        result = learning.compare_contracts(cases, [True, False, False], [False, True, True])
        self.assertEqual(result["candidateContractPass"], 2)
        self.assertFalse(result["contractRetentionPassed"])
        self.assertEqual(len(result["contractRegressions"]), 1)
        self.assertEqual(len(result["contractGains"]), 2)
        self.assertNotIn("private query", json.dumps(result))
        self.assertTrue(learning.compare_contracts(cases, [True] * 3, [True] * 3)["contractRetentionPassed"])

    def test_incomplete_evidence(self):
        for before, after in [([], []), ([True], []), ([None], [True])]:
            with self.assertRaises(ValueError):
                learning.compare_contracts([("one", "")], before, after)

    def test_real_curriculum_grouped_and_audited(self):
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder) / "pilot"
            learning.academy(out)
            manifest = learning.json.loads((out / "manifest.json").read_text(encoding="utf8"))
            self.assertEqual(manifest["state"], "compiled-only")
            used = set()
            for part in ("train", "validation", "eval"):
                rows, keys = learning.read_examples(out / (part + ".jsonl"))
                self.assertEqual(manifest[part], len(rows))
                self.assertTrue(used.isdisjoint(keys))
                used.update(keys)
                for _, completion in rows:
                    fields = learning.contract_fields(completion)
                    if fields:
                        self.assertEqual(manifest["contracts"][fields[0]]["split"], part)

    def test_incremental_lineage_rejects_weight_changes_and_holdout_leaks(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            adapter = root / "candidate"
            adapter.mkdir()
            (root / "config.json").write_text("{}")
            weights = root / "model.safetensors"
            weights.write_bytes(b"base")
            base = learning.checkpoint_digest(root)
            config = adapter / "adapter_config.json"
            config.write_text("{}")
            delta = adapter / "adapter_model.safetensors"
            delta.write_bytes(b"delta")
            learning.write_json(adapter / "phoenix-lineage.json", {
                "base": base, "training": ["a"], "evaluation": ["b"],
                "weights": learning.file_digest(delta), "config": learning.file_digest(config)})
            lineage = adapter / "phoenix-lineage.json"
            original = json.loads(lineage.read_text())
            learning.write_json(lineage, dict(original, contractRetentionPassed=False))
            with self.assertRaisesRegex(ValueError, "lost previously"):
                learning.checked_parent(adapter, base, {"c"}, {"d"})
            learning.write_json(lineage, original)
            self.assertEqual(learning.checked_parent(adapter, base, {"c"}, {"d"}),
                             ({"a", "c"}, {"b", "d"}))
            with self.assertRaises(ValueError):
                learning.checked_parent(adapter, base, {"b"}, {"c"})
            weights.write_bytes(b"next")
            with self.assertRaises(ValueError):
                learning.checked_parent(adapter, learning.checkpoint_digest(root), {"c"}, {"d"})
            delta.write_bytes(b"other")
            with self.assertRaises(ValueError):
                learning.checked_parent(adapter, base, {"c"}, {"d"})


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

    def test_contract_scoring_is_exact_and_rejects_missing_fields(self):
        expected = '{"tool":"read","required":["path"],"arguments":["path","limit"]}'
        good = 'result: {"tool":"read","required":["path"],"arguments":["limit","path"]}'
        wrong = '{"tool":"read","required":[],"arguments":["path","limit"]}'
        self.assertEqual(learning.contract_fields(expected), learning.contract_fields(good))
        self.assertNotEqual(learning.contract_fields(expected), learning.contract_fields(wrong))
        self.assertIsNone(learning.contract_fields('{"tool":"read"}'))
        self.assertEqual(len(learning.contract_cases([("a", expected), ("b", "plain")], 8)), 1)

    def test_history_replaces_run_and_keeps_32(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "history.json"
            for index in range(34):
                learning.update_history(path, {"runId": str(index), "step": 0})
            learning.update_history(path, {"runId": "33", "step": 2})
            rows = json.loads(path.read_text())
            self.assertEqual(len(rows), 32)
            self.assertEqual(rows[0], {"runId": "33", "step": 2})
            self.assertEqual(len({row["runId"] for row in rows}), 32)

    def test_adapter_promotion_requires_real_improvement(self):
        adapter_spec = importlib.util.spec_from_file_location(
            "adapter", Path(__file__).with_name("phoenix-local-adapter.py"))
        adapter = importlib.util.module_from_spec(adapter_spec)
        adapter_spec.loader.exec_module(adapter)
        base = {"cases": 8, "passed": 4, "seconds": 20}
        self.assertTrue(adapter.eligible(base, {"cases": 8, "passed": 6, "seconds": 25}))
        self.assertFalse(adapter.eligible(base, {"cases": 8, "passed": 4, "seconds": 10}))
        self.assertFalse(adapter.eligible(base, {"cases": 8, "passed": 8, "seconds": 35}))
        self.assertFalse(adapter.eligible(base, {"cases": 7, "passed": 7, "seconds": 15}))

    def test_status_write_is_valid_json(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "status.json"
            learning.write_json(path, {"state": "running", "step": 0})
            learning.write_json(path, {"state": "completed", "step": 1})
            self.assertEqual(json.loads(path.read_text())["step"], 1)


class SchedulePins(unittest.TestCase):
    def test_changed_data_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "data.jsonl"
            path.write_text(json.dumps(dict(prompt="a", completion="b")))
            digest = learning.file_digest(path)
            self.assertEqual(learning.read_examples(path, digest)[0], [("a", "b")])
            path.write_text(json.dumps(dict(prompt="a", completion="c")))
            with self.assertRaisesRegex(ValueError, "changed since review"):
                learning.read_examples(path, digest)


if __name__ == "__main__":
    unittest.main()
