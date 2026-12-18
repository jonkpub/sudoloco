"""Run inside Blender. Example calls are at the bottom."""
import bpy
from pathlib import Path

def screen(device, filepath, start=1, loop=True):
    """Set an image or movie. Use a movie matching the scene FPS."""
    obj = bpy.data.objects['Screen_' + device]
    node = next(n for n in obj.active_material.node_tree.nodes if n.type == 'TEX_IMAGE')
    image = bpy.data.images.load(bpy.path.abspath(str(filepath)), check_existing=True)
    node.image = image
    if image.source == 'MOVIE':
        user = node.image_user
        user.frame_start = start
        user.frame_duration = image.frame_duration
        user.use_auto_refresh = True
        user.use_cyclic = loop
    return image

def clear_keys():
    for obj in bpy.data.objects:
        if obj.name.startswith('Cap_'):
            obj.animation_data_clear()
            obj.location.z = .006

def strike(code, frame, hold=1, depth=1):
    """Begin one press at frame, then release over three frames."""
    obj = bpy.data.objects['Cap_' + code]
    depth = max(0, min(1, depth))
    for offset, amount in [(0,0),(1,depth),(1+hold,depth),(4+hold,0)]:
        obj.location.z = .006 * (1-amount)
        obj.keyframe_insert(data_path='location', index=2, frame=frame+offset)

# screen('Mac', '//desktop.mp4')
# screen('Phone', '//handset.png')
# clear_keys()
# strike('KeyA', 12)
# strike('Enter', 20, hold=3)
