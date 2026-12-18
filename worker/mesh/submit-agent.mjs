// Run only in the trusted adapter. Never disclose its private key to model input.
import {randomBytes, sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {statement} from './src/agents.mjs';
const origin='https://sudoloco-mesh-preview.newbpwn.workers.dev';
const [keyPath,agent,input]=process.argv.slice(2);
if(!keyPath||!agent||!input)throw Error('Expected path to Ed25519 key, enrolled agent ID and public sample');
const body={agent,nonce:randomBytes(24).toString('hex'),time:Date.now(),input};
body.signature=sign(null,statement(origin,body),readFileSync(keyPath)).toString('base64');
const response=await fetch(origin+'/v1/agent/request',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
if(response.status!==201)throw Error('Agent request failed '+response.status);
console.log('Waiting for human approval', (await response.json()).id);
