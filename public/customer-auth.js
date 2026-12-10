let authMode = 'signin';
let accountUser = null;
const safeText = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
function showStatus(message,kind='error'){const el=document.getElementById('authStatus');if(el){el.className='auth-status '+kind;el.textContent=message;}}
function safeRedirect(){const next=new URLSearchParams(location.search).get('next');if(next==='checkout')return 'index.html?checkout=1';if(next==='track')return 'index.html?tab=track';return 'index.html';}
function setAuthMode(mode){authMode=mode;renderAuth();}
function toggleAuthPassword(id,button){const input=document.getElementById(id);if(!input)return;const visible=input.type==='password';input.type=visible?'text':'password';button.textContent=visible?'Hide':'Show';button.setAttribute('aria-label',visible?'Hide password':'Show password');}
function finishSignIn(user){accountUser=user;window.oliveboxCustomer=user;location.replace(safeRedirect());}
function renderAuth(){
 const target=document.getElementById('accountContent');
 if(accountUser){
  target.innerHTML=`<div class="auth-overline">YOUR OLIVE BOX ACCOUNT</div><h2>Welcome, ${safeText((accountUser.name||'there').split(' ')[0])}.</h2><p class="auth-subtitle">You're signed in. Your account is ready for your next order.</p><div class="account-summary"><div class="account-summary-card"><strong>Account details</strong><span>${safeText(accountUser.name)}</span><span>${safeText(accountUser.email)}</span><span>${safeText(accountUser.phone||'Phone number not added')}</span></div><a class="btn primary auth-submit" href="index.html">Continue shopping <span>→</span></a><a class="btn auth-submit" href="index.html?tab=track">View my orders <span>→</span></a><button class="btn block" type="button" onclick="customerSignOut()">Sign out</button></div>`;
  return;
 }
 const isSignIn=authMode==='signin';
 target.innerHTML=`<div class="auth-overline">YOUR OLIVE BOX ACCOUNT</div>
  <div class="auth-tabs" role="tablist" aria-label="Account access"><button type="button" class="auth-tab ${isSignIn?'active':''}" role="tab" aria-selected="${isSignIn}" onclick="setAuthMode('signin')">Sign in</button><button type="button" class="auth-tab ${!isSignIn?'active':''}" role="tab" aria-selected="${!isSignIn}" onclick="setAuthMode('signup')">Create account</button></div>
  <h2>${isSignIn?'Welcome back.':'Let’s get you started.'}</h2><p class="auth-subtitle">${isSignIn?'Sign in to manage your details, place orders and follow your deliveries.':'Create your Olive Box account for a smoother household shopping experience.'}</p>
  <form id="customerAuthForm" class="auth-form" novalidate>
   ${!isSignIn?`<div class="field"><label for="customerName">Full name</label><input id="customerName" name="name" autocomplete="name" placeholder="Your full name" required></div>`:''}
   <div class="field"><label for="customerEmail">Email address</label><input id="customerEmail" name="email" type="email" autocomplete="email" placeholder="you@example.com" required></div>
   ${!isSignIn?`<div class="field"><label for="customerPhone">Phone number</label><input id="customerPhone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="080 0000 0000" required></div>`:''}
   <div class="field"><label for="customerPassword">Password</label><div class="password-wrap"><input id="customerPassword" name="password" type="password" autocomplete="${isSignIn?'current-password':'new-password'}" placeholder="${isSignIn?'Enter your password':'At least 10 characters'}" minlength="10" required><button type="button" class="password-toggle" onclick="toggleAuthPassword('customerPassword',this)">Show</button></div></div>
   ${!isSignIn?`<div class="field"><label for="customerConfirmPassword">Confirm password</label><div class="password-wrap"><input id="customerConfirmPassword" name="confirmPassword" type="password" autocomplete="new-password" placeholder="Enter your password again" minlength="10" required><button type="button" class="password-toggle" onclick="toggleAuthPassword('customerConfirmPassword',this)">Show</button></div></div>`:''}
   <div id="authStatus" class="auth-status" role="alert" aria-live="polite"></div><button class="btn primary auth-submit" type="submit">${isSignIn?'Sign in to Olive Box':'Create my account'} <span aria-hidden="true">→</span></button>
  </form><div class="auth-help"><span class="auth-help-icon">i</span><span>${isSignIn?'Password recovery will be added before public launch.':'By creating an account, you agree to receive service-related updates. Privacy terms will be presented before launch.'}</span></div>`;
 document.getElementById('customerAuthForm').addEventListener('submit',handleAuthSubmit);
}
async function handleAuthSubmit(event){
 event.preventDefault();const form=event.currentTarget,data=new FormData(form),email=String(data.get('email')||'').trim().toLowerCase(),password=String(data.get('password')||'');
 if(!/^\S+@\S+\.\S+$/.test(email)){showStatus('Enter a valid email address.');return;}
 if(password.length<10){showStatus('Use a password with at least 10 characters.');return;}
 const submit=form.querySelector('[type="submit"]');submit.disabled=true;submit.textContent=authMode==='signin'?'Signing in…':'Creating account…';
 try{
  let result;
  if(authMode==='signup'){
   const name=String(data.get('name')||'').trim(),phone=String(data.get('phone')||'').trim(),confirm=String(data.get('confirmPassword')||'');
   if(name.length<2)throw new Error('Enter your full name.');
   if(phone.replace(/\D/g,'').length<7)throw new Error('Enter a valid phone number.');
   if(password!==confirm)throw new Error('Your passwords do not match.');
   result=await OBAPI.request('/api/auth/customer/register',{method:'POST',body:{name,email,phone,password}});
  }else result=await OBAPI.request('/api/auth/customer/login',{method:'POST',body:{email,password}});
  finishSignIn(result.user);
 }catch(error){showStatus(error.message||'We could not complete sign in. Please try again.');submit.disabled=false;submit.innerHTML=(authMode==='signin'?'Sign in to Olive Box':'Create my account')+' <span aria-hidden="true">→</span>';}
}
async function customerSignOut(){try{await OBAPI.request('/api/auth/logout',{method:'POST'});}catch(e){console.warn(e);}accountUser=null;window.oliveboxCustomer=null;authMode='signin';renderAuth();}
async function initCustomerAuth(){
 document.getElementById('year').textContent=new Date().getFullYear();
 const target=document.getElementById('accountContent');target.innerHTML='<p>Loading your account…</p>';
 try{const result=await OBAPI.request('/api/auth/me');accountUser=result.user&&result.user.role==='customer'?result.user:null;window.oliveboxCustomer=accountUser;const params=new URLSearchParams(location.search);if(accountUser&&(params.get('next')==='checkout'||params.get('next')==='track'))location.replace(safeRedirect());else renderAuth();}
 catch(error){target.innerHTML='<div class="auth-overline">YOUR OLIVE BOX ACCOUNT</div><h2>Account service unavailable.</h2><p class="auth-subtitle">Please refresh the page. If the problem continues, contact the Olive Box team.</p>';console.error('Account initialisation failed:',error);}
}
initCustomerAuth();
