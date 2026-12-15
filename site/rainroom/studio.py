from probe import *
import json
sc.render.engine='CYCLES'
sc.cycles.samples=6
sc.cycles.use_denoising=False
sc.cycles.max_bounces=0
sc.cycles.transparent_max_bounces=24
sc.render.resolution_x=1600
sc.render.resolution_y=1200
sc.render.resolution_percentage=100
sc.render.fps=24
sc.frame_end=480
sc.view_settings.view_transform='Standard'
sc.world=bpy.data.worlds.new('Ivory')
sc.world.color=(1,.956,.876)
sc.render.image_settings.file_format='PNG'
sc.render.filepath='//renders/'
sc.render.film_transparent=False
def camera(name):
 c=bpy.data.cameras.new(name)
 c.sensor_fit='VERTICAL'
 c.sensor_height=24
 c.clip_start=.012
 c.clip_end=230
 o=bpy.data.objects.new(name,c);sc.collection.objects.link(o)
 return o
def place(cam,pose):
 x,y,z,p,a,l,f,t=pose
 cam.location=(x,-z,y);cam.rotation_euler=(math.pi/2+p,0,a);cam.data.lens=12/math.tan(math.radians(f/2))
cam=camera('01 • Rainroom | moving camera')
sc.camera=cam
tour=json.load(open('output/tour.json'))
place(cam,tour[0])
if __name__=='__main__':
 sc.render.resolution_percentage=65
 sc.render.filepath=os.path.abspath('output/first.png')
 bpy.ops.render.render(write_still=True)
