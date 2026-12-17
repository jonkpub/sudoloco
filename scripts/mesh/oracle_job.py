#!/usr/bin/env python3
"""One temporary, outbound-only Oracle E2 Micro hash worker. Preview by default."""

import argparse
import base64
import json
import os
from pathlib import Path
import re
import secrets
import shlex
import sys
import time
import uuid

from azure_job import origin
from mesh import Refused, require, valid_id

SHAPE = "VM.Standard.E2.1.Micro"
RESERVED_GB = 50
STORE = Path.home() / ".oci/sudoloco"
PENDING = STORE / "oracle-preview.json"


def cloud_init(workflow, key):
    require(valid_id(workflow) and re.fullmatch("[!-~]{32,256}", key), "Invalid task or key.")
    source = base64.b64encode(Path(__file__).with_name("mesh.py").read_bytes()).decode()
    script = f"""#!/bin/bash
set -eu
umask 077
trap 'shutdown -h now' EXIT
shutdown -h +3
install -m 0700 -d /run/sl-preview
printf %s '{source}' | base64 -d >/run/sl-preview/mesh.py
chown -R nobody:nogroup /run/sl-preview
export MESH_URL={shlex.quote(origin())}
export MESH_NODE_SECRET={shlex.quote(key)}
timeout 50s runuser -u nobody -- python3 -I -B /run/sl-preview/mesh.py run --node oracle --workflow {workflow} --once --ledger /run/sl-preview/db
"""
    require(len(script.encode()) < 30000, "Cloud-init exceeds size limit.")
    return base64.b64encode(script.encode()).decode()


def wait(fn, seconds, message):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        result = fn()
        if result:
            return result
        time.sleep(5)
    raise Refused(message)


def principal(cfg, net):
    require(cfg["tenancy"] == net["tenancy"], "Credential and network tenancies differ.")
    return cfg["tenancy"]


def inventory(oci, cfg, net):
    tenancy = principal(cfg, net)
    options = dict(timeout=(5, 20), retry_strategy=oci.retry.NoneRetryStrategy())
    compute = oci.core.ComputeClient(cfg, **options)
    block = oci.core.BlockstorageClient(cfg, **options)
    identity = oci.identity.IdentityClient(cfg, **options)
    limits = oci.limits.LimitsClient(cfg, **options)
    network = oci.core.VirtualNetworkClient(cfg, **options)

    def live(method, **kw):
        for item in oci.pagination.list_call_get_all_results(method, **kw).data:
            if item.lifecycle_state != "TERMINATED":
                yield item

    home = [r.region_name for r in identity.list_region_subscriptions(tenancy).data if r.is_home_region]
    require(home == [cfg["region"]], "Only the home region is allowed.")
    compartments = [tenancy] + [c.id for c in live(identity.list_compartments,
        compartment_id=tenancy, compartment_id_in_subtree=True, access_level="ANY")
        if c.lifecycle_state == "ACTIVE"]
    machines = [m for c in compartments for m in live(compute.list_instances, compartment_id=c)]
    gateway = [m for m in machines if m.id == net["instance"] and m.shape == SHAPE]
    require(len(gateway) == 1 and gateway[0].availability_domain == net["ad"]
            and sum(m.shape == SHAPE for m in machines) == 1, "Expected one original Micro gateway.")
    for metric in ("standard-e2-micro-core-count", "vm-standard-e2-1-micro-count"):
        availability = limits.get_resource_availability("compute", metric, tenancy,
                                                       availability_domain=net["ad"]).data
        require(availability.available and availability.available >= 1 and availability.used == 1,
                "No remaining Micro allowance in the original availability domain.")
    ads = identity.list_availability_domains(tenancy).data
    total = sum(d.size_in_gbs for c in compartments for ad in ads
                for d in live(block.list_boot_volumes, availability_domain=ad.name, compartment_id=c))
    total += sum(d.size_in_gbs for c in compartments for d in live(block.list_volumes, compartment_id=c))
    require(total + RESERVED_GB <= 200, "Combined boot and block storage would exceed 200 GB.")
    subnet = network.get_subnet(net["subnet"]).data
    require(subnet.lifecycle_state == "AVAILABLE" and not subnet.prohibit_public_ip_on_vnic
            and subnet.vcn_id == net["vcn"] and not subnet.availability_domain,
            "Expected original regional public subnet.")
    for security_list in subnet.security_list_ids:
        require(not network.get_security_list(security_list).data.ingress_security_rules,
                "Refusing a subnet with inbound access.")
    images = compute.list_images(compartment_id=tenancy, shape=SHAPE,
        operating_system="Canonical Ubuntu", operating_system_version="24.04",
        sort_by="TIMECREATED", sort_order="DESC").data
    image = next((i for i in images if i.lifecycle_state == "AVAILABLE"
                  and i.size_in_mbs <= RESERVED_GB * 1024 and not i.compartment_id), None)
    require(image, "No matching Oracle-provided Ubuntu 24.04 image.")
    print(f"Home region confirmed. One Micro allowance available. Storage {total} + 50 <= 200 GB.")
    print("No inbound rules, SSH keys or NSGs. One ephemeral public IPv4 for outbound HTTPS.")
    return compute, block, image


