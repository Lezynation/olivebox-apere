const ACCOUNT_STORE_KEY = 'olivebox-customer-accounts-v1';
const CUSTOMER_SESSION_KEY = 'olivebox-customer-session-v1';
let authMode = 'signin';

const safeText = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
function readAccounts(){try{return JSON.parse(localStorage.getItem(ACCOUNT_STORE_KEY)||'[]')||[];}catch(e){return [];}}
function readSession(){try{return JSON.parse(localStorage.getItem(CUSTOMER_SESSION_KEY)||'null');}catch(e){return null;}}
function showStatus(message,kind='error'){
 const el=document.getElementById('authStatus');
 if(!el)return;
 el.className='auth-status '+kind;
 el.textContent=message;
}
function randomHex(length=16){const bytes=new Uint8Array(length);crypto.getRandomValues(bytes);return [...bytes].map(x=>x.toString(16).padStart(2,'0')).join('');}
async function passwordDigest(password,salt){
 if(!window.crypto?.subtle)throw new Error('Secure browser cryptography is unavailable. Open this project through the local server shown in the README.');
 const encoder=new TextEncoder();
 const baseKey=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);
 const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt:encoder.encode(salt),iterations:120000,hash:'SHA-256'},baseKey,256);
 return [...new Uint8Array(bits)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
function safeRedirect(){const next=new URLSearchParams(location.search).get('next');if(next==='checkout')return 'index.html?checkout=1';if(next==='track')return 'index.html?tab=track';return 'index.html';}
function finishSignIn(account){
 localStorage.setItem(CUSTOMER_SESSION_KEY,JSON.stringify({id:account.id,name:account.name,email:account.email,phone:account.phone,signedInAt:new Date().toISOString()}));
 location.replace(safeRedirect());
}
function setAuthMode(mode){authMode=mode;renderAuth();}
function toggleAuthPassword(id,button){const input=document.getElementById(id);if(!input)return;const visible=input.type==='password';input.type=visible?'text':'password';button.textContent=visible?'Hide':'Show';button.setAttribute('aria-label',visible?'Hide password':'Show password');}
function renderAuth(){
 const session=readSession();
 const target=document.getElementById('accountContent');
 if(session){
  target.innerHTML=`<div class="auth-overline">YOUR OLIVE BOX ACCOUNT</div><h2>Welcome, ${safeText((session.name||'there').split(' ')[0])}.</h2><p class="auth-subtitle">You're signed in. Your account is ready for your next order.</p><div class="account-summary"><div class="account-summary-card"><strong>Account details</strong><span>${safeText(session.name)}</span><span>${safeText(session.email)}</span><span>${safeText(session.phone||'Phone number not added')}</span></div><a class="btn primary auth-submit" href="index.html">Continue shopping <span>→</span></a><a class="btn auth-submit" href="index.html?tab=track">View my orders <span>→</span></a><button class="btn block" type="button" onclick="customerSignOut()">Sign out</button></div><p class="auth-legal">Prototype account: your profile is saved in this browser only. It is not yet connected to a cloud account service.</p>`;
  return;
 }
 const isSignIn=authMode==='signin';
 target.innerHTML=`<div class="auth-overline">YOUR OLIVE BOX ACCOUNT</div>
  <div class="auth-tabs" role="tablist" aria-label="Account access">
   <button type="button" class="auth-tab ${isSignIn?'active':''}" role="tab" aria-selected="${isSignIn}" onclick="setAuthMode('signin')">Sign in</button>
   <button type="button" class="auth-tab ${!isSignIn?'active':''}" role="tab" aria-selected="${!isSignIn}" onclick="setAuthMode('signup')">Create account</button>
  </div>
  <h2>${isSignIn?'Welcome back.':'Let’s get you started.'}</h2>
  <p class="auth-subtitle">${isSignIn?'Sign in to manage your details, place orders and follow your deliveries.':'Create your Olive Box account for a smoother household shopping experience.'}</p>
  <form id="customerAuthForm" class="auth-form" novalidate>
   ${!isSignIn?`<div class="field"><label for="customerName">Full name</label><input id="customerName" name="name" autocomplete="name" placeholder="Your full name" required></div>`:''}
   <div class="field"><label for="customerEmail">Email address</label><input id="customerEmail" name="email" type="email" autocomplete="email" placeholder="you@example.com" required></div>
   ${!isSignIn?`<div class="field"><label for="customerPhone">Phone number</label><input id="customerPhone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="080 0000 0000" required></div>`:''}
   <div class="field"><label for="customerPassword">Password</label><div class="password-wrap"><input id="customerPassword" name="password" type="password" autocomplete="${isSignIn?'current-password':'new-password'}" placeholder="${isSignIn?'Enter your password':'At least 8 characters'}" minlength="8" required><button type="button" class="password-toggle" onclick="toggleAuthPassword('customerPassword',this)">Show</button></div></div>
   ${!isSignIn?`<div class="field"><label for="customerConfirmPassword">Confirm password</label><div class="password-wrap"><input id="customerConfirmPassword" name="confirmPassword" type="password" autocomplete="new-password" placeholder="Enter your password again" minlength="8" required><button type="button" class="password-toggle" onclick="toggleAuthPassword('customerConfirmPassword',this)">Show</button></div></div>`:''}
   <div id="authStatus" class="auth-status" role="alert" aria-live="polite"></div>
   <button class="btn primary auth-submit" type="submit">${isSignIn?'Sign in to Olive Box':'Create my account'} <span aria-hidden="true">→</span></button>
  </form>
  ${isSignIn?`<div class="auth-help"><span class="auth-help-icon">i</span><span>Forgot your password? Password recovery will be available when customer accounts are connected to the live service.</span></div>`:`<div class="auth-help"><span class="auth-help-icon">i</span><span>By creating an account, you agree to receive order-related updates. Privacy and terms will be added before public launch.</span></div>`}
  <p class="auth-legal">Prototype only: customer accounts are stored in this browser. Do not use a real or reused password. Production authentication must be connected before launch.</p>`;
 const form=document.getElementById('customerAuthForm');
 form.addEventListener('submit',handleAuthSubmit);
}
async function handleAuthSubmit(event){
 event.preventDefault();
 const form=event.currentTarget;const data=new FormData(form);
 const email=String(data.get('email')||'').trim().toLowerCase();
 const password=String(data.get('password')||'');
 if(!email||!/^\S+@\S+\.\S+$/.test(email)){showStatus('Enter a valid email address.');return;}
 if(password.length<8){showStatus('Use a password with at least 8 characters.');return;}
 const submit=form.querySelector('[type="submit"]');submit.disabled=true;submit.textContent=authMode==='signin'?'Signing in…':'Creating account…';
 try{
  const accounts=readAccounts();
  if(authMode==='signup'){
   const name=String(data.get('name')||'').trim();const phone=String(data.get('phone')||'').trim();const confirm=String(data.get('confirmPassword')||'');
   if(name.length<2){showStatus('Enter your full name.');return;}
   if(phone.replace(/\D/g,'').length<7){showStatus('Enter a valid phone number.');return;}
   if(password!==confirm){showStatus('Your passwords do not match.');return;}
   if(accounts.some(a=>a.email===email)){showStatus('An account with this email already exists. Sign in instead.');return;}
   const salt=randomHex(16);const hash=await passwordDigest(password,salt);
   const account={id:'CUS-'+Date.now().toString(36).toUpperCase(),name,email,phone,passwordSalt:salt,passwordHash:hash,createdAt:new Date().toISOString()};
   accounts.push(account);localStorage.setItem(ACCOUNT_STORE_KEY,JSON.stringify(accounts));finishSignIn(account);return;
  }
  const account=accounts.find(a=>a.email===email);
  if(!account){showStatus('We could not find an account with that email. Create an account to get started.');return;}
  const hash=await passwordDigest(password,account.passwordSalt);
  if(hash!==account.passwordHash){showStatus('That password does not match this account. Please try again.');return;}
  finishSignIn(account);
 }catch(error){showStatus(error.message||'Something went wrong. Please try again.');}
 finally{if(document.body.contains(submit)){submit.disabled=false;submit.textContent=authMode==='signin'?'Sign in to Olive Box':'Create my account';submit.innerHTML=(authMode==='signin'?'Sign in to Olive Box':'Create my account')+' <span aria-hidden="true">→</span>';}}
}
function customerSignOut(){localStorage.removeItem(CUSTOMER_SESSION_KEY);authMode='signin';renderAuth();}
document.getElementById('year').textContent=new Date().getFullYear();
const params=new URLSearchParams(location.search);
if(readSession()&&(params.get('next')==='checkout'||params.get('next')==='track'))location.replace(safeRedirect());
else renderAuth();
