const docs = [
  {
    id: "preview", title: "Try the iPhone preview",
    goal: "Launch SudoLoco from the Home Screen and tap Pair this app. Use Pair on this network when available. Otherwise scan a device QR or tap Paste, then Connect. Create your passkey once for Activity, Terminal and Files.",
    evidence: "In Terminal enter echo hello > ~/Desktop/hello.txt and open hello.txt in Files. Guest files are temporary. Machine settings show the boot ID.",
    accept: "Return to Activity to review requests. Sign in again with your passkey after ten minutes. The operator can issue a device invitation or request a sample digest on Tailscale port 8447. Never send a password to an agent."
  },
  {
    id: "model", title: "One machine, independent views",
    goal: "A physical Linux computer, a browser Unkernel guest and a Cloudflare-hosted guest should expose the same machine contract. Each host adapts that contract to its own operating system and isolation model.",
    evidence: "A terminal, a file browser and an agent see the same underlying filesystem and process tree. Shell variables, working directories and unsaved editor buffers belong to individual processes. Devices can render different views at the same time.",
    accept: "Send a structured operation when the host understands it, otherwise send the required state. Reserve pixels for visual interaction."
  },
  {
    id: "walkthrough", title: "From a phone command to a visible file",
    goal: "The phone attaches to a terminal and sends touch ~/Desktop/hello.txt. Linux creates the file. A watcher or directory refresh reveals the new entry in the browser.",
    evidence: "A file query returns the directory path and entries with names, types and sizes. The phone renders hello.txt as a zero-byte file. No desktop attachment or knowledge of the remote window layout is required.",
    accept: "This example requires both clients to use the same home directory and appropriate permissions. The end-to-end phone flow is a target."
  },
  {
    id: "channels", title: "Transport and machine services",
    goal: "Use an authenticated iroh connection with independently authorized control, PTY, file, process, event and graphical streams. Keep privileged authentication and vault traffic on separate protocols.",
    evidence: "Control handles enrollment, identity, policy and lifecycle. Terminal operations open, list, resize or attach PTYs. File requests list directories, read, write and move project files. Process and log subscriptions expose selected metrics, changes and audit events.",
    accept: "A phone can open terminal, files and events while a browser subscribes to a display. An agent can inspect a scoped project and return a patch. Graphics, audio and keyboard input each need their own permission."
  },
  {
    id: "leases", title: "Shell sharing and input ownership",
    goal: "Independent PTYs give each operator private shell state. Attaching multiple viewers to one PTY lets them observe the same job and history.",
    evidence: "The host owns the session ID, window size and bounded scrollback. A late viewer needs a terminal snapshot and events after that snapshot. Disconnecting a viewer should release its input lease while preserving the running shell when possible.",
    accept: "Only one writer at a time. Human takeover pauses agent input. Returning control requires the agent to refresh its view before continuing."
  },
  {
    id: "permissions", title: "Permissions, grants and isolation",
    goal: "Every interface starts closed. Check PsychoScript at the trusted host for each new connection and scoped operation. Deny stale, missing or unverifiable authority.",
    evidence: "A person might receive project and personal file access. An agent should run under a restricted identity with isolated paths and network rules. Require separate human approval for secrets and privileged operations. Revoke active grants when a task ends.",
    accept: "A broad shell could bypass file API checks. Enforce Linux permissions alongside the policy engine. A storage lease or paired device grants no implicit authority over another service."
  },
  {
    id: "storage", title: "Task storage and recovery",
    goal: "A task host may attach its own persistent volume and share a second volume with another host. Serialize conflicting updates at the volume and reject stale revisions. Guests consume versioned views.",
    evidence: "Durable storage can preserve files and a task record. A running process also needs a compatible execution checkpoint or an explicit recovery plan. Treat interruptions as unknown until reconciled.",
    accept: "An attached storage object does not provide shared CPU memory. Revocation can prevent a new read. It cannot erase a copy already delivered."
  },
  {
    id: "display", title: "Optional graphical attachment",
    goal: "Start wland only when a viewer needs graphics. Independent background jobs should keep running under their machine leases when the last display detaches.",
    evidence: "Live Peek may stream a selected window or a full desktop. Send updates only to authorized subscribers. File navigation, approvals, source changes, logs and terminal output use structured interfaces.",
    accept: "Test suspend, eviction and restoration separately. Closing a desktop must not imply that a disconnected cloud executor is still running."
  }
];
const sections = {
  updates: ["What changed","Each entry links to a test result or an open requirement."],
  goals: ["Product requirements","Draft 0.1 · Search by ID, priority or feature. Verified means the full requirement passed in the stated scope. A passing experiment alone can leave a requirement open."],
  plan: ["Delivery order","Policy work accompanies each service from day one. Expand a milestone to see the goal, current evidence and exit test."],
  checks: ["Verification log","Each result applies to the environment tested. A verified experiment can still leave a larger milestone open."],
  docs: ["Machine architecture","Design targets for the shared Linux environment. See Evidence for what has been demonstrated."]
};
const states = {verified:"Verified", partial:"In progress", blocked:"Blocked", planned:"Planned"};
const $ = selector => document.querySelector(selector);
const search = $("input"), filter = $("#filter");
const node = (tag, text, cls) => {
  const el = document.createElement(tag);
  el.textContent = text;
  if (cls) el.className=cls;
  return el;
};
let records;
function render(navigate=false){
  const [page,slug]=location.hash.slice(1).split("/");
  const key=Object.hasOwn(sections,page)?page:"updates";
  if(navigate){search.value="";filter.value=""}
  const query=search.value.trim().toLowerCase();
  for(const tab of document.querySelectorAll("nav a")){
    if(tab.hash==="#"+key)tab.setAttribute("aria-current","page");
    else tab.removeAttribute("aria-current");
  }
  filter.hidden=key==="docs" || key==="updates";
  $("#title").textContent=sections[key][0];
  $("#intro").textContent=sections[key][1];
  const list=$("#list");
  list.className=key;
  list.replaceChildren();
  const queue=key==="goals" && slug==="queue";
  const rows=queue?records.goals.filter(row=>row.state!=="verified").sort((a,b)=>
    a.scope.slice(0,2).localeCompare(b.scope.slice(0,2)) ||
    (a.assignment||"").localeCompare(b.assignment||"") ||
    a.id.localeCompare(b.id)):records[key];
  if(queue){
    $("#title").textContent="Open assignments";
    $("#intro").textContent="Each entry names the delivery and review teams, dependencies and next test. Search for a team, priority or requirement. Deferred work follows the P0 queue.";
  }
  let linked;
  rows.forEach((item,index)=>{
    if(filter.value && filter.value!==item.state)return;
    if(query && !Object.values(item).join(" ").toLowerCase().includes(query))return;
    if(key==="updates"){
      const post=node("article","","change");
      post.id=item.id;
      const stamp=node("time",format(item.at));
      stamp.dateTime=item.at;
      post.append(stamp,node("h3",item.title),node("p",item.note));
      for(const ref of item.refs){
        const [area,id]=ref.split("/");
        const match=records[area]?.find(x=>x.id===id);
        if(!match)continue;
        const link=node("a",(area==="goals"?id:match.title)+" ↗","anchor");
        link.href="#"+ref;
        post.append(link);
      }
      if(slug===item.id)linked=post;
      list.append(post);
      return;
    }
    const box=node("details","");
    const summary=node("summary","");
    const row=node("span","","row");
    row.append(node("span",key==="goals"?item.id:String(index+1).padStart(2,"0"),"number"),node("span",item.title,"label"));
    if(item.state)row.append(node("span",states[item.state],"state "+item.state));
    summary.append(row);
    const body=node("div","","body");
    if(item.scope)body.append(node("div",item.scope,"scope"));
    const headings=key==="docs"?["Design","How it works","Boundary"]:["Goal","Evidence","Next test"];
    [item.goal,item.evidence,item.accept].forEach((text,i)=>{
      if(text)body.append(node("h3",headings[i]),node("p",text));
    });
    if(item.check){
      const link=node("a","Related evidence ↗","anchor");
      link.href="#checks/"+item.check;
      body.append(link,node("br",""));
    }
    const anchor=node("a","Link to this entry ↗","anchor");
    anchor.href="#"+key+"/"+item.id;
    body.append(anchor);
    box.append(summary,body);
    if(item.id===slug)linked=box;
    box.open=Boolean(query)||box===linked;
    list.append(box);
  });
  $("#count").textContent=list.childElementCount+" of "+rows.length;
  if(!list.childElementCount)list.append(node("p","No matches. Try another term or status."));
  if(navigate && linked)linked.scrollIntoView({block:"start"});
}
const format=iso=>new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZoneName:"short"}).format(new Date(iso));
let prior="";
async function refresh(initial=false){
  const response=await fetch("./status.json",{cache:"no-store"});
  if(!response.ok)throw Error("Missing project record");
  const text=await response.text();
  if(text===prior)return;
  const data=JSON.parse(text);
  if(!data.changes?.length)throw Error("Missing changes");
  const opened=[...document.querySelectorAll("#list details[open]")].map(d=>d.querySelector("a:last-child")?.hash);
  records={plan:data.milestones,checks:data.checks,docs,goals:data.requirements,updates:data.changes};
  const p0=records.goals.filter(x=>x.scope.startsWith("P0"));
  const passed=rows=>rows.filter(x=>x.state==="verified").length;
  const stat=(href,value,label)=>{
    const a=node("a","");
    a.href=href;
    a.append(node("strong",value),node("span",label));
    return a;
  };
  $("#stats").replaceChildren(
    stat("#goals",passed(p0)+" / "+p0.length,"P0 goals verified"),
    stat("#checks",passed(records.checks)+" / "+records.checks.length,"Checks verified"),
    stat("#plan",String(records.plan.filter(x=>x.state==="partial").length),"Milestones in progress"));
  $("#updated").textContent=format(data.publishedAt);
  $("#updated").dateTime=data.publishedAt;
  render(initial);
  for(const a of document.querySelectorAll("#list details a:last-child")){
    if(opened.includes(a.hash))a.closest("details").open=true;
  }
  prior=text;
}
async function start(){
  await refresh(true);
  search.addEventListener("input",()=>render());
  filter.addEventListener("change",()=>render());
  window.addEventListener("hashchange",()=>render(true));
}
function reload(){if(!document.hidden)refresh().catch(()=>{$("#updated").textContent="Offline · showing last update";prior="";});}
window.addEventListener("pageshow",e=>{if(e.persisted)reload()});
document.addEventListener("visibilitychange",reload);
setInterval(reload,60000);
start().catch(()=>{$("#title").textContent="Project record unavailable. Refresh to retry."});
