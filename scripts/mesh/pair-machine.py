"""Loopback only, behind a trusted Tailscale Serve proxy on a single-user host."""
import json, os, sys, time, secrets, urllib.request, subprocess
from pathlib import Path
from http.server import BaseHTTPRequestHandler, HTTPServer

HOST=sys.argv[1]
URL=os.environ.get('SUDOLOCO_VOLUMES_URL','').rstrip('/')
PREVIEW=os.environ.get('SUDOLOCO_MESH_URL','').rstrip('/')
if not URL or not PREVIEW:
 sys.exit('Set SUDOLOCO_VOLUMES_URL and SUDOLOCO_MESH_URL')
ROOT=Path.home()/'.config/sudoloco/mesh-preview'
LOGIN=(ROOT/'owner-login').read_text().strip()
assert LOGIN and HOST.endswith('.ts.net:8447')
KEY=next(line.split('=',1)[1].strip().strip('"') for line in (ROOT/'volumes.env').read_text().splitlines() if line.startswith('VOLUME_TEST_KEY='))
STATE=ROOT/'issued-machine'
OWNER=next(line.split('=',1)[1].strip().strip('"') for line in (ROOT/'preview.env').read_text().splitlines() if line.startswith('MESH_OWNER='))
PAGE="""<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1"><title>SudoLoco · Pair a machine</title>
<style>body{background:#111113;color:#faf7f0;font:17px/1.5 system-ui;margin:8vh auto;padding:0 24px;max-width:420px}small,a{color:#f3cb81}h1{font-size:34px;line-height:1.1}p{color:#bebec5}button,a{box-sizing:border-box;display:block;width:100%;text-align:center;padding:14px;font:600 16px system-ui;border-radius:14px;border:1px solid #444;margin:14px 0;text-decoration:none}button{color:#131313;background:#f3cb81}button:disabled{opacity:.5}#end{background:none;color:#ffa89a}input{font-size:16px;width:94%;background:#222;color:white;padding:8px}</style>
<small>SUDOLOCO / DEVICE MANAGEMENT</small><h1>Connect SudoLoco</h1>
<p>Pair once for Activity, Terminal and Files. On your phone, open the app and choose <b>Pair this app → Pair on this network</b>. Use your passkey to return.</p>
<a href="APPURL/app/#owner=OWNERHOST" rel=noreferrer>Open SudoLoco ↗</a>
<p>Already installed? Open the app from your Home Screen. If you need an invitation, scan this screen or copy the code into the app.</p>
<button id=issue>Show device QR and code</button>
<img id=qr hidden alt="Private pairing QR code" width=256 height=256 style="display:block;margin:24px auto;max-width:100%;height:auto;image-rendering:pixelated"><input type=password readonly hidden id=code aria-label="Pairing code"><button hidden id=copy>Copy code</button>
<p role=status id=statusmsg></p><button id=sample>Request a sample digest</button>
<p>Ask preview-adapter to request one SHA-256 digest of public sample text. Open Activity to review it within ten minutes.</p>
<button id=all>Revoke all preview devices</button><button id=end LEGACY>Stop older standalone machine</button>
<script nonce="NONCE">

const $=id=>document.getElementById(id);
let expiry;
function clearInvite(){
 clearTimeout(expiry);
 $('code').value=''; $('copy').hidden=$('code').hidden=$('qr').hidden=true;
 $('qr').removeAttribute('src');
}
addEventListener('pagehide',clearInvite);
async function act(action){
 clearInvite();
 $('sample').disabled=$('all').disabled=$('issue').disabled=$('end').disabled=true;
 try{
 const r=await fetch('/'+action,{method:'POST',headers:{'X-Pair':'1'},cache:'no-store'});
 if(!r.ok)throw Error();
 const v=await r.json();
 $('code').value=v.code||'';
 $('copy').hidden=$('code').hidden=!v.code;
 $('statusmsg').textContent=v.message;
 if(v.code){
   if(v.png){$('qr').src=v.png;$('qr').hidden=false}
   expiry=setTimeout(()=>{clearInvite();$('statusmsg').textContent='Code expired.'},Math.max(0,v.expiresAt-Date.now()));
   $('copy').scrollIntoView({block:'center'});
 }
 }catch{$('statusmsg').textContent='Could not confirm. Check Tailscale and reload.'}
 finally{$('sample').disabled=$('all').disabled=$('issue').disabled=$('end').disabled=false}
}

$('all').onclick=()=>{if(confirm('Stop all paired preview machines and remove all app enrollments? Temporary files will be lost.'))act('all')};
$('sample').onclick=()=>act('sample');
$('issue').onclick=()=>act('invite');
$('end').onclick=()=>{if(confirm('Stop this machine and discard its temporary files?'))act('revoke')};
$('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('code').value);$('statusmsg').textContent='Copied. Paste into the matching SudoLoco prompt.'}catch{$('code').select()}};
</script></html>""".replace('APPURL',PREVIEW).replace('OWNERHOST',HOST).replace('<style>','<style>[hidden]{display:none!important}')
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*args):return None
def api(action,payload,review=False):
 req=urllib.request.Request((PREVIEW+'/v1/passkeys/' if review else URL+'/v2/')+action,json.dumps(payload).encode(),{'User-Agent':'SudoLoco-Owner/1.0','Authorization':'Bearer '+(OWNER if review else KEY),'Content-Type':'application/json'})
 with urllib.request.build_opener(NoRedirect()).open(req,timeout=12) as response:return json.load(response)
