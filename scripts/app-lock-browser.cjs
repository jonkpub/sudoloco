// Run with Playwright and Chromium installed. No live host or user credentials.
const {chromium} = require('playwright');
const path = require('node:path');
(async () => {
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
try {
const assert=require('node:assert/strict');
const page=await browser.newPage({viewport:{width:390,height:844},colorScheme:'dark'});
page.setDefaultTimeout(4500);
page.on('pageerror',e=>console.log('error',e.message));
await page.route('http://localhost/**',r=>{
 const file=new URL(r.request().url()).pathname.slice(1)||'index.html';
 if(file==='app.js')return r.fulfill({contentType:'text/javascript',body:'export default function init(){window.started=true}'});
 return r.fulfill({path:path.join(__dirname,'../crates/app/web',file)});
});
const c=await page.context().newCDPSession(page);
await c.send('WebAuthn.enable');
await c.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',ctap2Version:'ctap2_1',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,hasPrf:true,automaticPresenceSimulation:true}});
// Opt into the PWA on desktop so a bare development URL can open the Rain Room.
await page.goto('http://localhost/?app=1'+(process.argv.includes('--legacy')?'#legacy':''));
await page.waitForFunction(()=>window.started);
if (process.argv.includes('--attestation-only')) {
  await page.evaluate(() => {
    // Reproduce WebKit versions exposing only the mandatory registration fields.
    const original = navigator.credentials.create.bind(navigator.credentials);
    navigator.credentials.create = async opts => {
      const {rawId, response} = await original(opts);
      return {rawId, response:{attestationObject:response.attestationObject}};
    };
  });
}
await page.evaluate(async()=>{

 if (location.hash === '#legacy') {
   const create = navigator.credentials.create.bind(navigator.credentials);
   navigator.credentials.create = opts => {
     navigator.credentials.create = create;
     delete opts.publicKey.extensions;
     return create(opts);
   };
 }
 const r=JSON.parse(await locoBridge.enrollPasskey('localhost'));
 await locoBridge.rememberHost('fake','machine','seed123',r.credentialId,'localhost','audit');
 locoBridge.lockSettings();
 document.getElementById('cancel').click();
});
await page.waitForTimeout(80);
assert.equal(await page.evaluate(()=>locoBridge.deviceSeed('fake')),'seed123');
await page.evaluate(()=>locoBridge.lockSettings());
const verify=async()=>{await page.click('#verify');await page.waitForTimeout(350);};
await verify();
if (await page.locator('#verify').textContent()==='Create App Lock passkey') {
 await verify();
 await page.getByRole('button',{name:'Verify new passkey'}).waitFor();
 // A provider that omits the PRF result cannot replace the saved pairing.
 const unchanged=await page.evaluate(()=>{
   const original=navigator.credentials.get.bind(navigator.credentials);
   navigator.credentials.get=async opts=>{
     navigator.credentials.get=original;
     const {rawId,response}=await original(opts);
     return {rawId,response,getClientExtensionResults:()=>({})};
   };
   return localStorage.getItem('sudoloco.devices.v1');
 });
 await verify();
 await page.waitForFunction(()=>document.querySelector('#lock-error').textContent.includes('PRF'));
 assert(await page.evaluate(()=>localStorage.getItem('sudoloco.devices.v1'))===unchanged,
   'A missing PRF result must preserve the existing pairing');
 assert.equal(await page.evaluate(()=>locoBridge.lockEnabled()),false);
 await verify();
}
assert.equal(await page.locator('#verify').innerText(),'Confirm with passkey');
await verify();
await page.waitForSelector('dialog[open]');
const sealed=async()=>assert(await page.evaluate(()=>!window.started&&!localStorage.getItem('sudoloco.devices.v1').includes('seed123')&&locoBridge.lockEnabled()));
await sealed();

await page.keyboard.press('Escape');
await sealed();
assert(await page.locator('dialog[open]').count());
await page.evaluate(()=>{const real=navigator.credentials.get.bind(navigator.credentials);navigator.credentials.get=()=>{navigator.credentials.get=real;throw new DOMException('Cancelled','NotAllowedError')}});
await verify();await sealed();
await verify();await page.waitForFunction(()=>window.started);
assert.equal(await page.evaluate(()=>locoBridge.deviceSeed('fake')),'seed123');
await page.evaluate(()=>{Object.defineProperty(document,'hidden',{value:true});document.dispatchEvent(new Event('visibilitychange'))});
await page.waitForSelector('dialog[open]');await sealed();
await verify();await page.waitForFunction(()=>window.started);
await page.evaluate(()=>locoBridge.lockSettings());await verify();
await page.waitForFunction(()=>window.started&&!locoBridge.lockEnabled());
console.log('PASS');
}finally{await browser.close()}
})()
