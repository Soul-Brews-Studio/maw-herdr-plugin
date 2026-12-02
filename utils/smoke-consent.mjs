#!/usr/bin/env node
// --require-consent against an actual server process and a fake herdr that logs argv.
// Flag off: delivered as before. Flag on: an untrusted declared peer gets 202 consent-required,
// a pending request in the shape `maw consent` reads (0600), no PIN in the response or the log,
// and the fake herdr is never asked to type. A trust entry in the trust file's format lets it through.
// No live herdr daemon is contacted; state lives in a temp dir.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,readdirSync,rmSync,statSync,utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';

const home=realpathSync(mkdtempSync(join(tmpdir(),'herdr-consent-smoke-')));
const repo=join(home,'receiver'),configDir=join(home,'config'),stateDir=join(home,'maw-state');
for(const p of [repo,configDir,stateDir])mkdirSync(p);
const stateFile=join(home,'state'),calls=join(home,'calls'),fake=join(home,'herdr');
writeFileSync(join(configDir,'maw.config.50.json'),JSON.stringify({node:'fixture-node',oracle:'server-oracle',namedPeers:{anchor:'http://127.0.0.1:9',anchor2:'http://127.0.0.1:9'}}));
const rule='─'.repeat(30);
const box=(text='')=>['● earlier reply','',`${rule} ultracode ─`,`❯ ${text}`,rule,'  footer','  repo line'].join('\n');
const pane={pane_id:'wD:p4',workspace_id:'wD',agent:'claude',label:'fixture',title:'claude',cwd:repo,focused:true,agent_status:'idle'};
writeFileSync(stateFile,JSON.stringify({panes:[pane],screen:box()}));
writeFileSync(calls,'');
writeFileSync(fake,`#!${process.execPath}
const fs=require('node:fs');let a=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(a)+'\\n');
const s=JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)},'utf8'));
if(a[0]==='session'){console.log(JSON.stringify({result:{sessions:[{name:'main',running:true}]}}));process.exit(0)}
if(a[0]==='--session')a=a.slice(2);
if(a[0]==='api'&&a[1]==='snapshot'){console.log(JSON.stringify({result:{snapshot:{protocol:22,workspaces:[{workspace_id:'wD',label:'demo'}],panes:s.panes}}}));process.exit(0)}
if(a[0]==='pane'&&a[1]==='read'){process.stdout.write(s.screen);process.exit(0)}
if(a[0]==='agent'&&a[1]==='prompt'){console.log('{"ok":true}');process.exit(0)}
if(a[0]==='pane'&&a[1]==='send-keys')process.exit(0);
console.error('unexpected',a);process.exit(3);
`,{mode:0o700});
const token='fixture-consent-operator-secret',tokenFile=join(home,'token');writeFileSync(tokenFile,token,{mode:0o600});
const env={...process.env};for(const key of Object.keys(env))if(key.startsWith('MAW_')||key.startsWith('HERDR_')||key.startsWith('TMUX')||key.startsWith('CONSENT_')||key==='PEERS_FILE')delete env[key];
Object.assign(env,{HOME:home,XDG_CONFIG_HOME:join(home,'xdg'),MAW_CONFIG_DIR:configDir,MAW_STATE_DIR:stateDir,MAW_TEST_MODE:'1',PEERS_FILE:join(home,'absent-peers.json')});
const peersFile=join(home,'peers.json');env.PEERS_FILE=peersFile;
const pendingDir=join(stateDir,'consent-pending'),trustFile=join(stateDir,'trust.json');
let running,url,logText='';
async function deadline(p,label,ms=15000){let timer;try{return await Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' timeout')),ms)})]);}finally{clearTimeout(timer)}}
async function start(...extra){
 logText='';
 const child=spawn('bun',[resolve(process.env.MAW_CONSENT_ENTRY||'index.mjs'),'serve','--token-file',tokenFile,'--listen','127.0.0.1:0','--herdr',fake,'--data-dir',join(home,'ui'),...extra],{cwd:home,env,stdio:['ignore','pipe','pipe']});
 const exited=new Promise(done=>{child.once('exit',(code,signal)=>done({code,signal}));child.once('error',error=>done({error}));});running={child,exited};child.stdout.on('data',d=>{logText+=d});
 url=await deadline(new Promise((done,fail)=>{child.stderr.on('data',d=>{logText+=d;const m=logText.match(/http:\/\/[^\s]+/);if(m)done(m[0]);});child.once('error',fail);child.once('exit',()=>fail(Error(logText)));}),'startup');
}
async function stop(){if(!running)return;const{child,exited}=running;try{child.kill('SIGTERM');const ex=await deadline(exited,'shutdown',3000);assert.equal(ex.code,0,logText.slice(-1500));}finally{if(child.exitCode===null){child.kill('SIGKILL');await deadline(exited,'kill',3000);}running=undefined;}}
const send=async(body,from)=>{const r=await fetch(url+'/api/send',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...(from?{'X-Maw-From':from}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});return {status:r.status,text:await r.clone().text(),json:await r.json()};};
const log=()=>readFileSync(calls,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
const prompts=()=>log().filter(c=>c[2]==='agent'&&c[3]==='prompt'||c[2]==='pane'&&c[3]==='send-keys');
const target=Buffer.from('main').toString('base64url')+'/'+Buffer.from('wD').toString('base64url')+':4';
const pendingJson=()=>{try{return readdirSync(pendingDir).filter(n=>n.endsWith('.json')).map(n=>({name:n,...JSON.parse(readFileSync(join(pendingDir,n),'utf8'))}));}catch(e){if(e.code==='ENOENT')return[];throw e;}};
const mode=p=>statSync(p).mode&0o777;
const failures=[];
const check=async(name,fn)=>{try{await fn()}catch(e){failures.push(name+': '+String(e.message).split('\n')[0].slice(0,200))}};
const post=async(path,body,from)=>{const r=await fetch(url+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...(from?{'X-Maw-From':from}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});const text=await r.text();let json;try{json=JSON.parse(text)}catch{}return {status:r.status,text,json};};
const mcp=(name,args,from)=>fetch(url+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',Authorization:'Bearer '+token,...(from?{'X-Maw-From':from}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}),signal:AbortSignal.timeout(15000)}).then(async r=>({status:r.status,text:await r.text()}));
const ticket=(path)=>fetch(url+'/api/auth/ws-ticket',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,Origin:url},body:JSON.stringify({path}),signal:AbortSignal.timeout(15000)});
const wsSend=async(frame)=>{const t=await (await ticket('/ws')).json();const ws=new WebSocket(url.replace('http','ws')+'/ws',{protocols:['maw.ws.v1',t.ticket],headers:{Origin:url}});
 return await new Promise((done,fail)=>{const timer=setTimeout(()=>{ws.close();fail(Error('ws: no answer to send'))},6000);
  ws.onopen=()=>ws.send(JSON.stringify(frame));ws.onerror=()=>{clearTimeout(timer);fail(Error('ws error'))};
  ws.onmessage=e=>{const m=JSON.parse(String(e.data));if(m.type==='sent'||(m.type==='error'&&/consent|send_failed/.test(m.error))){clearTimeout(timer);ws.close();done(m)}};});};
