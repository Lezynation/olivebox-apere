// Test-only: replaces Paystack and email with in-memory fakes, controlled over HTTP on FAKE_PORT. Never loaded by the application itself.
const http=require('node:http');const real=globalThis.fetch;const tx={},refunds=[];let id=1000,down=false;
globalThis.fetch=async(url,o={})=>{const u=String(url);if(!u.startsWith('https://api.paystack.co'))return real(url,o);
 const j=(s,d)=>new Response(JSON.stringify(d),{status:s,headers:{'content-type':'application/json'}});
 if(down)return j(503,{status:false,message:'down'});
 const p=u.slice('https://api.paystack.co'.length),b=o.body?JSON.parse(o.body):null;
 if(p==='/transaction/initialize'){tx[b.reference]={id:++id,reference:b.reference,amount:b.amount,currency:b.currency,status:'abandoned'};return j(200,{status:true,data:{authorization_url:'https://checkout.paystack.com/fake/'+b.reference,access_code:'ac'+id}});}
 if(p.startsWith('/transaction/verify/')){const t=tx[decodeURIComponent(p.split('/').pop())];return t?j(200,{status:true,data:t}):j(404,{status:false,message:'Transaction reference not found'});}
 if(p==='/refund'){refunds.push(b);return j(200,{status:true,data:{id:++id,status:'pending'}});}
 return j(404,{status:false});};
if(process.env.FAKE_PORT)http.createServer((q,r)=>{let s='';q.on('data',d=>s+=d);q.on('end',()=>{const b=s?JSON.parse(s):{};if(b.set)Object.assign(tx[b.set]||(tx[b.set]={}),b.v);if('down' in b)down=b.down;r.setHeader('content-type','application/json');r.end(JSON.stringify({tx,refunds}));});}).listen(+process.env.FAKE_PORT,'127.0.0.1').unref();
// fake mail: capture instead of sending
const nm=require(process.env.NM_PATH);const mails=[];nm.createTransport=()=>({sendMail:async m=>{if(process.env.MAIL_FAIL)throw new Error('smtp down');mails.push(m);require('node:fs').appendFileSync(process.env.MAIL_LOG,JSON.stringify(m)+'\n');}});
// The suite places far more orders than a person would, so the ten-minute order and payment limits are raised here (and only here).
const rlPath=require.resolve('express-rate-limit',{paths:[require('node:path').dirname(process.env.NM_PATH)]});const rl=require(rlPath);
const wrapped=o=>rl.rateLimit(o.windowMs===600000||o.windowMs===60000?{...o,limit:o.limit*50}:o);require.cache[rlPath].exports=wrapped;
