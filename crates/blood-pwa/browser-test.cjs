const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
(async () => {
 const browser = await chromium.launch({executablePath: process.env.CHROME_BIN || undefined, headless:true,args:['--no-sandbox']});
 try {
 for (const width of [320,393,430]) for (const motion of ['no-preference','reduce']) {
  const page = await browser.newPage({viewport:{width,height:852},deviceScaleFactor:2,isMobile:true,hasTouch:true,colorScheme:'dark',reducedMotion:motion});
  const errors=[]; let reloads=0; page.on('pageerror',x=>errors.push(x.message));page.on('framenavigated',f=>{if(f===page.mainFrame())reloads++;});
  await page.goto(process.env.PREVIEW_URL||'http://127.0.0.1:8754/'); await page.waitForSelector('html[data-ready=true]');
  const before=await page.locator('.shell').evaluate(el=>{window._original=el;return document.querySelectorAll('canvas').length});assert.equal(before,0);
  async function transition(action,id,opening){
   const panel=page.locator(id); const data=await page.evaluate(async ({action,id})=>{const p=document.querySelector(id);const start=p.getBoundingClientRect().height, heights=[];document.querySelector(`[data-action="${action}"]`).click();for(let i=0;i<25;i++){await new Promise(requestAnimationFrame);heights.push(p.getBoundingClientRect().height)}return {start,heights,open:p.dataset.open};},{action,id});
   assert.equal(data.open,String(opening));const end=data.heights.at(-1);assert(opening?end>15:end<=1,JSON.stringify(data));
   if(motion==='no-preference'){assert(data.heights.some(h=>h>Math.min(data.start,end)+2&&h<Math.max(data.start,end)-2),JSON.stringify(data));}
   if(motion==='reduce')assert(data.heights.every(h=>Math.abs(h-end)<1));
  }
  await transition(11,'#event-panel',true);await transition(11,'#event-panel',false);
  await transition(10,'#host-panel',false);await transition(10,'#host-panel',true);
  await transition(14,'#island-panel',true);await page.locator('[data-action="20"]').tap();assert.equal(await page.locator('span[data-mode="1"]').isVisible(),true);await page.locator('[data-action="21"]').tap();assert.equal(await page.locator('span[data-mode="2"]').isVisible(),true);await page.locator('[data-action="22"]').tap();await transition(14,'#island-panel',false);
  await page.locator('[data-action="2"]').tap();await transition(13,'#audit-panel',true);await transition(13,'#audit-panel',false);
  await page.locator('[data-action="1"]').tap();assert(await page.locator('[data-action="11"]').isVisible());
  assert(await page.evaluate(()=>window._original===document.querySelector('.shell')));assert.equal(reloads,1);assert.deepEqual(errors,[]);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  if(width===393&&motion==='no-preference'){await page.locator('[data-action="14"]').tap();await page.waitForTimeout(350);await page.screenshot({path:process.env.SCREENSHOT||'preview.png'});}
  console.log('PASS',width,motion,'disclosures + island + tabs + no reload, no canvas, no overflow');await page.close();
 }
 } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