const feed=async()=>(await (await fetch(url+'/api/feed',{headers:{Authorization:'Bearer '+token}})).json()).events;
try{
 // Flag off: the declared peer is just display text; delivered as before, nothing written.
 await start('--mcp');
 let r=await send({target,text:'hello'},'neo:white');
 assert.equal(r.status,200,r.text);assert.equal(r.json.state,'delivered');assert.equal(prompts().length>0,true);assert.deepEqual(pendingJson(),[]);
 r=await send({target,text:'no sender'});assert.equal(r.status,200,r.text);
 await check('flag off: MCP herdr_send keeps the old tag and ignores X-Maw-From',async()=>{
  writeFileSync(calls,'');
  let m=await mcp('herdr_send',{target,text:'m2'},'neo:white');assert.match(m.text,/delivered/,m.text.slice(0,300));
  assert.equal(log().filter(c=>c[2]==='agent'&&c[3]==='prompt').at(-1)[5],'[fixture-node:server-oracle] m2');
  m=await mcp('herdr_send',{target,text:'m3'},'neo:'+'x'.repeat(1100));assert.match(m.text,/delivered/,m.text.slice(0,300));});
 const rawFeed=async()=>await (await fetch(url+'/api/feed',{headers:{Authorization:'Bearer '+token}})).text();
 await check('feed stays well-formed with a lone surrogate (ordinary delivery path)',async()=>{
  r=await send({target,text:'ab\ud800cd'},'neo:white');assert.equal(r.status,200,r.text);const raw=await rawFeed();assert.doesNotMatch(raw,/\\ud[89a-f][0-9a-f]{2}/i,raw.slice(0,300));});
 await stop();

 // Flag on.
 writeFileSync(calls,'');
 await start('--require-consent','--mcp');
 let id;
 // 1. No sender is refused, not passed; the fix command carries this server's real URL and token file.
 await check('no sender refused',async()=>{
  r=await send({target,text:'local'});assert.equal(r.status,400,r.text);assert.equal(r.json.error,'sender_required');
  assert.ok(r.json.hint.includes(url+'/api/send'),r.json.hint);assert.ok(r.json.hint.includes(tokenFile),r.json.hint);assert.ok(!r.json.hint.includes('3457')&&!r.json.hint.includes('~/'),r.json.hint);assert.ok(!r.json.hint.includes("operator:fixture-node")&&r.json.hint.includes("maw trust add 'cli-fixture-node' 'fixture-node'"),r.json.hint);
  assert.deepEqual(prompts(),[]);assert.deepEqual(pendingJson(),[]);});
 // 2. Naming this server's own node is only a claim: no exemption.
 await check('own node not exempt',async()=>{
  r=await send({target,text:'same node'},'neo:fixture-node');assert.equal(r.status,202,r.text);assert.equal(r.json.state,'consent-required');assert.deepEqual(prompts(),[]);});
 // Unknown peer: 202, nothing typed, pending file written with the text, target and a bidi/ESC-free display.
 writeFileSync(calls,'');
 r=await send({target,text:'let me‮ in\u001b[31m now'},'neo:white');
 assert.equal(r.status,202,r.text);assert.equal(r.json.ok,false);assert.equal(r.json.state,'consent-required');
 assert.match(r.json.requestId,/^[0-9a-f]{24}$/);assert.equal(r.json.approve,`maw consent approve ${r.json.requestId} <pin>`);
 assert.deepEqual(prompts(),[],'nothing may be typed into a pane');
 id=r.json.requestId;
 const req=pendingJson().find(q=>q.id===id);assert.ok(req);
 assert.equal(req.from,'white');assert.equal(req.to,'fixture-node');assert.equal(req.action,'hey');assert.equal(req.status,'pending');
 assert.match(req.pinHash,/^[0-9a-f]{64}$/);
 assert.ok(Date.parse(req.expiresAt)>Date.now()&&Date.parse(req.expiresAt)-Date.parse(req.createdAt)===600000);
 assert.equal(mode(join(pendingDir,req.name)),0o600);assert.equal(mode(pendingDir),0o700);
 const pin=readFileSync(join(pendingDir,id+'.pin'),'utf8').trim();assert.match(pin,/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);assert.equal(mode(join(pendingDir,id+'.pin')),0o600);
 assert.equal(createHash('sha256').update(pin).digest('hex'),req.pinHash);
 assert.ok(!r.text.includes(pin));assert.ok(!readFileSync(join(pendingDir,id+'.json'),'utf8').includes(pin));
 // 6. The approver sees the message and target, and is told approval is per node.
 await check('record shows text, target, per-node note',()=>{
  assert.ok(req.text&&req.text.includes('let me')&&req.text.includes('now'),JSON.stringify(req.text));assert.equal(req.target,target);
  assert.ok(req.summary.startsWith('"let me'),req.summary);assert.match(req.note,/whole node "white"/);assert.match(req.note,/did not verify/);});
 // 7. Bidi and control characters never reach what a human reads.
 await check('no bidi or control characters in record',()=>{
  for(const v of [req.summary,req.text,req.target])assert.doesNotMatch(v,/[\p{Cc}\p{Cf}]/u,JSON.stringify(v));});
 // The same node asking again gets the same request.
 r=await send({target,text:'again'},'neo:white');assert.equal(r.status,202);assert.equal(r.json.requestId,id);
 // 7. A held send leaves a feed entry (no PIN in it).
 await check('feed entry for a held send',async()=>{
  const ev=(await feed()).filter(e=>e.route==='consent');
  assert.ok(ev.some(e=>e.state==='consent-required'&&e.from==='neo:white'&&e.target===target),JSON.stringify(ev).slice(0,300));
  assert.ok(!JSON.stringify(ev).includes(pin));});
 // Inbox sends are gated the same way.
 r=await send({target,text:'inbox try',inbox:true},'neo:white');assert.equal(r.status,202,r.text);
 await check('feed and record stay well-formed with a lone surrogate (held send)',async()=>{
  const q=await send({target,text:'x\ud800y'},'neo:surrogate');assert.equal(q.status,202,q.text);const raw=await rawFeed();assert.doesNotMatch(raw,/\\ud[89a-f][0-9a-f]{2}/i,raw.slice(0,300));
  const rec=pendingJson().find(p=>p.id===q.json.requestId);assert.doesNotMatch(JSON.stringify(rec),/\\ud[89a-f][0-9a-f]{2}/i);});
 // Malformed sender: 400, no request.
 const before=pendingJson().length;
 for(const bad of ['white','neo:','neo:wh ite','neo:'+'x'.repeat(65),':white']){r=await send({target,text:'x'},bad);assert.equal(r.status,400,bad+' '+r.text);assert.equal(r.json.error,'invalid_sender');}
 assert.equal(pendingJson().length,before);
 // 3. Every other delivery path.
 await check('MCP herdr_send gated',async()=>{
  writeFileSync(calls,'');
  let m=await mcp('herdr_send',{target,text:'via mcp'});assert.match(m.text,/sender_required/,m.text);
  m=await mcp('herdr_send',{target,text:'via mcp'},'neo:mcpdude');assert.match(m.text,/consent-required/,m.text);
  m=await mcp('herdr_send',{target,text:'via mcp',inbox:true},'neo:mcpdude');assert.match(m.text,/consent-required/,m.text);
  assert.deepEqual(prompts(),[]);});
 await check('/api/wake task gated',async()=>{
  r=await post('/api/wake',{target:'anything',task:'fix-it'});assert.equal(r.status,400,r.text);assert.equal(r.json.error,'sender_required');
  r=await post('/api/wake',{target:'anything',task:'fix-it'},'neo:wakeman');assert.equal(r.status,202,r.text);assert.equal(r.json.state,'consent-required');});
 await check('every wake gated, with or without a task',async()=>{
  for(const body of [{target:'anything'},{target:'anything',task:null},{target:'anything',task:''}]){r=await post('/api/wake',body);assert.equal(r.status,400,JSON.stringify(body)+r.text);assert.equal(r.json.error,'sender_required');}
  r=await post('/api/wake',{target:'anything'},'neo:wakeman2');assert.equal(r.status,202,r.text);});
 await check('hints name a port, the MCP route and a non-self sender',async()=>{
  const m=await mcp('herdr_send',{target,text:'x'});assert.ok(m.text.includes(url+'/mcp'),m.text.slice(0,500));assert.ok(m.text.includes('maw trust add')&&!m.text.includes('operator:fixture-node'),m.text.slice(0,500));
  r=await post('/api/wake',{target:'anything',task:'t'});assert.ok(r.json.hint.includes(url+'/api/wake')&&r.json.hint.includes('"task"'),r.json.hint);});
 await check('MCP herdr_wake task gated',async()=>{
  const m=await mcp('herdr_wake',{target:'anything',task:'fix-it'});assert.match(m.text,/sender_required/,m.text);});
 await check('WebSocket send refused',async()=>{
  writeFileSync(calls,'');const m=await wsSend({type:'send',target,text:'via ws'});
  assert.equal(m.type,'error',JSON.stringify(m));assert.equal(m.error,'consent_gate_refuses_socket_writes');assert.deepEqual(prompts(),[]);});
 await check('WebSocket wake refused',async()=>{
  const m=await wsSend({type:'wake',target});assert.equal(m.error,'consent_gate_refuses_socket_writes',JSON.stringify(m));});
 await check('pty refused',async()=>{
  const t=await ticket('/ws/pty');assert.equal(t.status,403,await t.text());
  const w=await fetch(url+'/ws/pty',{headers:{Origin:url,Upgrade:'websocket',Connection:'Upgrade','Sec-WebSocket-Key':'AAAAAAAAAAAAAAAAAAAAAA==','Sec-WebSocket-Version':'13'}});assert.equal(w.status,403);});
 // A trust entry in the maw trust / maw consent file format lets the peer through (object form).
 writeFileSync(trustFile,JSON.stringify({version:1,trust:{'white→fixture-node:hey':{from:'white',to:'fixture-node',action:'hey',approvedAt:new Date().toISOString(),approvedBy:'human',requestId:id}},pairs:[]}),{mode:0o600});
 r=await send({target,text:'now trusted'},'neo:white');assert.equal(r.status,200,r.text);assert.equal(r.json.state,'delivered');assert.equal(prompts().length>0,true);
 // A trusted node still cannot send with no sender.
 await check('trusted world still needs a sender',async()=>{r=await send({target,text:'no sender, trusted world'});assert.equal(r.status,400);});
 // A pair entry works too, in either order, and a different peer is still held.
 writeFileSync(trustFile,JSON.stringify([{sender:'fixture-node',target:'black',addedAt:new Date().toISOString()}]),{mode:0o600});
 r=await send({target,text:'by pair'},'trin:black');assert.equal(r.status,200,r.text);
 r=await send({target,text:'still unknown'},'neo:white');assert.equal(r.status,202,r.text);
 // A trust file that is not valid JSON trusts nobody.
 writeFileSync(trustFile,'{not json',{mode:0o600});writeFileSync(calls,'');
 r=await send({target,text:'corrupt trust'},'trin:black');assert.equal(r.status,202,r.text);assert.deepEqual(prompts(),[]);
 rmSync(trustFile);

 // 5. After approve or reject (the core plugin rewrites status and never deletes) the PIN file goes.
 for(const f of readdirSync(pendingDir))rmSync(join(pendingDir,f));
 await check('PIN file swept after approve and reject',async()=>{
  const ids=[];for(const n of ['ok1','no1','wait1']){const q=await send({target,text:'t'},'p:'+n);assert.equal(q.status,202,q.text);ids.push([n,q.json.requestId]);}
  const set=(i,status)=>{const f=join(pendingDir,i+'.json');writeFileSync(f,JSON.stringify({...JSON.parse(readFileSync(f,'utf8')),status}),{mode:0o600});};
  set(ids[0][1],'approved');set(ids[1][1],'rejected');
  const q=await send({target,text:'t'},'p:other');assert.equal(q.status,202,q.text);
  const names=readdirSync(pendingDir);
  assert.ok(!names.includes(ids[0][1]+'.pin'),'PIN of approved request still on disk');assert.ok(!names.includes(ids[1][1]+'.pin'),'PIN of rejected request still on disk');
  assert.ok(names.includes(ids[2][1]+'.pin'),'PIN of a request still waiting must stay');
  assert.ok(names.includes(ids[0][1]+'.json'),'decided record stays for maw consent list');
  // The decided record goes after an hour.
  const old=new Date(Date.now()-2*3600e3);utimesSync(join(pendingDir,ids[0][1]+'.json'),old,old);
  await send({target,text:'t'},'p:other2');assert.ok(!readdirSync(pendingDir).includes(ids[0][1]+'.json'),'decided record not swept after an hour');});
 await check('a fresh PIN file with no request yet is not swept, an old one is',async()=>{
  const fresh=join(pendingDir,'f'.repeat(24)+'.pin');writeFileSync(fresh,'ABCDEF\n',{mode:0o600});
  await send({target,text:'t'},'p:sweeper1');assert.ok(readdirSync(pendingDir).includes('f'.repeat(24)+'.pin'),'fresh orphan PIN swept');
  const old=new Date(Date.now()-60e3);utimesSync(fresh,old,old);
  await send({target,text:'t'},'p:sweeper2');assert.ok(!readdirSync(pendingDir).includes('f'.repeat(24)+'.pin'),'old orphan PIN kept');});
 await check('held wake shows wake and its task, says "wake again", is its own request',async()=>{
  for(const f of readdirSync(pendingDir))rmSync(join(pendingDir,f));
  const w=await post('/api/wake',{target:'anything',task:'fix-it'},'neo:wk');assert.equal(w.status,202,w.text);assert.match(w.json.detail,/then wake again/);
  const rec=pendingJson().find(p=>p.id===w.json.requestId);assert.ok(rec.summary.startsWith('wake task "fix-it"'),rec.summary);assert.equal(rec.kind,'wake');
  const s=await send({target,text:'a send'},'neo:wk');assert.equal(s.status,202,s.text);assert.notEqual(s.json.requestId,w.json.requestId,'a pending wake absorbed a send');assert.match(s.json.detail,/then send again/);
  const w2=await post('/api/wake',{target:'anything',task:'fix-it'},'neo:wk');assert.equal(w2.json.requestId,w.json.requestId);
  assert.match(rec.note,/send and wake alike/);});
 await check('a pending request with no PIN is replaced, and swept once old',async()=>{
  for(const f of readdirSync(pendingDir))rmSync(join(pendingDir,f));
  const a=await send({target,text:'t'},'neo:nopin');assert.equal(a.status,202);
  rmSync(join(pendingDir,a.json.requestId+'.pin'));
  const b=await send({target,text:'t'},'neo:nopin');assert.equal(b.status,202,b.text);assert.notEqual(b.json.requestId,a.json.requestId,'same id returned for a request that cannot be approved');
  assert.ok(readdirSync(pendingDir).includes(b.json.requestId+'.pin'));assert.ok(!readdirSync(pendingDir).includes(a.json.requestId+'.json'));
  const c=await send({target,text:'t'},'neo:nopin2');rmSync(join(pendingDir,c.json.requestId+'.pin'));const old=new Date(Date.now()-60e3);utimesSync(join(pendingDir,c.json.requestId+'.json'),old,old);
  await send({target,text:'t'},'neo:sweeper3');assert.ok(!readdirSync(pendingDir).includes(c.json.requestId+'.json'),'pin-less pending request kept');});
 await check('hint URL comes from the listen address, not the Host header',async()=>{
  const q=await fetch(url+'/api/send',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,Host:'localhost:9'},body:JSON.stringify({target,text:'x'})});
  const j=await q.json();assert.ok(j.hint&&j.hint.includes(url+'/api/send')&&!j.hint.includes('localhost:9'),JSON.stringify(j).slice(0,300));});

 // 4. One token holder inventing names cannot starve a configured peer: 10 slots for unnamed nodes.
 for(const f of readdirSync(pendingDir))rmSync(join(pendingDir,f));
 let unnamedOk=0;for(let i=0;i<10;i++){r=await send({target,text:'fill'},'p:peer'+i);if(r.status===202)unnamedOk++;}
 r=await send({target,text:'over'},'p:peer-extra');
 await check('unnamed nodes capped below the global cap',()=>{assert.equal(unnamedOk,10);assert.equal(r.status,429,r.text);assert.equal(r.json.error,'consent_capacity_reached');assert.equal(r.json.hint,'maw consent list');});
 await check('configured peer still gets a slot at the unnamed cap',async()=>{
  const a=await send({target,text:'hi'},'ann:anchor');assert.equal(a.status,202,a.text);const b=await send({target,text:'hi'},'ann:anchor2');assert.equal(b.status,202,b.text);});
 // The same node is still answered with its existing request at the cap.
 r=await send({target,text:'fill'},'p:peer3');assert.equal(r.status,202);
 // Expiry: an expired request stops counting and is swept, with its sidecar.
 const old=pendingJson().find(q=>q.from==='peer0');
 const {name:_n,...oldBody}=old;writeFileSync(join(pendingDir,old.name),JSON.stringify({...oldBody,expiresAt:new Date(Date.now()-1000).toISOString()}),{mode:0o600});
 r=await send({target,text:'after expiry'},'p:peer-extra');assert.equal(r.status,202,r.text);
 assert.equal(pendingJson().some(q=>q.id===old.id),false);assert.equal(readdirSync(pendingDir).includes(old.id+'.pin'),false);
 // The server log never held a PIN or the token.
 for(const f of readdirSync(pendingDir).filter(n=>n.endsWith('.pin'))){assert.ok(!logText.includes(readFileSync(join(pendingDir,f),'utf8').trim()),'PIN in server log');}
 assert.ok(!logText.includes(token));
 // Peers known only from peers.json (no namedPeers key in the maw config) count as configured peers.
 await stop();
 for(const f of readdirSync(pendingDir))rmSync(join(pendingDir,f));
 writeFileSync(join(configDir,'maw.config.50.json'),JSON.stringify({node:'fixture-node',oracle:'server-oracle'}));
 writeFileSync(peersFile,JSON.stringify({version:1,peers:{anchor:{url:'http://127.0.0.1:9'}}}),{mode:0o600});
 await start('--require-consent');
 await check('peers.json peer keeps a slot when unnamed slots are full',async()=>{
  for(let i=0;i<10;i++){r=await send({target,text:'fill'},'p:peerj'+i);assert.equal(r.status,202,r.text);}
  r=await send({target,text:'over'},'p:peer-extra');assert.equal(r.status,429,r.text);
  r=await send({target,text:'hi'},'ann:anchor');assert.equal(r.status,202,r.text);});
 await stop();
 if(failures.length){console.error('FAILED CHECKS:\n - '+failures.join('\n - '));process.exitCode=1;throw Error(failures.length+' consent checks failed');}
 console.log('PASS consent: flag off unchanged; flag on refuses no sender, no own-node exemption, gates send/inbox/MCP/wake task, refuses socket writes and pty, record shows text and target, display cleaned, feed entry, PIN swept after decision, unnamed cap leaves room for configured peers');
}finally{await stop();rmSync(home,{recursive:true,force:true});}
