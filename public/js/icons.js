'use strict';
(() => {
  const P = {
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>', basket: '<path d="M4 10h16l-1.6 9.2a1 1 0 0 1-1 .8H6.6a1 1 0 0 1-1-.8zM8 10l3-6M16 10l-3-6M10 14v3M14 14v3"/>',
    shop: '<path d="M4 9.5V20h16V9.5M3 9l2-5h14l2 5a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0zM10 20v-5h4v5"/>', box: '<path d="M4 8v11a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V8M2.5 8h19M4 8l2.5-4M20 8l-2.5-4M9 12h6"/>',
    truck: '<path d="M2 6h12v11H2zM14 10h4l4 4v3h-8z"/><circle cx="7" cy="18" r="2"/><circle cx="17.5" cy="18" r="2"/>', person: '<circle cx="12" cy="8" r="4"/><path d="M4 21c.6-4.2 3.7-6 8-6s7.4 1.800 8 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>', close: '<path d="m6 6 12 12M18 6 6 18"/>', bin: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>', back: '<path d="M15 5l-7 7 7 7"/>',
    crate: '<path d="M3 8h18v11H3zM3 12h18M3 15.500h18M8 8v11M16 8v11M7 8c0-3 2-4.500 5-4.500S17 5 17 8"/>', info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.1"/>', alert: '<path d="M12 4 2.500 20h19zM12 10v4M12 17v.1"/>', check: '<path d="m5 13 4.500 4.500L19 7"/>',
    home: '<path d="M4 11 12 4l8 7v9H4z"/>', list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.1M4 12h.1M4 18h.1"/>', repeat: '<path d="M4 11a8 8 0 0 1 14-4l2 2M20 5v4h-4M20 13a8 8 0 0 1-14 4l-2-2M4 19v-4h4"/>', leaf: '<path d="M5 19C4 10 9 4 20 4c0 11-6 16-15 15zM5 19l7-7"/>', people: '<circle cx="9" cy="8" r="3.500"/><path d="M2.500 20c.5-3.700 2.900-5.500 6.500-5.500s6 1.800 6.500 5.500M16 5a3.500 3.500 0 0 1 0 6.500M18 15c2 .7 3.200 2.300 3.500 5"/>',
    pin: '<path d="M12 21s7-6 7-11.500A7 7 0 0 0 5 9.500C5 15 12 21 12 21z"/><circle cx="12" cy="9.500" r="2.500"/>', gear: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>', chat: '<path d="M4 5h16v11H9l-5 4z"/>', log: '<path d="M6 3h9l4 4v14H6zM9 11h7M9 15h7"/>', menu: '<path d="M4 7h16M4 12h16M4 17h16"/>', shield: '<path d="M12 3 4.500 6v6c0 4.500 3 7.500 7.500 9 4.500-1.500 7.500-4.500 7.500-9V6z"/>', share: '<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>'
  };
  const icon = name => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${P[name] || ''}</svg>`;
  window.OB = Object.assign(window.OB || {}, { icon, paintIcons: root => (root || document).querySelectorAll('[data-icon]').forEach(e => { e.outerHTML = icon(e.dataset.icon); }) });
  window.OB.paintIcons();
})();
