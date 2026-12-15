"""Blender wrist attachment. Select a forearm bone in Pose Mode and run this text."""
import bpy
from mathutils import Matrix
from math import radians

def attach(rig, bone_name, offset_mm=24, roll_deg=0, scale=1, watch=None):
    """Place watch toward the elbow from bone tail. +Y along forearm, +Z dorsal."""
    watch = watch or bpy.data.objects['WristMount']
    bone = rig.data.bones[bone_name]
    # Blender bone parenting uses the bone tail as its origin.
    watch.parent = rig
    watch.parent_type = 'BONE'
    watch.parent_bone = bone_name
    watch.matrix_parent_inverse = Matrix.Identity(4)
    unit = 0.001 / bpy.context.scene.unit_settings.scale_length
    watch.matrix_basis = (Matrix.Translation((0, -offset_mm*unit, 0))
                          @ Matrix.Rotation(radians(roll_deg),4,'Y')
                          @ Matrix.Rotation(radians(-90),4,'Z')
                          @ Matrix.Scale(1000*unit*scale,4))
    bpy.context.view_layer.update()
    return watch

if __name__ == '__main__':
    pose = bpy.context.active_pose_bone
    if not pose:
        raise RuntimeError('Select the forearm bone in Pose Mode first')
    attach(bpy.context.object, pose.name)
