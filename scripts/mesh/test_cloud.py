import argparse
import base64
import json
import os
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import MagicMock, patch

import azure_job
import oracle_job
from mesh import Refused

KEY = "x" * 32
ENV = "/subscriptions/" + "a" * 36 + "/resourceGroups/test/providers/Microsoft.App/managedEnvironments/mesh"
PROFILE = {"name": "Consumption", "workloadProfileType": "Consumption"}
ENVIRONMENT = {"id": ENV, "location": "centralus", "properties": {"workloadProfiles": [PROFILE]}}


@patch.dict(os.environ, AZURE_ENVIRONMENT_ID=ENV, MESH_URL="https://example.invalid", MESH_NODE_SECRET=KEY)
class Cloud(unittest.TestCase):
    def test_azure_metadata(self):
        spec = azure_job.spec(ENVIRONMENT, "marker", "job", "azure", KEY)
        cfg = spec["properties"]["configuration"]
        self.assertEqual(cfg["replicaTimeout"], 60)
        self.assertEqual(cfg["replicaRetryLimit"], 0)
        self.assertEqual(cfg["triggerType"], "Manual")
        self.assertEqual(cfg["secrets"].pop()["value"], KEY)
        self.assertNotIn(KEY, json.dumps(spec))
        container = spec["properties"]["template"]["containers"][0]
        self.assertIn("--once", container["args"])
        self.assertIn("@sha256:", container["image"])

    def test_azure_preview_read_only(self):
        with patch("azure_job.arm", return_value=ENVIRONMENT) as arm:
            azure_job.run(argparse.Namespace(execute=False, node="azure", workflow="flow"))
        arm.assert_called_once_with("GET", ENV)

    def test_azure_cleanup_after_launch_error(self):
        job = {"name": "sl-hash-" + "f" * 20, "tags": {"sl-owner": "f" * 32},
               "properties": {"provisioningState": "Succeeded"}}
        empty, active = {"value": []}, {"value": [job]}
        effects = [ENVIRONMENT, empty, {}, active, Refused("launch failed"), active, {}, empty]
        with patch("azure_job.secrets.token_hex", return_value="f" * 32), \
                patch("azure_job.arm", side_effect=effects) as arm, self.assertRaises(Refused):
            azure_job.run(argparse.Namespace(execute=True, node="azure", workflow="flow"))
        deletes = [call.args for call in arm.call_args_list if call.args[0] == "DELETE"]
        self.assertEqual(deletes, [("DELETE", ENV.split("/managedEnvironments")[0] + "/jobs/" + job["name"])])

    def test_oracle_boot(self):
        data = base64.b64decode(oracle_job.cloud_init("workflow", KEY)).decode()
        self.assertIn("runuser -u nobody", data)
        self.assertIn("timeout 50s", data)
        self.assertIn("--once", data)
        with self.assertRaises(Refused):
            oracle_job.cloud_init("id;exit", KEY)

    def test_oracle_cleanup(self):
        net = {"tenancy": "ten", "instance": "gateway", "ad": "ad"}
        mock = MagicMock()
        job = SimpleNamespace(id="temp", shape=oracle_job.SHAPE, availability_domain="ad",
            display_name="sl-test", freeform_tags={"sl-preview": "marker"})
        mock.list_instances.return_value.data = [job]
        mock.get_instance.side_effect = [SimpleNamespace(data=SimpleNamespace(lifecycle_state=s))
                                         for s in ("STOPPED", "STOPPED", "TERMINATED")]
        mock.list_boot_volume_attachments.return_value.data = [
            SimpleNamespace(instance_id="temp", boot_volume_id="disk")]
        block = MagicMock()
        block.list_boot_volumes.return_value = SimpleNamespace(has_next_page=False, data=[])
        with tempfile.TemporaryDirectory() as d, patch("oracle_job.PENDING", Path(d) / "state.json"):
            oracle_job.PENDING.write_text(json.dumps({"name": "sl-test", "marker": "marker"}))
            oracle_job.cleanup(mock, block, net, "marker", "sl-test")
            self.assertFalse(oracle_job.PENDING.exists())
        mock.terminate_instance.assert_called_once_with("temp", preserve_boot_volume=False)


if __name__ == "__main__":
    unittest.main()