def launch_config(oci, net, image, name, marker, script):
    models = oci.core.models
    return models.LaunchInstanceDetails(
        display_name=name, freeform_tags={"sl-preview": marker}, shape=SHAPE,
        availability_domain=net["ad"], compartment_id=net["tenancy"],
        source_details=models.InstanceSourceViaImageDetails(source_type="image", image_id=image.id,
            boot_volume_size_in_gbs=RESERVED_GB, boot_volume_vpus_per_gb=10),
        create_vnic_details=models.CreateVnicDetails(subnet_id=net["subnet"], assign_public_ip=True,
                                                    nsg_ids=[]),
        instance_options=models.InstanceOptions(are_legacy_imds_endpoints_disabled=True),
        metadata={"user_data": script})


def cleanup(compute, block, net, marker, name):
    # A missing launch response is ambiguous. Match only our random name AND
    # marker, never anything from the caller-supplied inventory alone.
    saved = json.loads(PENDING.read_text())
    require(saved["name"] == name and saved["marker"] == marker, "Marker mismatch.")

    def owned():
        candidates = compute.list_instances(compartment_id=net["tenancy"], display_name=name).data
        matches = [i for i in candidates if i.shape == SHAPE and i.display_name == name and i.availability_domain == net["ad"]
                   and i.freeform_tags.get("sl-preview") == marker and i.id != net["instance"]]
        require(len(matches) <= 1, "Unexpected duplicate launch.")
        return matches[0] if matches else None

    job = wait(owned, 45, "No matching temporary VM found. Retaining reconciliation marker.")
    def state():
        return compute.get_instance(job.id).data.lifecycle_state

    wait(lambda: state() not in ("PROVISIONING", "STARTING", "STOPPING"), 180,
         "VM still transitioning. Retry cleanup.")
    attachments = compute.list_boot_volume_attachments(availability_domain=net["ad"],
        compartment_id=net["tenancy"], instance_id=job.id).data
    disks = {a.boot_volume_id for a in attachments if a.instance_id == job.id}
    if "disk" in saved:
        require(saved.get("instance") == job.id, "Temporary instance mismatch.")
        disks.add(saved["disk"])
    require(len(disks) == 1, "Cannot establish temporary boot disk ownership.")
    if "disk" not in saved:
        # Retain proof across termination and a local crash before disk deletion.
        saved.update(instance=job.id, disk=next(iter(disks)))
        tmp = PENDING.with_suffix(".tmp")
        with tmp.open("w") as f:
            json.dump(saved, f)
            f.flush()
            os.fsync(f.fileno())
        tmp.replace(PENDING)
    if state() not in ("TERMINATING", "TERMINATED"):
        compute.terminate_instance(job.id, preserve_boot_volume=False)
    wait(lambda: state() == "TERMINATED", 240, "Termination not yet confirmed.")
    def gone():
        page = block.list_boot_volumes(availability_domain=net["ad"], compartment_id=net["tenancy"])
        require(not page.has_next_page, "Boot disk inventory is paginated. Verify cleanup manually.")
        return not any(d.id in disks and d.lifecycle_state != "TERMINATED" for d in page.data)
    wait(gone, 150, "Temporary boot disk cleanup not yet confirmed.")
    PENDING.unlink()
    print("Temporary VM terminated, boot disk release confirmed.")


def run(args):
    import oci
    cfg = oci.config.from_file()
    net = json.loads((Path.home() / ".oci/exit-node-network-state.json").read_text())
    principal(cfg, net)
    if args.cleanup:
        state = json.loads(PENDING.read_text())
        require(cfg["region"] == state["region"], "Region mismatch.")
        kw = dict(timeout=(5, 20), retry_strategy=oci.retry.NoneRetryStrategy())
        cleanup(oci.core.ComputeClient(cfg, **kw), oci.core.BlockstorageClient(cfg, **kw), net,
                state["marker"], state["name"])
        return
    require(not PENDING.exists(), "Unreconciled prior launch. Inspect first.")
    compute, block, image = inventory(oci, cfg, net)
    marker = secrets.token_hex(16)
    name = "sl-hash-" + marker[:16]
    script = cloud_init(args.workflow, os.environ["MESH_NODE_SECRET"] if args.execute else "x" * 32)
    launch = launch_config(oci, net, image, name, marker, script)
    if not args.execute:
        print("Preflight complete. No launch requested.")
        return

    STORE.mkdir(mode=0o700, exist_ok=True)
    with PENDING.open("x") as f:
        json.dump({"name": name, "marker": marker, "region": cfg["region"]}, f)
        f.flush()
        os.fsync(f.fileno())
    print("Temporary node", name, flush=True)
    try:
        job = compute.launch_instance(launch, opc_retry_token=str(uuid.uuid4())).data
        require(job.id != net["instance"], "Unexpected existing instance.")
        wait(lambda: compute.get_instance(job.id).data.lifecycle_state in ("STOPPED", "TERMINATED"),
             300, "Guest shutdown deadline reached.")
        print("Guest stopped. Verify the digest receipt in the coordinator.")
    finally:
        cleanup(compute, block, net, marker, name)


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workflow")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--execute", action="store_true")
    modes.add_argument("--cleanup", action="store_true")
    try:
        run(parser.parse_args())
    except Refused as e:
        sys.exit(str(e))
    except Exception as e:
        sys.exit("Oracle preflight or execution failed (" + type(e).__name__
                 + "). Inspect any pending launch before retrying.")
