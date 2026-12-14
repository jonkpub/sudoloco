"""SOMA to Three.js. Copy into docs/examples/export.py at REV, run with uv run --frozen.

Adapted from NVIDIA MotionBricks docs/examples/generate_once.py (Apache-2.0).
Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
Changes: shared engine, vault conditioning, batch FK and compact world-space export.
"""
import gzip
import json
from pathlib import Path

import numpy as np

REV = "54fc563aeaaf819a753d72cc9fdc6713989cdd43"
RUN = "locomotion/bs_1d_linear/run_loop_180_R_003__A326"
JUMP = "jump/jump_over_obstacle_no_hand_0_75m_R_103__A416"


def joint_map(names):
    joints = {name: i for i, name in enumerate(names)}
    joints.update({s[:1].lower()+s[1:]: i for i, s in enumerate(names)})
    for side in ["left", "right"]:
        for label, source in {"Hip": "Leg", "Knee": "Shin", "Ankle": "Foot",
                              "Toe": "ToeBase", "Elbow": "ForeArm", "Wrist": "Hand"}.items():
            joints[side+label] = joints[side+source]
    joints.update(root=joints["Hips"], neck=joints["Neck1"], spine=joints["Spine1"])
    return joints


def canonical(xyz):
    """Rotate Z-up runtime positions onto a right-handed Three.js travelling frame."""
    xyz = np.asarray(xyz, dtype=np.float64)
    origin = xyz[0, 0].copy()
    origin[2] = 0
    delta = xyz[-1, 0, :2] - origin[:2]
    distance = np.linalg.norm(delta)
    if not np.isfinite(xyz).all() or distance < .1:
        raise ValueError("Missing or stationary motion")
    x, y = delta / distance
    basis = np.array([[y, -x, 0], [0, 0, 1], [-x, -y, 0]])
    return (xyz - origin) @ basis.T


def store(data, key, xyz, source, kind, **info):
    pts = canonical(xyz)
    n = len(pts)
    duration = (n-1) / data["fps"]
    distance = -pts[-1, 0, 2]
    data["clips"][key] = pts.reshape(n, -1).round(3).tolist()
    data["meta"][key] = dict(source=source+".bvh", kind=kind, frames=n,
        duration=round(duration, 5), distance=round(distance, 4),
        speed=round(distance / duration, 4), apex=int(pts[:, 0, 1].argmax()), **info)
    print(f"{key}: {kind}, {n} frames, {distance:.2f} m", flush=True)


def pack(data):
    body = json.dumps(data, allow_nan=False, separators=(",", ":")).encode()
    result = gzip.compress(body, compresslevel=9, mtime=0)
    if len(result) >= 370000:
        raise ValueError(f"Too large for transport: {len(result)} bytes")
    return result


def main():
    import warp as wp
    from _rig import ASSETS, WALK, load_rig, sample_window
    from motionbricks.io.bvh import load_bvh
    from motionbricks.model.contract import MODEL_POSES_PER_TOKEN as token, MODEL_SAMPLE_RATE as fps
    from motionbricks.model.config import MotionBricksInferenceConfig
    from motionbricks.utils.pose_utils import compute_world_poses

    wp.init()
    wp.set_device("cuda:0")
    rig = load_rig("soma")
    sk = rig.skeleton
    names = list(sk.joint_names)
    data = dict(fps=fps, names=names, parents=sk.parent_indices.numpy().tolist(),
                joints=joint_map(names), clips={}, meta={}, units="m", up="+Y", forward="-Z",
                attribution="NVIDIA MotionBricks SOMA, CC BY 4.0. Resampled, generated and transformed.",
                url="https://github.com/NVlabs/motionbricks/tree/"+REV, license="https://creativecommons.org/licenses/by/4.0/")
    with rig.engine as engine, wp.ScopedStream(engine.stream):
        context = engine.create_input(sk)
        target = engine.create_input(sk)
        output = engine.create_output(sk)

        def world(poses):
            transforms = wp.empty_like(poses)
            compute_world_poses(poses, sk.parent_indices, transforms, stream=engine.stream)
            engine.synchronize()
            return transforms.numpy()[:, :, :3].copy()

        def generate(key, source, begin, targets, config=None):
            if targets[-1] + (token-1)/fps > rig.clip.duration:
                raise ValueError("Target would extend past clip")
            a, b = wp.empty_like(context.poses), wp.empty_like(target.poses)
            sample_window(rig, begin - (token-1)/fps, a)
            pieces = []
            for at in targets:
                sample_window(rig, at, b)
                context.update_from_poses(a, stream=engine.stream)
                target.update_from_poses(b, stream=engine.stream)
                engine.generate_animation(context, target, output, config=config)
                engine.synchronize()
                n = output.num_frames
                if n < token:
                    raise ValueError("Empty generation")
                # Corrected segments share their endpoint. Keep it once.
                positions = world(output.poses[:n])
                pieces.append(positions[1:] if pieces else positions)
                a = wp.clone(output.poses[n-token:n])
            store(data, key, np.concatenate(pieces), source, "generated",
                  contextEnd=begin, targets=targets, segments=[len(p) for p in pieces])

        generate("walk", WALK, 1., [1.8, 3.4])
        rig.clip = load_bvh(str(ASSETS / "soma" / (RUN+".bvh")), sk)
        generate("run", RUN, .16, [1.31])
        rig.clip = load_bvh(str(ASSETS / "soma" / (JUMP+".bvh")), sk)
        # The supplied vault peaks at 2.108 s. Six tokens produce 18 poses,
        # so 17 intervals reach the peak, then 17 more reach the landing.
        generate("vault", JUMP, 2.1-17/fps, [2.1, 2.1+17/fps],
                 MotionBricksInferenceConfig(allowed_token_counts=(6,)))
        sampled = wp.empty((40, sk.num_joints), dtype=wp.transform, device=sk.device)
        for i in range(40):
            rig.clip.sample(1.5+i/fps, sampled[i], root_offset=rig.model_to_runtime, stream=engine.stream)
        store(data, "jump", world(sampled), JUMP, "reference", start=1.5)
    encoded = pack(data)
    Path("/tmp/poses.json.gz").write_bytes(encoded)
    print("SOMA export complete:", len(encoded), "gzip bytes", flush=True)


if __name__ == "__main__":
    main()
