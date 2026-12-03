/* ============================================================
   GODAMBA Serviced Residence — booking flow
   Front end only. All availability and writes go through the
   Apps Script Web App in CONFIG.api (see api/Code.gs).
   ============================================================ */
'use strict';

/* ---------- CONFIG — the only block you edit after deploy ---------- */
const CONFIG = {
  // Paste the Apps Script Web App /exec URL here after deploying api/Code.gs.
  // Leave empty to run in DEMO mode (no server, nothing is saved).
  api: '',

  // UPI collection details for the payment QR.
  upi: {
    vpa: '',                      // e.g. 'godamba@okaxis' — REQUIRED before going live
    name: 'Godamba Serviced Residence'
  },

  rates: {
    room: 1000,                   // per bedroom, per night
    flat: 2700,                   // whole apartment, per night
    longMonthly: 24000,           // per bedroom, per month (28n+)
    extraMattress: 250
  },

  // Fraction of the total taken up front to hold the room. 1 = full amount.
  depositFraction: 1,

  maxRooms: 3,
  bedsPerFlat: 3,
  guestsPerRoom: 2
};

/* ---------- tiny helpers ---------- */
const $ = (id) => document.getElementById(id);
const fmt = (n) => '₹' + Number(n).toLocaleString('en-IN');
const DAY = 86400000;

function parseDate(v) {
  if (!v) return null;
  const d = new Date(v + 'T00:00:00');
  return isNaN(d) ? null : d;
}
function nightsBetween(a, b) {
  if (!a || !b) return 0;
  return Math.round((b - a) / DAY);
}
function todayISO() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function setMsg(el, text, kind) {
  el.textContent = text || '';
  el.className = 'bk__msg' + (kind ? ' ' + kind : '');
}

/* ---------- state ---------- */
const S = {
  step: 1,
  unit: 'room',
  rooms: 1,
  guests: 2,
  checkin: null,
  checkout: null,
  nights: 0,
  total: 0,
  deposit: 0,
  ref: null,
  held: false
};

/* ---------- pricing ---------- */
function price() {
  const n = S.nights;
  if (S.unit === 'flat') {
    S.total = CONFIG.rates.flat * n;
  } else if (S.unit === 'long') {
    const months = Math.max(1, Math.ceil(n / 28));
    S.total = CONFIG.rates.longMonthly * months * S.rooms;
  } else {
    S.total = CONFIG.rates.room * n * S.rooms;
  }
  S.deposit = Math.round(S.total * CONFIG.depositFraction);
  return S.total;
}

function quoteHTML() {
  const unitLabel = S.unit === 'flat'
    ? 'Whole apartment (3 bedrooms)'
    : S.unit === 'long'
      ? S.rooms + (S.rooms > 1 ? ' bedrooms' : ' bedroom') + ' — long stay'
      : S.rooms + (S.rooms > 1 ? ' bedrooms' : ' bedroom');

  const nightWord = S.nights === 1 ? 'night' : 'nights';
  const rate = S.unit === 'flat' ? CONFIG.rates.flat
    : S.unit === 'long' ? CONFIG.rates.longMonthly
      : CONFIG.rates.room;
  const rateLabel = S.unit === 'long' ? fmt(rate) + ' / bedroom / month' : fmt(rate) + ' / night';

  const inD = S.checkin.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
  const outD = S.checkout.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

  return '<dl>' +
    '<div><dt>' + unitLabel + '</dt><dd>' + rateLabel + '</dd></div>' +
    '<div><dt>Arriving</dt><dd>' + inD + ', from 1 pm</dd></div>' +
    '<div><dt>Leaving</dt><dd>' + outD + ', by 11 am</dd></div>' +
    '<div><dt>Length of stay</dt><dd>' + S.nights + ' ' + nightWord + '</dd></div>' +
    '<div><dt>Guests</dt><dd>' + S.guests + '</dd></div>' +
    '<div class="tot"><dt>Total</dt><dd>' + fmt(S.total) + '</dd></div>' +
    '</dl>';
}

