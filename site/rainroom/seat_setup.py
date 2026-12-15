import bpy,os
def prepare_seat(ob):
 for n in ['Desk chair','SeatLift','ChairSwivel','SeatAnchor','SeatSurface']:
  p=ob[n];p.empty_display_type='CIRCLE';p.empty_display_size={'Desk chair':.58,'SeatLift':.2,'ChairSwivel':.41,'SeatAnchor':.105,'SeatSurface':.07}[n]
  p.show_name=True;p.show_in_front=True
 lift=ob['SeatLift'];lift.lock_location=(True,True,False)
 c=lift.constraints.new('LIMIT_LOCATION');c.owner_space='LOCAL';c.use_min_z=True;c.use_max_z=True;c.min_z=.518;c.max_z=.606;c.use_transform_limit=True
 ob['ChairSwivel'].rotation_mode='XYZ';ob['ChairSwivel'].lock_rotation=(True,True,False)
 ob['SeatAnchor']['Purpose']='Pelvis attachment, facing +Y in Blender'
 ob['SeatSurface']['Purpose']='Cushion top'
 bpy.data.texts.load(os.path.abspath('deliverables/Chair/seat_character.py'),internal=True)
