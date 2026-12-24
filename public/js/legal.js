'use strict';
OB.request('/api/v2/public/info').then(i => {
  const contact = [i.supportPhone, i.supportEmail].filter(Boolean).join(' or '), pending = `This document is being finalised. ${contact ? `Contact us on ${contact} with any question.` : ''}`;
  document.getElementById('termsBody').textContent = i.termsText || pending; document.getElementById('privacyBody').textContent = i.privacyText || pending;
  document.querySelector(location.pathname === '/privacy' ? '#privacy' : '#terms').scrollIntoView();
}).catch(e => { document.getElementById('termsBody').textContent = document.getElementById('privacyBody').textContent = e.message; });
