"""In Pose Mode select the pelvis on a seated character, then run this text."""
import bpy
from mathutils import Matrix
from math import radians

def seat_character(rig,pelvis,scale=1.0,yaw=0.0,hip_height=None,anchor=None):
    """Parent the armature once. The pelvis pivot is the head of the selected bone."""
    anchor=anchor or bpy.data.objects['SeatAnchor']
    if rig.type!='ARMATURE' or pelvis not in rig.pose.bones:
        raise ValueError('Choose an armature and its pelvis bone')
    if rig.parent and rig.parent!=anchor:
        raise ValueError('Use the top-level character control for a rig with an existing parent')
    bpy.context.view_layer.update()
    world=rig.matrix_world.copy()
    # Preserve the current pose and facing. Allow an explicit turn about world up.
    hip=world@rig.pose.bones[pelvis].head
    target=anchor.matrix_world.copy()
    if hip_height is not None:
        target.translation=bpy.data.objects['SeatSurface'].matrix_world@Matrix.Translation((0,0,hip_height)).translation
    dest=(Matrix.Translation(target.translation) @ Matrix.Rotation(radians(yaw),4,'Z')
          @ Matrix.Scale(scale,4) @ Matrix.Translation(-hip) @ world)
    rig.parent=anchor
    rig.matrix_parent_inverse=Matrix.Identity(4)
    rig.matrix_basis=anchor.matrix_world.inverted()@dest
    bpy.context.view_layer.update()
    return rig

if __name__=='__main__':
    bone=bpy.context.active_pose_bone
    if not bone:raise RuntimeError('Select the pelvis bone in Pose Mode')
    seat_character(bpy.context.object,bone.name)
