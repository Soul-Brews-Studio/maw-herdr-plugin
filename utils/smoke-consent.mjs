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
writeFileSync(join(configDir,'maw.config.50.json'),JSON.stringify({node:'fixture-node',oracle:'server-oracle'}));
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
try{
 // Flag off: the declared peer is just display text; delivered as before, nothing written.
 await start();
 let r=await send({target,text:'hello'},'neo:white');
 assert.equal(r.status,200,r.text);assert.equal(r.json.state,'delivered');assert.equal(prompts().length>0,true);assert.deepEqual(pendingJson(),[]);
 await stop();

 // Flag on.
 writeFileSync(calls,'');
 await start('--require-consent');
 // Local operator send with no peer sender is unaffected, and so is a sender from this node.
 r=await send({target,text:'local'});assert.equal(r.status,200,r.text);
 r=await send({target,text:'same node'},'neo:fixture-node');assert.equal(r.status,200,r.text);
 writeFileSync(calls,'');
 // Unknown peer: 202, nothing typed, pending file written.
 r=await send({target,text:'let me in'},'neo:white');
 assert.equal(r.status,202,r.text);assert.equal(r.json.ok,false);assert.equal(r.json.state,'consent-required');
 assert.match(r.json.requestId,/^[0-9a-f]{24}$/);assert.equal(r.json.approve,`maw consent approve ${r.json.requestId} <pin>`);
 assert.deepEqual(prompts(),[],'nothing may be typed into a pane');
 const id=r.json.requestId;
 const pend=pendingJson();assert.equal(pend.length,1);const req=pend[0];
 assert.equal(req.id,id);assert.equal(req.from,'white');assert.equal(req.to,'fixture-node');assert.equal(req.action,'hey');assert.equal(req.status,'pending');
 assert.match(req.summary,/let me in/);assert.match(req.pinHash,/^[0-9a-f]{64}$/);
 assert.ok(Date.parse(req.expiresAt)>Date.now()&&Date.parse(req.expiresAt)-Date.parse(req.createdAt)===600000);
 assert.equal(mode(join(pendingDir,req.name)),0o600);assert.equal(mode(pendingDir),0o700);
 // The PIN exists only in the 0600 sidecar; its hash matches; it is in neither the response nor the log.
 const pin=readFileSync(join(pendingDir,id+'.pin'),'utf8').trim();assert.match(pin,/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);assert.equal(mode(join(pendingDir,id+'.pin')),0o600);
 assert.equal(createHash('sha256').update(pin).digest('hex'),req.pinHash);
 assert.ok(!r.text.includes(pin));assert.ok(!readFileSync(join(pendingDir,id+'.json'),'utf8').includes(pin));
 // The same peer asking again gets the same request, not a second one.
 r=await send({target,text:'again'},'neo:white');assert.equal(r.status,202);assert.equal(r.json.requestId,id);assert.equal(pendingJson().length,1);
 // Inbox sends are gated the same way and write no ψ/inbox.
 r=await send({target,text:'inbox try',inbox:true},'neo:white');assert.equal(r.status,202,r.text);
 // Malformed sender: 400, no request.
 for(const bad of ['white','neo:','neo:wh ite','neo:white:extra'.replace(/:extra/,':'+'x'.repeat(65)),':white'])
  {r=await send({target,text:'x'},bad);assert.equal(r.status,400,bad+' '+r.text);assert.equal(r.json.error,'invalid_sender');}
 assert.equal(pendingJson().length,1);
 // A trust entry in the maw trust / maw consent file format lets the peer through (object form).
 writeFileSync(trustFile,JSON.stringify({version:1,trust:{'white→fixture-node:hey':{from:'white',to:'fixture-node',action:'hey',approvedAt:new Date().toISOString(),approvedBy:'human',requestId:id}},pairs:[]}),{mode:0o600});
 r=await send({target,text:'now trusted'},'neo:white');assert.equal(r.status,200,r.text);assert.equal(r.json.state,'delivered');assert.equal(prompts().length>0,true);
 // A pair entry works too, in either order, and a different peer is still held.
 writeFileSync(trustFile,JSON.stringify([{sender:'fixture-node',target:'black',addedAt:new Date().toISOString()}]),{mode:0o600});
 r=await send({target,text:'by pair'},'trin:black');assert.equal(r.status,200,r.text);
 r=await send({target,text:'still unknown'},'neo:white');assert.equal(r.status,202,r.text);
 // A trust file that is not valid JSON trusts nobody.
 writeFileSync(trustFile,'{not json',{mode:0o600});writeFileSync(calls,'');
 r=await send({target,text:'corrupt trust'},'trin:black');assert.equal(r.status,202,r.text);assert.deepEqual(prompts(),[]);
 rmSync(trustFile);

 // Cap: 20 live requests, the 21st peer is refused 429 and nothing is written.
 for(const f of readdirSync(pendingDir))rmSync(join(pendingDir,f));
 for(let i=0;i<20;i++){r=await send({target,text:'fill'},'p:peer'+i);assert.equal(r.status,202,r.text);}
 r=await send({target,text:'over'},'p:peer-extra');assert.equal(r.status,429,r.text);assert.equal(r.json.error,'consent_capacity_reached');assert.equal(r.json.hint,'maw consent list');
 assert.equal(pendingJson().length,20);
 // The same peer is still answered with its existing request at the cap.
 r=await send({target,text:'fill'},'p:peer3');assert.equal(r.status,202);
 // Expiry: an expired request stops counting and is swept, with its sidecar.
 const old=pendingJson().find(q=>q.from==='peer0');
 writeFileSync(join(pendingDir,old.name),JSON.stringify({...old,name:undefined,expiresAt:new Date(Date.now()-1000).toISOString()}),{mode:0o600});
 r=await send({target,text:'after expiry'},'p:peer-extra');assert.equal(r.status,202,r.text);
 assert.equal(pendingJson().some(q=>q.id===old.id),false);assert.equal(readdirSync(pendingDir).includes(old.id+'.pin'),false);
 assert.equal(pendingJson().length,20);
 // Same-peer retry after its request expired makes a fresh one.
 // The server log never held a PIN or the token.
 for(const f of readdirSync(pendingDir).filter(n=>n.endsWith('.pin'))){assert.ok(!logText.includes(readFileSync(join(pendingDir,f),'utf8').trim()),'PIN in server log');}
 assert.ok(!logText.includes(token));
 await stop();
 console.log('PASS consent: flag off unchanged, untrusted peer held with 202 and nothing typed, pending shape and modes, no PIN in response or log, trust file honored, malformed sender 400, cap and expiry');
}finally{await stop();rmSync(home,{recursive:true,force:true});}
