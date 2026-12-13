/**
 * Homepage check-in.
 *
 * The point of this file is conversion: a visitor can record how they feel in
 * one tap, with no account, and immediately get something back. Everything is
 * written to this browser only, under STORE.guest, and is carried into a real
 * account by claimGuestMoods() if the visitor later registers.
 *
 * Nothing here may throw on a browser that blocks storage — setItem returns
 * false instead, and the UI says so rather than claiming a save.
 */

const GUEST_STORE = () => VitalConnect.STORE.guest;

/** Guest entries, oldest first. Always an array, even if storage is unreadable. */
function readGuest() {
  const raw = VitalConnect.getItem(GUEST_STORE());
  return Array.isArray(raw) ? raw : [];
}

function writeGuest(entries) {
  return VitalConnect.setItem(GUEST_STORE(), entries);
}

/** A short, plain reflection for the mood just logged. Never clinical advice. */
function reflectionFor(tone) {
  switch (tone) {
    case 'positive':
      return 'Worth noticing. Good stretches are as much a pattern as hard ones.';
    case 'caution':
      return 'Noted. Naming it is the part most people skip.';
    case 'alert':
      return 'That is a lot to carry. Logging it is enough for right now.';
    default:
      return 'Logged. Steady days are data too.';
  }
}

/** Encourages the next check-in without inventing a number. */
function progressLine(days) {
  if (days <= 1) return 'That is day one. Three days in, the shape starts to show.';
  if (days === 2) return 'Two days down. One more and there is a line to read.';
  return `${days} days logged. Your pattern is becoming readable.`;
}

/** How many distinct days the visitor has checked in. */
function distinctDays(entries) {
  return new Set(entries.map(entry => VitalConnect.dayKey(entry.createdAt))).size;
}

/** The most recent entry logged today, or null. */
function todaysEntry(entries) {
  const today = VitalConnect.dayKey(new Date().toISOString());
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (VitalConnect.dayKey(entries[i].createdAt) === today) return entries[i];
  }
  return null;
}

function initHome() {
  const mount = document.getElementById('homeCheckin');
  if (!mount) return;

  const session = VitalConnect.getSession();
  if (session) {
    renderSignedIn(mount, session);
    return;
  }

  // Someone who already checked in today is shown what they said, not asked
  // again from a blank grid. Coming back to a card that remembers you is the
  // difference between a page you visit and something that is keeping track
  // with you — and it is also the honest state of the data.
  const entries = readGuest();
  const today = todaysEntry(entries);
  if (today) {
    renderResult(mount, entries, today, { returning: true });
    return;
  }

  renderPicker(mount);
}

/** A member who is already signed in should not be asked to start over. */
function renderSignedIn(mount, session) {
  mount.innerHTML = `
    <h2 class="checkin-title">Welcome back, ${VitalConnect.esc(session.name.split(' ')[0])}.</h2>
    <p class="mini">Your entries are where you left them.</p>
    <div class="badge-row" style="margin-top:20px">
      <a class="btn" href="mood-check.html">Check in now</a>
      <a class="btn-ghost" href="mood-history.html">See your trend</a>
    </div>`;
}

function renderPicker(mount) {
  const entries = readGuest();
  const returning = entries.length > 0;

  mount.innerHTML = `
    <h2 class="checkin-title">${returning ? 'How are you now?' : 'How are you, right now?'}</h2>
    <p class="mini">${returning
      ? 'One tap. It takes longer to read this line.'
      : 'One tap. No account, no email, no app store.'}</p>
    <div class="mood-grid checkin-grid" id="homeMoodGrid" role="group" aria-label="Choose how you feel right now">
      ${VitalConnect.MOODS.map(mood => `
        <button type="button" class="mood-option tone-${VitalConnect.escAttr(mood.tone)} checkin-chip"
                data-mood="${VitalConnect.escAttr(mood.name)}">
          <span class="mood-name">${VitalConnect.esc(mood.name)}</span>
        </button>`).join('')}
    </div>
    <p class="mini checkin-foot">Saved on this device only. We never see it.</p>`;

  mount.querySelector('#homeMoodGrid').addEventListener('click', event => {
    const button = event.target.closest('button[data-mood]');
    if (button) record(mount, button.dataset.mood);
  });
}