def invitation(result,review=False):
 # Keep invitation bytes off command lines, third-party services and disk.
 code='sl-device:'+result['code']
 label='Device'
 payload={'code':code,'message':label+' invitation. Scan or paste within ten minutes.','expiresAt':result['expiresAt']}
 try:
  png=subprocess.run([sys.argv[2],str(Path(__file__).with_name('invite-qr.cjs'))],input=code,text=True,capture_output=True,check=True,timeout=4).stdout
  if png.startswith('data:image/png;base64,'):payload['png']=png
 except (OSError,subprocess.SubprocessError):
  payload['message']=label+' invitation. QR unavailable. Copy this code instead.'
 return payload
class Handler(BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def send_body(self,status=403,obj=None):
  nonce=secrets.token_hex(16)
  data=(PAGE.replace('NONCE',nonce).replace('LEGACY','' if STATE.exists() else 'hidden') if obj=='html' else json.dumps(obj)).encode()
  self.send_response(status)
  self.send_header('Content-Type',('text/html' if obj=='html' else 'application/json')+'; charset=utf-8')
  self.send_header('Cache-Control','no-store')
  if self.path=='/device' and self.headers.get_all('Origin')==[PREVIEW] and self.valid():
   self.send_header('Access-Control-Allow-Origin',PREVIEW)
   self.send_header('Vary','Origin')
   self.send_header('Access-Control-Allow-Methods','POST')
   self.send_header('Access-Control-Allow-Headers','X-Pair')
   self.send_header('Access-Control-Allow-Private-Network','true')
  self.send_header('Referrer-Policy','same-origin')
  self.send_header('Content-Security-Policy',f"default-src 'none'; img-src data:; connect-src 'self'; style-src 'unsafe-inline'; script-src 'nonce-{nonce}'; frame-ancestors 'none'; base-uri 'none'")
  self.send_header('Content-Length',str(len(data)))
  self.end_headers()
  self.wfile.write(data)
 def valid(self):
  return self.headers.get_all('Host')==[HOST] and self.headers.get_all('Tailscale-User-Login')==[LOGIN]
 def do_GET(self):
  if self.valid() and self.path=='/':return self.send_body(200,'html')
  self.send_body()
 def do_OPTIONS(self):
  if self.valid() and self.path=='/device' and self.headers.get_all('Origin')==[PREVIEW] and self.headers.get('Access-Control-Request-Method')=='POST':
   return self.send_body(200,{})
  self.send_body()
 def do_POST(self):
  if self.path=='/device':
   if not (self.valid() and self.headers.get_all('Origin')==[PREVIEW] and self.headers.get_all('X-Pair')==['1']):return self.send_body()
   try:return self.send_body(200,api('device-invite',{},True))
   except Exception:return self.send_body(502)
  if not (self.valid() and self.headers.get('Origin')=='https://'+HOST and self.headers.get('X-Pair')=='1' and self.path in ('/invite','/revoke','/all','/sample')):return self.send_body()
  try:
   if self.path=='/invite':
    return self.send_body(200,invitation(api('device-invite',{},True)))
   if self.path=='/all':
    api('revoke',{},True)
    return self.send_body(200,{'message':'Preview passkeys revoked. CLI credentials are managed separately.'})
   if self.path=='/sample':
    stamp=ROOT/'sample-time'
    if stamp.exists() and time.time()-stamp.stat().st_mtime<60:
     return self.send_body(200,{'message':'Wait a minute before requesting another sample.'})
    stamp.touch(mode=0o600)
    subprocess.run([sys.argv[2],str(Path(__file__).with_name('submit-agent.mjs')),str(ROOT/'preview-agent.pem'),'preview-adapter','SudoLoco public sample'],check=True,timeout=12,capture_output=True)
    return self.send_body(200,{'message':'Check Activity for the new edge digest request.'})
   if self.path=='/revoke':
    if STATE.exists():
     api('revoke',{'machine':STATE.read_text()})
     STATE.unlink()
    return self.send_body(200,{'message':'No active invitation or machine.'})
  except Exception:self.send_body(502)
HTTPServer(('127.0.0.1',18447),Handler).serve_forever()
