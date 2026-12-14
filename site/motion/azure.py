"""Run the public SOMA batch with a one-execution override, never update the saved job."""
import argparse, base64, gzip, hashlib, json, math, os, re, subprocess, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
CACHE = HERE.parent/'target'/'motion'
PIN = '54fc563aeaaf819a753d72cc9fdc6713989cdd43'
GROUP, JOB = 'rg-motionbricks-westus', 'motionbricks'
API = 'https://management.azure.com/subscriptions/{subscriptionId}/resourceGroups/'+GROUP+'/providers/Microsoft.App/jobs/'+JOB+'/start?api-version=2025-07-01'
EXTRA = ['assets/motions/soma/locomotion/bs_1d_linear/run_loop_180_R_003__A326.bvh',
         'assets/motions/soma/jump/jump_over_obstacle_no_hand_0_75m_R_103__A416.bvh']

def az(*args):
    return json.loads(subprocess.check_output(['az', *args,'--only-show-errors','-o','json']))

def job(*args):
    return az('containerapp','job',*args,'-g',GROUP,'-n',JOB)

def script(root,cert):
    # Only public example code, bundled NVIDIA clips and a public certificate
    # enter this execution. No service credentials or application inputs.
    src=(root/'run.sh').read_text()
    if ('rev='+PIN) not in src or src.count(' soma) assets=(')!=1:
        raise ValueError('Verify upstream launcher revision and asset list')
    src=src.split('echo "Generating motion"')[0].replace(' soma) assets=(',' soma) assets=('+' '.join(EXTRA)+' ')
    payload=base64.b64encode(gzip.compress((HERE/'export.py').read_bytes())).decode()
    return src+f'''
echo '{payload}' | base64 -d | gzip -dc > docs/examples/export.py
cat > /tmp/recipient.pem <<'CERT'
{cert}
CERT
uv run --frozen python docs/examples/export.py
openssl cms -encrypt -binary -aes256 -outform DER -in /tmp/poses.json.gz -out /tmp/poses.cms /tmp/recipient.pem
python3 - <<'TRANSFER'
import base64,hashlib,time
data=open('/tmp/poses.cms','rb').read()
assert len(data)<390000
for i in range(0,len(data),1500):
    print('SLFRAME',i//1500,base64.b64encode(data[i:i+1500]).decode(),flush=True)
    time.sleep(.06)
print('SLDONE',hashlib.sha256(data).hexdigest(),flush=True)
TRANSFER
sleep 35
'''

def start(root):
    info=job('show')
    p=info['properties']
    assert info['location'].lower().replace(' ','')=='westus'
    assert (p['provisioningState'],p['workloadProfileName'],p['configuration']['triggerType'])==('Succeeded','motion-t4','Manual')
    if any(row['properties']['status'] not in ['Succeeded','Failed','Stopped'] for row in job('execution','list')):
        raise SystemExit('Another execution is active')
    run=CACHE/str(time.time_ns())
    run.mkdir(parents=True,mode=0o700)
    subprocess.run(['openssl','req','-new','-x509','-nodes','-newkey','rsa:3072','-subj','/CN=motion-preview','-days','1','-keyout',run/'local.key','-out',run/'recipient.pem'],stderr=subprocess.DEVNULL,check=True)
    template=p['template']
    c,=template['containers']
    assert c['name']=='motion' and c['command']==['/bin/bash','-c']
    c['args']=[script(root,(run/'recipient.pem').read_text())]
    body=run/'override.json'
    body.write_text(json.dumps({'containers':[c]}))
    result=az('rest','-m','post','--url',API,'--body','@'+str(body))
    (run/'execution').write_text(result['name'])
    print('Started',result['name'],'resume using',run.name,flush=True)
    return run

def collect(run):
    execution=(run/'execution').read_text()
    pieces={}
    digest=None
    last=''
    for _ in range(150):
        state=job('execution','show','--job-execution-name',execution)['properties']['status']
        logs=subprocess.run(['az','containerapp','job','logs','show','--only-show-errors','-n',JOB,'-g',GROUP,'--execution',execution,'--container','motion','--tail','300','--format','text'],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,timeout=55).stdout
        for i,data in re.findall(r'SLFRAME (\d+) ([a-zA-Z0-9+/=]+)',logs):
            if len(data)%4==0: pieces[int(i)]=base64.b64decode(data)
        done=re.search(r'SLDONE ([0-9a-f]{64})',logs)
        if done:digest=done[1]
        progress=[line[-140:] for line in logs.splitlines() if any(k in line for k in ('Preparing ','Installing locked','Building ','Generating','generated ','Error:','SOMA','T4,','Traceback')) and 'SLFRAME' not in line]
        summary=state+' '+(progress[-1] if progress else '')+' chunks='+str(len(pieces))
        if last!=summary: print(summary,flush=True);last=summary
        if digest and not (run/'poses.json.gz').exists():
            blob=b''.join(pieces[i] for i in sorted(pieces))
            if hashlib.sha256(blob).hexdigest()==digest:
                subprocess.run(['openssl','cms','-decrypt','-binary','-inform','DER','-inkey',run/'local.key','-out',run/'poses.json.gz'],input=blob,check=True)
                (run/'local.key').unlink()
                print('Verified envelope and recovered poses',flush=True)
        if state=='Succeeded':
            artifact=run/'poses.json.gz'
            assert artifact.exists(),'Missing transfer chunks'
            obj=json.loads(gzip.decompress(artifact.read_bytes()))
            assert obj['fps']==30 and {'walk','run','vault','jump'}<=set(obj['clips'])
            for name,frames in obj['clips'].items():
                assert len(frames)>4 and all(len(f)==3*len(obj['names']) and all(math.isfinite(x) for x in f) for f in frames)
                print(name,len(frames),'frames')
            (HERE.parent/'public'/'soma.json').write_text(json.dumps(obj,separators=(',',':')))
            return
        if state in ['Stopped','Failed','Degraded']:raise SystemExit(state)
        time.sleep(8)
    raise SystemExit('Polling expired, inspect execution before retrying')

if __name__=='__main__':
    os.umask(0o077)
    if not __debug__:
        raise SystemExit("Run without -O so that job and data checks are enabled")
    ap=argparse.ArgumentParser()
    ap.add_argument('--runner',type=Path,default=Path.home()/'Projects/labs/motionbricks-azure')
    action=ap.add_mutually_exclusive_group(required=True)
    action.add_argument('--start',action='store_true')
    action.add_argument('--resume',type=int)
    args=ap.parse_args()
    collect(start(args.runner) if args.start else CACHE/str(args.resume))