function record(mount, moodName) {
  const meta = VitalConnect.moodMeta(moodName);
  const entry = {
    id: VitalConnect.uid(),
    mood: moodName,
    score: meta.score,
    tone: meta.tone,
    note: '',
    createdAt: new Date().toISOString()
  };

  const entries = readGuest().concat(entry);
  if (!writeGuest(entries)) {
    renderBlocked(mount, moodName);
    return;
  }

  renderResult(mount, entries, entry);
}

/** Storage refused the write — say so plainly rather than faking success. */
function renderBlocked(mount, moodName) {
  mount.innerHTML = `
    <h2 class="checkin-title">${VitalConnect.esc(moodName)} — noted.</h2>
    <p class="mini">
      This browser is blocking site storage, so the entry could not be kept.
      Private browsing usually causes that. Everything still works in a normal window.
    </p>
    <div class="badge-row" style="margin-top:20px">
      <button type="button" class="btn-ghost" id="homeRetry">Try again</button>
    </div>`;
  mount.querySelector('#homeRetry').addEventListener('click', () => renderPicker(mount));
}

function renderResult(mount, entries, entry, options = {}) {
  const days = distinctDays(entries);
  const meta = VitalConnect.moodMeta(entry.mood);
  const returning = options.returning === true;

  mount.innerHTML = `
    <p class="eyebrow">Checked in · ${VitalConnect.esc(VitalConnect.relativeTime(entry.createdAt))}</p>
    <h2 class="checkin-title">${VitalConnect.esc(entry.mood)}.</h2>
    <p class="mini">${VitalConnect.esc(returning
      ? 'That is what you logged today. Change it if the day has turned.'
      : reflectionFor(meta.tone))}</p>

    ${renderStrip(entries)}

    <div class="form-group checkin-note">
      <label for="homeNote">Want to add why? <span class="mini">(optional)</span></label>
      <textarea id="homeNote" maxlength="500" rows="2"
                placeholder="Slept badly. Big review at work."></textarea>
      <button type="button" class="btn-ghost" id="homeNoteSave">Save note</button>
    </div>

    <div class="checkin-next">
      <p class="mini">${VitalConnect.esc(progressLine(days))}</p>
      <div class="badge-row">
        <a class="btn" href="register.html">Keep these entries</a>
        <button type="button" class="btn-ghost" id="homeAgain">Check in again</button>
      </div>
      <p class="mini">
        An account is free, stays on this device, and unlocks your chart and CSV export.
        <button type="button" class="link-button" id="homeUndo">${returning
          ? 'Remove today&rsquo;s entry'
          : 'Tapped the wrong one?'}</button>
      </p>
    </div>`;

  mount.querySelector('#homeAgain').addEventListener('click', () => renderPicker(mount));

  // An eleven-button grid on a phone gets mis-tapped, and a wrong entry in a
  // record you are meant to trust is worse than no entry. Undo removes it
  // outright rather than logging a correction on top of the mistake.
  mount.querySelector('#homeUndo').addEventListener('click', () => {
    const remaining = readGuest().filter(item => item.id !== entry.id);
    if (!writeGuest(remaining)) {
      renderBlocked(mount, entry.mood);
      return;
    }
    renderPicker(mount);
  });

  const note = mount.querySelector('#homeNote');
  note.value = entry.note || '';
  const save = mount.querySelector('#homeNoteSave');
  save.addEventListener('click', () => {
    const all = readGuest();
    const target = all.find(item => item.id === entry.id);
    if (!target) return;
    target.note = note.value.trim();
    if (writeGuest(all)) {
      save.textContent = 'Saved';
      save.disabled = true;
    } else {
      save.textContent = 'Could not save';
    }
  });
}

/** The last few entries as tone-coloured marks, so a pattern is visible at once. */
function renderStrip(entries) {
  const recent = entries.slice(-7);
  if (recent.length < 2) return '';
  return `
    <div class="checkin-strip" aria-label="Your recent check-ins">
      ${recent.map(item => `
        <span class="checkin-mark tone-${VitalConnect.escAttr(item.tone || VitalConnect.moodMeta(item.mood).tone)}"
              title="${VitalConnect.escAttr(item.mood)}">
          <span class="visually-hidden">${VitalConnect.esc(item.mood)}</span>
        </span>`).join('')}
    </div>`;
}
