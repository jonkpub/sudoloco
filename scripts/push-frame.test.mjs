import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createECDH, createDecipheriv, generateKeyPairSync, hkdfSync, randomBytes} from 'node:crypto';
import {sendWebPush} from '../worker/src/webpush.ts';

test('decrypt the outgoing aes128gcm wire body as an independent receiver', async t => {
  const client = createECDH('prime256v1');
  const pub = client.generateKeys();
  const auth = randomBytes(16);
  const signing = generateKeyPairSync('ec', {namedCurve:'prime256v1'});
  const message = JSON.stringify({type:'wake',kind:'sudo',id:'synthetic'});
  let body;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    body = Buffer.from(options.body);
    return new Response(null, {status:201});
  });
  await sendWebPush('https://web.push.apple.com/fixture', {
    auth:auth.toString('base64url'),p256dh:pub.toString('base64url'),
  }, message, {
    publicKeyB64url:signing.publicKey.export({format:'der',type:'spki'}).subarray(-65).toString('base64url'),
    privateKeyB64:signing.privateKey.export({format:'der',type:'pkcs8'}).toString('base64'),
    subject:'mailto:test@example.com',
  });
  assert.equal(body.readUInt32BE(16),4096);
  assert.equal(body[20],65);
  const sender=body.subarray(21,86), salt=body.subarray(0,16);
  const input=hkdfSync('sha256',client.computeSecret(sender),auth,
    Buffer.concat([Buffer.from('WebPush: info\0'),pub,sender]),32);
  const derive=(label,len)=>hkdfSync('sha256',input,salt,'Content-Encoding: '+label+'\0',len);
  const reader=createDecipheriv('aes-128-gcm',derive('aes128gcm',16),derive('nonce',12));
  reader.setAuthTag(body.subarray(-16));
  assert.equal(Buffer.concat([reader.update(body.subarray(86,-16)),reader.final()]).toString(),message+'\x02');
});