/* ---------- steps ---------- */
function goStep(n) {
  S.step = n;
  document.querySelectorAll('.bk__step').forEach((el) => el.classList.remove('on'));
  $('step' + n).classList.add('on');
  document.querySelectorAll('.bk__prog li').forEach((li) => {
    const s = Number(li.dataset.s);
    li.classList.toggle('on', s === n);
    li.classList.toggle('did', s < n);
  });
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ---------- API ---------- */
function liveBookingEnabled() {
  return Boolean(CONFIG.api && CONFIG.upi.vpa);
}

async function api(action, payload) {
  if (!CONFIG.api) {
    // PREVIEW mode — the backend is not deployed. We must never let a real
    // guest believe a booking was taken, so this is surfaced on the page.
    await new Promise((r) => setTimeout(r, 450));
    if (action === 'availability') return { ok: true, available: true, demo: true, unitsFree: 3 };
    if (action === 'hold') return { ok: true, ref: 'PREVIEW-' + Math.floor(Math.random() * 9000 + 1000), demo: true };
    return { ok: true, demo: true };
  }
  const res = await fetch(CONFIG.api, {
    method: 'POST',
    // text/plain avoids a CORS preflight that Apps Script handles badly
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(Object.assign({ action: action }, payload))
  });
  if (!res.ok) throw new Error('Server returned ' + res.status);
  return res.json();
}

/* ---------- UPI ---------- */
function upiUri(amount, ref) {
  const p = new URLSearchParams({
    pa: CONFIG.upi.vpa,
    pn: CONFIG.upi.name,
    am: String(amount),
    cu: 'INR',
    tn: 'Godamba booking ' + ref
  });
  return 'upi://pay?' + p.toString();
}
function qrImageUrl(data) {
  // Rendered client-side by a public QR service; swap for a local lib if you
  // would rather not call out. Nothing identifying is sent beyond the UPI URI.
  return 'https://api.qrserver.com/v1/create-qr-code/?size=440x440&margin=0&data=' +
    encodeURIComponent(data);
}

/* ---------- validation ---------- */
function readStep1() {
  S.unit = (document.querySelector('input[name="unit"]:checked') || {}).value || 'room';
  S.rooms = Number($('rooms').value);
  S.guests = Number($('guests').value);
  S.checkin = parseDate($('checkin').value);
  S.checkout = parseDate($('checkout').value);
  S.nights = nightsBetween(S.checkin, S.checkout);
}

function validateStep1() {
  readStep1();
  if (!S.checkin || !S.checkout) return 'Please pick both dates.';
  if (S.checkin < parseDate(todayISO())) return 'The arrival date is in the past.';
  if (S.nights < 1) return 'The leaving date must be after the arrival date.';
  if (S.nights > 120) return 'For stays over 120 nights, please use the long-stay option and we will call you.';
  if (S.unit === 'long' && S.nights < 28) return 'Long stay starts at 28 nights. Pick different dates, or choose a bedroom by the night.';
  if (S.unit === 'flat' && S.guests > 6) return 'An apartment sleeps up to 6. For a larger group, book two apartments.';
  const cap = S.unit === 'flat' ? 6 : S.rooms * CONFIG.guestsPerRoom;
  if (S.guests > cap) {
    return 'That is ' + S.guests + ' guests in ' + S.rooms + (S.rooms > 1 ? ' bedrooms' : ' bedroom') +
      '. Each bedroom sleeps 2 — add a bedroom, or ask us about an extra mattress (' +
      fmt(CONFIG.rates.extraMattress) + ' a night).';
  }
  return null;
}

/* ---------- wire up ---------- */
function init() {
  // If the backend or UPI is not configured, say so loudly and route people to
  // a channel that actually works. Publishing a booking form that silently
  // does nothing is worse than having no form at all.
  if (!liveBookingEnabled()) {
    var banner = document.createElement('div');
    banner.className = 'preview-banner';
    banner.innerHTML =
      '<strong>Online booking opens shortly.</strong> ' +
      'This page is live for preview while we finish setting up payments. ' +
      'Anything you submit here is <em>not</em> a confirmed booking yet — ' +
      'please message us to reserve a room in the meantime.';
    var main = document.querySelector('.bk');
    if (main) main.insertBefore(banner, main.firstChild.nextSibling);
  }

  const t = todayISO();
  $('checkin').min = t;
  $('checkout').min = t;

  // sensible defaults: tomorrow → day after
  const tm = new Date(Date.now() + DAY);
  const dt = new Date(Date.now() + 2 * DAY);
  const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  $('checkin').value = iso(tm);
  $('checkout').value = iso(dt);

  // deep link: book.html?unit=flat
  const q = new URLSearchParams(location.search);
  const u = q.get('unit');
  if (u && ['room', 'flat', 'long'].includes(u)) {
    const r = document.querySelector('input[name="unit"][value="' + u + '"]');
    if (r) r.checked = true;
  }

  const syncUnit = () => {
    const unit = (document.querySelector('input[name="unit"]:checked') || {}).value;
    const roomsFld = $('rooms').closest('.fld');
    if (unit === 'flat') {
      roomsFld.style.display = 'none';
      $('rooms').value = '3';
      $('guestNote').textContent = 'The whole apartment: three bedrooms, two bathrooms, up to six guests.';
    } else {
      roomsFld.style.display = '';
      $('guestNote').textContent = 'Two guests to a bedroom. Extra mattress ' +
        fmt(CONFIG.rates.extraMattress) + ' a night, arranged in advance.';
    }
    if (unit === 'long') {
      $('checkout').value = iso(new Date(Date.now() + 29 * DAY));
    }
  };
  document.querySelectorAll('input[name="unit"]').forEach((r) => r.addEventListener('change', syncUnit));
  syncUnit();

  $('checkin').addEventListener('change', () => {
    const ci = parseDate($('checkin').value);
    if (ci) {
      const min = new Date(ci.getTime() + DAY);
      $('checkout').min = iso(min);
      if (parseDate($('checkout').value) <= ci) $('checkout').value = iso(min);
    }
  });

  /* step 1 → 2 */
  $('goCheck').addEventListener('click', async () => {
    const err = validateStep1();
    if (err) { setMsg($('msg1'), err, 'err'); return; }
    price();
    setMsg($('msg1'), 'Checking the calendar…');
    $('goCheck').disabled = true;
    try {
      const r = await api('availability', {
        checkin: $('checkin').value,
        checkout: $('checkout').value,
        unit: S.unit,
        rooms: S.rooms
      });
      if (!r.ok) throw new Error(r.error || 'Could not check availability.');
      if (!r.available) {
        setMsg($('msg1'),
          'Those dates are taken. ' + (r.suggestion || 'Try shifting by a day, or ask us — we often have a room freed up by an adjournment.'),
          'err');
        return;
      }
      if (r.total) { S.total = r.total; S.deposit = Math.round(r.total * CONFIG.depositFraction); }
      setMsg($('msg1'), '');
      $('quote2').innerHTML = quoteHTML();
      goStep(2);
    } catch (e) {
      setMsg($('msg1'), 'We could not reach the calendar just now. Please try again in a moment.', 'err');
      console.error(e);
    } finally {
      $('goCheck').disabled = false;
    }
  });

  $('back2').addEventListener('click', () => goStep(1));
  $('back3').addEventListener('click', () => goStep(2));

  /* step 2 → 3 */
  $('goPay').addEventListener('click', async () => {
    const name = $('gname').value.trim();
    const phone = $('gphone').value.replace(/\D/g, '');
    if (name.length < 3) { setMsg($('msg2'), 'Please enter the name of the person staying.', 'err'); $('gname').focus(); return; }
    if (phone.length < 10) { setMsg($('msg2'), 'Please enter a 10-digit mobile number we can reach on WhatsApp.', 'err'); $('gphone').focus(); return; }
    if (!$('gagree').checked) { setMsg($('msg2'), 'Please tick the box to accept the booking terms.', 'err'); return; }

    if (S.unit === 'long') {
      // Long stays are quoted by a human — record the enquiry, skip payment.
      setMsg($('msg2'), 'Sending your enquiry…');
      try {
        const r = await api('enquiry', collect(name, phone));
        S.ref = r.ref || 'GOD-ENQ';
        $('doneText').textContent =
          'Thank you — this is a long-stay enquiry, so we will message you on WhatsApp within a few hours with a quote and the paperwork. Nothing has been charged.';
        $('quote4').innerHTML = quoteHTML();
        goStep(4);
      } catch (e) {
        setMsg($('msg2'), 'We could not send that. Please try again.', 'err');
      }
      return;
    }

    setMsg($('msg2'), 'Holding your room…');
    $('goPay').disabled = true;
    try {
      const r = await api('hold', collect(name, phone));
      if (!r.ok) throw new Error(r.error || 'hold failed');
      S.ref = r.ref;
      S.held = true;
      if (r.total) { S.total = r.total; S.deposit = Math.round(r.total * CONFIG.depositFraction); }

      $('quote3').innerHTML = quoteHTML();
      $('payAmt').textContent = Number(S.deposit).toLocaleString('en-IN');
      $('bkRef').textContent = S.ref;

      if (CONFIG.upi.vpa) {
        const uri = upiUri(S.deposit, S.ref);
        $('upiQr').src = qrImageUrl(uri);
        $('upiLink').href = uri;
      } else {
        $('upiQr').replaceWith(Object.assign(document.createElement('div'), {
          className: 'qr-ph',
          textContent: 'UPI not yet configured'
        }));
        $('upiLink').removeAttribute('href');
      }
      setMsg($('msg2'), '');
      goStep(3);
    } catch (e) {
      setMsg($('msg2'), 'We could not hold the room. Please try again, or message us.', 'err');
      console.error(e);
    } finally {
      $('goPay').disabled = false;
    }
  });

  /* step 3 → 4 */
  $('goDone').addEventListener('click', async () => {
    const utr = $('utr').value.replace(/\s/g, '');
    if (utr.length < 6) {
      setMsg($('msg3'), 'Please enter the reference number your payment app showed, so we can match the money to your booking.', 'err');
      $('utr').focus(); return;
    }
    setMsg($('msg3'), 'Recording your payment…');
    $('goDone').disabled = true;
    try {
      const r = await api('confirm', { ref: S.ref, utr: utr, amount: S.deposit });
      if (!r.ok) throw new Error(r.error || 'confirm failed');
      $('doneText').textContent = liveBookingEnabled()
        ? 'Booking ' + S.ref + ' is in. We are matching your payment now and will send the address, ' +
          'a map pin and your door code on WhatsApp.'
        : 'This was a preview — no booking has been made and no money has been taken. ' +
          'Online booking opens shortly; please message us to reserve a room in the meantime.';
      $('quote4').innerHTML = quoteHTML();
      goStep(4);
    } catch (e) {
      setMsg($('msg3'), 'We saved your reference but could not confirm automatically. Your room is still held — we will message you shortly.', 'err');
      console.error(e);
    } finally {
      $('goDone').disabled = false;
    }
  });

  function collect(name, phone) {
    return {
      checkin: $('checkin').value,
      checkout: $('checkout').value,
      unit: S.unit,
      rooms: S.rooms,
      guests: S.guests,
      nights: S.nights,
      total: S.total,
      name: name,
      phone: phone,
      email: $('gemail').value.trim(),
      city: $('gcity').value.trim(),
      purpose: $('gpurpose').value,
      notes: $('gnotes').value.trim(),
      source: new URLSearchParams(location.search).get('src') || 'web'
    };
  }
}

document.addEventListener('DOMContentLoaded', init);
