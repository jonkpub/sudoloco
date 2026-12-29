#!/usr/bin/env python3
"""Exercise a disposable unprivileged host without displaying any pairing secret."""
import json, os, subprocess, sys, tempfile, time
from pathlib import Path

exe = Path(sys.argv[1]).resolve()
with tempfile.TemporaryDirectory(dir='/tmp') as profile:
    root = Path(profile)
    env = dict(os.environ, SUDOLOCO_PROFILE=profile)
    def invoke(*args):
        return subprocess.check_output([exe,*args],env=env,timeout=12)
    def start():
        p = subprocess.Popen([exe, '--headless'],env=env)
        try:
            for _ in range(100):
                assert p.poll() is None
                if all((root/name).is_socket() for name in ('pam.sock','agent.sock','secret.sock','vault-agent.sock')):
                    return p
                time.sleep(.1)
            raise TimeoutError('daemon sockets')
        except BaseException:
            if p.poll() is None:
                p.terminate()
                p.wait(10)
            raise
    def stop(p):
        p.terminate()
        assert p.wait(10) == 0
        time.sleep(.6)
    invoke('--self-test')
    invoke('--configure','phone.example.org')
    p = start()
    try:
        s = json.loads(invoke('status'))
        assert s['initialized'] and s['disarmed'] and not s['paired_peers']
        assert not s['rules']['forward_enabled'] and s['rules']['screenshot_mode'] == 'off'
        # Agent requests must use this profile and fail before any biometric
        # prompt or Deadbolt access while the host is disarmed.
        reply = subprocess.run([exe.with_name('loco'), 'secret-request',
            '--reference','deadbolt://Fixture/password','--requester','fixture',
            '--purpose','Test disarmed host','--exec','--','/usr/bin/true'],
            capture_output=True,env=env,timeout=8)
        assert reply.returncode != 0 and b'disarmed' in reply.stderr + reply.stdout
        assert s['webauthn_rp_id'] == 'phone.example.org'
        qr = json.loads(invoke('qr'))
        assert json.loads(qr['qr_payload'])['iroh_node_id'] == s['iroh_node_id']
        assert json.loads(invoke('status'))['active_pairing']
        assert json.loads(invoke('qr'))['pairing_token'] != qr['pairing_token']
        assert json.loads(invoke('toggle','--screenshots','window'))['rules']['screenshot_mode'] == 'active_window'
        assert json.loads(invoke('toggle','--screenshots','off'))['rules']['screenshot_mode'] == 'off'
        assert (root/'state.json').stat().st_mode & 0o777 == 0o600
        assert root.stat().st_mode & 0o777 == 0o700
        assert subprocess.run([exe,'--headless'],env=env,timeout=6).returncode == 2
    finally:
        stop(p)
    for name in ('agent.sock','pam.sock'):
        (root/name).unlink(missing_ok=True)
    p = start()
    try:
        assert json.loads(invoke('status'))['iroh_node_id'] == s['iroh_node_id']
    finally:
        stop(p)
    invoke('--test-menu')
    print('PASS: native status menu')
    print('PASS: headless startup, sockets, defaults, QR rotation, toggles, permissions, single instance and identity persistence')

# Exercise the packaged Rust agent through its actual stdin and Unix IPC
# protocol. Synthetic input only, no live Accessibility data.
import socket, struct
with tempfile.TemporaryDirectory(dir='/tmp') as directory, socket.socket(socket.AF_UNIX) as server:
    path = directory+'/agent.sock'
    server.bind(path)
    server.listen()
    server.settimeout(6)
    p = subprocess.Popen([exe.with_name('sudoloco-agent')],stdin=subprocess.PIPE,
                         env=dict(os.environ,SUDOLOCO_AGENT_SOCKET=path),stderr=subprocess.DEVNULL)
    try:
        with server.accept()[0] as client:
            client.settimeout(5)
            rules = dict(s['rules'],forward_enabled=True,app_rules={'Muted': 'muted','Mail':'priority'})
            frame = json.dumps(dict(type='rules_updated',**rules)).encode()
            client.sendall(struct.pack('<I',len(frame))+frame)
            time.sleep(.3)
            for app in ('Muted','Mail'):
                p.stdin.write(json.dumps(dict(app=app,summary='Test',body='Fixture')).encode()+b'\n')
            p.stdin.flush()
            size, = struct.unpack('<I',client.recv(4,socket.MSG_WAITALL))
            event = json.loads(client.recv(size,socket.MSG_WAITALL))
            assert event['type']=='notification_event' and event['app_name']=='Mail'
            assert event['body']=='Fixture' and event['priority']=='priority'
    finally:
        p.stdin.close()
        p.wait(8)
    print('PASS: synthetic banners filtered and delivered to the daemon socket')
