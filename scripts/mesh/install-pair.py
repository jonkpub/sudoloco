from pathlib import Path
import plistlib,sys,shutil,subprocess,json
host=json.loads(subprocess.check_output(['tailscale','status','--json']))['Self']['DNSName'].rstrip('.')+':8447'
dest=Path.home()/'.local/share/sudoloco/pair-machine.py'
dest.parent.mkdir(parents=True,exist_ok=True)
base=Path(__file__).resolve().parent
mesh=base.parents[1]/'worker/mesh'
site=base.parents[1]/'site'
subprocess.run([str(site/'node_modules/.bin/esbuild'),'--bundle','--platform=node',
                '--outfile='+str(dest.with_name('invite-qr.cjs'))],cwd=site,
               input="require('qrcode').toDataURL(require('node:fs').readFileSync(0,'utf8'),{width:512,margin:4}).then(s=>process.stdout.write(s))",text=True,check=True)
shutil.copyfile(base/'pair-machine.py',dest)
(dest.parent/'src').mkdir(exist_ok=True)
shutil.copyfile(mesh/'submit-agent.mjs',dest.parent/'submit-agent.mjs')
for module in ('agents','graph','crypto'):
 f='src/'+module+'.mjs'
 shutil.copyfile(mesh/f,dest.parent/f)
name='dev.sudoloco.pair-machine'
(Path.home()/'Library/LaunchAgents'/(name+'.plist')).write_bytes(plistlib.dumps(dict(Label=name,ProgramArguments=[sys.executable,'-I',str(dest),host,shutil.which('node')],RunAtLoad=True,KeepAlive=True)))
