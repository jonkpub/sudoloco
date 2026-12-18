import hashlib
import unittest

from grokbot import NODES, validate


class BotBridge(unittest.TestCase):
    def setUp(self):
        self.challenge = "ab" * 16
        self.answer = {
            "challengeSha256": hashlib.sha256(self.challenge.encode()).hexdigest(),
            "tasks": [{"node": n, "title": "Verify digest",
                       "dependsOn": [] if n == "edge" else ["edge"]} for n in NODES],
        }

    def test_local_authority(self):
        result = validate(self.challenge, self.answer)
        self.assertEqual([t["approval"] for t in result["tasks"]], [False, True, True])
        self.assertTrue(all(t["input"] == self.challenge for t in result["tasks"]))

    def test_other_challenge(self):
        with self.assertRaises(ValueError):
            validate("cd" * 16, self.answer)

    def test_wrong_dependency(self):
        self.answer["tasks"][2]["dependsOn"] = ["edge2"]
        with self.assertRaises(ValueError):
            validate(self.challenge, self.answer)

    def test_bot_cannot_grant_approval(self):
        self.answer["tasks"][1]["approval"] = False
        with self.assertRaises(ValueError):
            validate(self.challenge, self.answer)
