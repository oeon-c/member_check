import { newState, id, people, settlement, won, deadline, notice } from './model.mjs';

const $ = (selector) => document.querySelector(selector);
const app = $('#app');
const dialog = $('#members');
const paymentDialog = $('#payment-checks');
const completionDialog = $('#completion');
const status = (message) => { $('#status').textContent = message; };
const escape = (value = '') => String(value).replace(/[&<>"']/g, (char) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const storageKey = 'club-treasurer-v1';
const backupConfigKey = 'club-treasurer-backup-connection-v1';
let state = newState();
let saving = false;
let selection = new Set();
let eventDraft = null;
let editingSemesterId = null;

// iOS Safari changes the visual viewport when its software keyboard opens.
// Keep the focused field inside that visible area after focus and viewport changes.
function revealFocusedField() {
  const target = document.activeElement;
  if (!target?.matches('input:not([type="checkbox"]), textarea, select')) return;

  const viewport = window.visualViewport;
  const visibleTop = viewport?.offsetTop ?? 0;
  const visibleBottom = visibleTop + (viewport?.height ?? window.innerHeight);
  const rect = target.getBoundingClientRect();
  const margin = 16;
  let shift = 0;
  if (rect.bottom > visibleBottom - margin) shift = rect.bottom - visibleBottom + margin;
  else if (rect.top < visibleTop + margin) shift = rect.top - visibleTop - margin;
  if (!shift) return;

  const dialogScroller = target.closest('dialog[open]');
  if (dialogScroller) dialogScroller.scrollBy({ top: shift, behavior: 'smooth' });
  else window.scrollBy({ top: shift, behavior: 'smooth' });
}

function scheduleFocusedFieldReveal() {
  requestAnimationFrame(revealFocusedField);
  // Safari reports the keyboard's final visual viewport after focus dispatch.
  window.setTimeout(revealFocusedField, 280);
}

document.addEventListener('focusin', scheduleFocusedFieldReveal);
window.visualViewport?.addEventListener('resize', scheduleFocusedFieldReveal);
window.visualViewport?.addEventListener('scroll', scheduleFocusedFieldReveal);

function backupConfig() {
  try { return JSON.parse(localStorage.getItem(backupConfigKey) ?? '{}'); }
  catch { return {}; }
}

function base64ToBytes(value) {
  let base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  base64 += '='.repeat((4 - base64.length % 4) % 4);
  const binary = atob(base64);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function bytesToBase64(value) {
  let binary = '';
  value.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function backupCryptoKey(secret, usages) {
  const raw = base64ToBytes(secret);
  if (raw.length !== 32) throw new Error('백업 키 형식이 올바르지 않습니다.');
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, usages);
}

async function encryptBackup(next, secret) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await backupCryptoKey(secret, ['encrypt']);
  const plain = new TextEncoder().encode(JSON.stringify({ format: 'member-check-backup', version: 1, state: next }));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
  return { version: 1, iv: bytesToBase64(iv), ciphertext: bytesToBase64(new Uint8Array(cipher)) };
}

async function decryptBackup(envelope, secret) {
  if (envelope?.version !== 1 || !envelope.iv || !envelope.ciphertext) throw new Error('백업 형식을 확인할 수 없습니다.');
  const key = await backupCryptoKey(secret, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(envelope.iv) }, key, base64ToBytes(envelope.ciphertext));
  const backup = JSON.parse(new TextDecoder().decode(plain));
  const restored = backup?.state;
  if (backup?.format !== 'member-check-backup' || backup.version !== 1
      || !restored || typeof restored !== 'object' || Array.isArray(restored)
      || !Array.isArray(restored.semesters) || !Array.isArray(restored.events)
      || !Array.isArray(restored.templates) || !restored.profile || typeof restored.profile !== 'object') {
    throw new Error('백업 데이터 구조가 올바르지 않습니다.');
  }
  return restored;
}

async function remoteBackup(method, payload) {
  const config = backupConfig();
  if (!config.url || !config.accessKey || !config.encryptionKey) throw new Error('자동 백업 주소와 키를 먼저 저장해 주세요.');
  const response = await fetch(config.url.replace(/\/$/, '') + '/backup', {
    method,
    headers: { Authorization: `Bearer ${config.accessKey}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  });
  if (!response.ok) throw new Error(response.status === 404 ? 'Git 백업 파일이 아직 없어요.' : 'Git 자동 백업 서버에 연결하지 못했어요. 주소와 키를 확인해 주세요.');
  return response.json();
}

async function save(next) {
  localStorage.setItem(storageKey, JSON.stringify(next));
  state = next;
  const config = backupConfig();
  if (!config.url || !config.accessKey || !config.encryptionKey) return null;
  try {
    await remoteBackup('PUT', await encryptBackup(next, config.encryptionKey));
    return true;
  } catch (error) {
    status('기기에는 저장했지만 자동 백업에 실패했어요. 설정에서 연결을 확인해 주세요.');
    return false;
  }
}

async function change(edit, refresh = render, successMessage = '수정이 완료되었습니다.') {
  if (saving) return;
  saving = true;
  try {
    const next = structuredClone(state);
    edit(next);
    const backupSaved = await save(next);
    refresh();
    status(backupSaved === false ? '기기 저장 완료 · 자동 백업 실패' : backupSaved ? '기기 저장 및 암호화 백업 완료' : '저장했어요.');
    $('#completion-message').textContent = successMessage;
    if (!completionDialog.open) completionDialog.showModal();
  } catch (error) {
    status(error.message || '저장에 실패했어요.');
    if (dialog.open) drawMembers();
    if (paymentDialog.open && currentEvent()) drawPaymentDialog(currentEvent());
  } finally { saving = false; }
}

const eventPage = (event) => '#event/' + event.id;
const eventListPage = (event) => state.semesters.some(({ id }) => id === event.semester) ? '#events/' + event.semester : '#events';
const eventEditPage = (event) => eventPage(event) + '/edit';
const eventNoticePage = (event) => eventPage(event) + '/notice';
const currentEvent = () => {
  const match = location.hash.match(/^#event\/([^/]+)/);
  return match ? state.events.find((event) => event.id === match[1]) : undefined;
};
const roster = (event) => state.semesters.find(({ id }) => id === event.semester)?.members ?? [];
function attendeeRows(event) {
  const members = roster(event).filter((member) => event.selected.includes(member.id))
    .map((member) => ({ key: 'member:' + member.id, name: member.name, count: 1 }));
  const extras = (event.extras ?? []).map((extra) => ({
    key: 'extra:' + extra.id, name: extra.name, count: Number(extra.count) || 1,
  }));
  return [...members, ...extras];
}
const paidKeys = (event) => new Set(Array.isArray(event.paid) ? event.paid : []);
const paidCount = (event) => {
  const paid = paidKeys(event);
  return attendeeRows(event).reduce((count, attendee) => count + (paid.has(attendee.key) ? attendee.count : 0), 0);
};
const paymentRows = (event) => {
  const paid = paidKeys(event);
  return attendeeRows(event).sort((a, b) => Number(paid.has(a.key)) - Number(paid.has(b.key)));
};
const participantNames = (event) => attendeeRows(event).map(({ name, count }) =>
  count > 1 ? `${name} (${count}명)` : name);
function prunePaid(event) {
  const activeKeys = new Set(attendeeRows(event).map(({ key }) => key));
  event.paid = (Array.isArray(event.paid) ? event.paid : []).filter((key) => activeKeys.has(key));
}
const field = (label, name, extra = '', value = '') =>
  `<label>${label}<input name="${name}" ${extra} value="${escape(value)}"></label>`;
const eventKind = (event) => event.kind === 'settlement' ? 'settlement' : 'event';
const eventKindLabel = (event) => eventKind(event) === 'settlement' ? '정산 체크용' : '행사';
const eventSortDate = (event) => event.date || event.deadline || '';

function render() {
  if (!location.hash.endsWith('/edit')) eventDraft = null;
  $('#nav').hidden = false;
  const event = currentEvent();
  if (event) {
    if (location.hash.endsWith('/edit')) return renderEventEdit(event);
    if (location.hash.endsWith('/notice')) return renderEventNotice(event);
    return renderEventView(event);
  }
  if (location.hash === '#new-event') return renderNewEvent();
  if (location.hash === '#pending') return renderPending();
  if (location.hash === '#roster') return renderRoster();
  if (location.hash === '#settings/edit') return renderSettingsEdit();
  if (location.hash === '#settings') return renderSettingsView();
  const semesterRoute = location.hash.match(/^#events\/([^/]+)$/);
  return renderEvents(semesterRoute ? semesterRoute[1] : 'all');
}

function renderEvents(selectedSemesterId = 'all') {
  const semesters = [{ id: 'all', name: '전체' }, ...[...state.semesters].reverse().map(({ id, name }) => ({ id, name }))];
  const selectedSemester = state.semesters.find(({ id }) => id === selectedSemesterId);
  const visibleEvents = [...state.events]
    .filter((item) => selectedSemesterId === 'all' || item.semester === selectedSemesterId)
    .sort((a, b) => eventSortDate(b).localeCompare(eventSortDate(a)));
  app.innerHTML = `<div class="event-actions"><h1>${selectedSemester ? escape(selectedSemester.name) + ' 행사·정산' : '행사·정산'}</h1><a class="button-link" href="#new-event">+ 항목 추가</a></div>
    <label class="semester-picker">학기 페이지 선택<select id="semester-select" aria-label="학기 페이지 선택">
      ${semesters.map((semester) => `<option value="${escape(semester.id)}" ${semester.id === selectedSemesterId ? 'selected' : ''}>${escape(semester.name)}</option>`).join('')}
    </select></label>
    ${visibleEvents.map((item) =>
      `<a class="card between" href="${eventPage(item)}"><strong>${escape(item.name)}</strong>
        <small><span class="kind-label">${eventKindLabel(item)}</span> · ${eventKind(item) === 'settlement' ? '입금 마감 ' + escape(deadline(item) || '미정') : escape(item.date)} · ${people(item)}명 ${settlement(item) ? '· ' + won(settlement(item).amount) + ' / 1인' : '· 정산 금액 미입력'}
          ${people(item) ? '· 입금 ' + paidCount(item) + '/' + people(item) + '명' : ''}</small></a>`).join('')
      || `<p>${selectedSemesterId === 'all' ? '등록한 항목이 없어요.' : '이 학기에 등록한 항목이 없어요.'}</p>`}`;
  $('#semester-select').onchange = () => {
    const id = $('#semester-select').value;
    location.hash = id === 'all' ? '#events' : '#events/' + encodeURIComponent(id);
  };
}

function renderNewEvent() {
  app.innerHTML = `<div class="event-actions"><a href="#events">‹ 행사·정산 목록</a></div>
    <h1>새 항목</h1><form id="new-event">
      ${field('이름', 'name', 'required maxlength="100"')}
      <label>종류<select name="kind" id="new-kind"><option value="event">행사</option><option value="settlement">정산 체크용</option></select></label>
      <div id="new-event-date">${field('시행일', 'date', 'type="date" required')}</div>
      <div id="new-event-deadline" hidden>${field('입금 마감일', 'deadline', 'type="date"')}${field('마감 시간 (선택, 한국 시간)', 'time', 'type="time"')}</div>
      <label>학기<select name="semester" required>${[...state.semesters].reverse().map((term) =>
        `<option value="${escape(term.id)}">${escape(term.name)}</option>`).join('')}</select></label>
      <button ${state.semesters.length ? '' : 'disabled'}>항목 만들기</button>
      ${state.semesters.length ? '' : '<p><a href="#roster">학기 명단을 먼저 등록해 주세요.</a></p>'}
    </form>`;
  const syncKind = () => {
    const settlementOnly = $('#new-kind').value === 'settlement';
    $('#new-event-date').hidden = settlementOnly;
    $('#new-event-deadline').hidden = !settlementOnly;
    $('#new-event-date [name="date"]').required = !settlementOnly;
    $('#new-event-deadline [name="deadline"]').required = settlementOnly;
  };
  $('#new-kind').onchange = syncKind;
  syncKind();
  bind('#new-event', (data) => {
    const name = data.get('name').trim();
    if (!name) return status('이벤트명을 입력해 주세요.');
    const kind = data.get('kind');
    const date = data.get('date');
    const deadlineDate = data.get('deadline');
    if (kind === 'event' && !date) return status('행사 시행일을 입력해 주세요.');
    if (kind === 'settlement' && !deadlineDate) return status('입금 마감일을 입력해 주세요.');
    if (data.get('time') && !deadlineDate) return status('마감 날짜도 입력해 주세요.');
    const item = { id: id(), name, kind, date: kind === 'event' ? date : '', semester: data.get('semester'),
      selected: [], extras: [], paid: [], expense: '', deadline: deadlineDate || '', time: data.get('time') || '' };
    change((next) => next.events.push(item), () => { location.hash = eventPage(item); }, '새 항목이 등록되었습니다.');
  });
}

function bind(selector, action) {
  const form = $(selector);
  form.onsubmit = (event) => {
    event.preventDefault();
    action(new FormData(form));
  };
}

function renderRoster() {
  app.innerHTML = `<h1>학기 명단</h1><form id="new-roster">
    ${field('학기 이름', 'name', 'required placeholder="2026년 2학기" maxlength="50"')}
    <label>이름 (한 줄에 한 명)<textarea required name="members"></textarea></label>
    <button>학기 명단 등록</button></form>
    ${[...state.semesters].reverse().map((term) => `<section><details ${editingSemesterId === term.id ? 'open' : ''}><summary>${escape(term.name)}
      · ${term.members.length}명</summary><p>${term.members.map((member) => escape(member.name)).join(' · ')}</p>
      ${editingSemesterId === term.id ? `<form id="edit-roster">
        ${field('학기 이름', 'name', 'required maxlength="50"', term.name)}
        <label>이름 (한 줄에 한 명)<textarea required name="members">${escape(term.members.map(({ name }) => name).join('\n'))}</textarea></label>
        <div class="form-actions"><button>변경 저장</button><button class="secondary" id="cancel-roster-edit" type="button">취소</button></div>
      </form>` : `<button class="secondary" type="button" data-edit-semester="${escape(term.id)}">학기 명단 수정</button>`}
      <label>새 회원 이름<input maxlength="80" data-name="${escape(term.id)}"></label>
      <button data-add="${escape(term.id)}">회원 추가</button></details></section>`).join('')}`;
  bind('#new-roster', (data) => {
    const name = data.get('name').trim();
    const names = data.get('members').split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean);
    if (!name || !names.length) return status('학기와 명단을 입력해 주세요.');
    if (state.semesters.some((term) => term.name === name)) return status('이미 등록된 학기예요.');
    change((next) => next.semesters.push({ id: id(), name, members: names.map((name) => ({ id: id(), name })) }));
  });
  app.querySelectorAll('[data-edit-semester]').forEach((button) => {
    button.onclick = () => {
      editingSemesterId = button.dataset.editSemester;
      renderRoster();
    };
  });
  if ($('#edit-roster')) {
    bind('#edit-roster', (data) => {
      const name = data.get('name').trim();
      const names = data.get('members').split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean);
      if (!name || !names.length) return status('학기 이름과 회원 이름을 입력해 주세요.');
      if (state.semesters.some((term) => term.id !== editingSemesterId && term.name === name)) return status('이미 사용 중인 학기 이름이에요.');
      const existing = state.semesters.find(({ id }) => id === editingSemesterId);
      if (!existing) return;
      const unmatched = [...existing.members];
      const members = names.map((memberName) => {
        const matchIndex = unmatched.findIndex((member) => member.name === memberName);
        return matchIndex < 0 ? null : { ...unmatched.splice(matchIndex, 1)[0], name: memberName };
      });
      for (let index = 0; index < members.length; index += 1) {
        if (members[index]) continue;
        const previous = unmatched.shift();
        members[index] = previous ? { ...previous, name: names[index] } : { id: id(), name: names[index] };
      }
      const retainedIds = new Set(members.map(({ id }) => id));
      change((next) => {
        const term = next.semesters.find(({ id }) => id === editingSemesterId);
        term.name = name;
        term.members = members;
        next.events.filter((event) => event.semester === editingSemesterId).forEach((event) => {
          event.selected = event.selected.filter((memberId) => retainedIds.has(memberId));
          const activeKeys = new Set([...event.selected.map((memberId) => 'member:' + memberId), ...(event.extras ?? []).map(({ id }) => 'extra:' + id)]);
          event.paid = (event.paid ?? []).filter((key) => activeKeys.has(key));
        });
      }, () => {
        editingSemesterId = null;
        renderRoster();
      });
    });
    $('#cancel-roster-edit').onclick = () => {
      editingSemesterId = null;
      renderRoster();
    };
  }
  app.querySelectorAll('[data-add]').forEach((button) => {
    button.onclick = () => {
      const name = $(`[data-name="${button.dataset.add}"]`).value.trim();
      if (!name) return status('이름을 입력해 주세요.');
      change((next) => next.semesters.find((term) => term.id === button.dataset.add).members.push({ id: id(), name }));
    };
  });
}

function drawSummary(event) {
  const result = settlement(event);
  const isSettlementCheck = eventKind(event) === 'settlement';
  $('#summary-title').textContent = isSettlementCheck ? '총 납부액' : '인당 납부액';
  $('#amount').textContent = result ? won(isSettlementCheck ? result.total : result.amount) : '—';
  $('#remainder').textContent = result
    ? isSettlementCheck
      ? `인당 ${won(result.amount)}`
      : `총 납부액 ${won(result.total)}${result.remainder ? ' · 버림 차액 ' + won(result.remainder) : ''}`
    : people(event) ? isSettlementCheck ? '인당 납부액을 입력해 주세요.' : '총 납부액을 입력해 주세요.' : '참여자를 먼저 선택해 주세요.';
}

function renderPending() {
  const pending = [...state.events]
    .filter((event) => people(event) > 0 && paidCount(event) < people(event))
    .sort((a, b) => eventSortDate(b).localeCompare(eventSortDate(a)));
  app.innerHTML = `<h1>미완료 정산</h1><p>입금 확인이 끝나지 않은 항목이에요.</p>
    ${pending.map((event) => `<a class="card" href="${eventPage(event)}">
      <strong>${escape(event.name)}</strong>
      <small>${eventKindLabel(event)} · ${eventKind(event) === 'settlement' ? '입금 마감 ' + escape(deadline(event) || '미정') : escape(event.date)} · ${settlement(event) ? won(settlement(event).amount) + ' / 1인' : '정산 금액 미입력'}</small>
      <span class="progress-label">입금 ${paidCount(event)} / ${people(event)}명</span>
    </a>`).join('') || '<section><p>미완료된 정산이 없어요.</p></section>'}`;
}

function renderEventView(event) {
  const attendees = paymentRows(event);
  const paid = paidKeys(event);
  app.innerHTML = `<div class="event-actions"><a href="${eventListPage(event)}">‹ 행사·정산 목록</a>
      <a class="button-link" href="${eventEditPage(event)}">이벤트 수정</a></div>
    <h1>${escape(event.name)}</h1>
    <section class="summary" aria-live="polite"><span id="summary-title"></span><strong id="amount"></strong><small id="remainder"></small></section>
    <section class="between"><span class="kind-label">${eventKindLabel(event)}</span>${eventKind(event) === 'event' ? `<span>시행일 ${escape(event.date)}</span>` : ''}<strong>총 참여 ${people(event)}명</strong></section>
    <section><h2>참여자</h2>
      <p class="attendee-inline">${participantNames(event).map(escape).join(', ') || '참여자를 선택하지 않았어요.'}</p>
      <p><small>입금 ${paidCount(event)} / ${people(event)}명 완료</small></p>
    </section>
    <section><h2>입금 현황</h2>
      ${attendees.length ? `<ul class="payment-status-list">${attendees.map((attendee) =>
        `<li><span>${escape(attendee.name)}${attendee.count > 1 ? ` · ${attendee.count}명` : ''}</span>
          <strong class="${paid.has(attendee.key) ? 'paid-status' : 'unpaid-status'}">${paid.has(attendee.key) ? '입금 완료' : '미입금'}</strong></li>`).join('')}</ul>` : '<p>참여자를 먼저 등록해 주세요.</p>'}
      <button id="payment-open" type="button" ${attendees.length ? '' : 'disabled'}>입금 확인</button>
    </section>
    <section><h2>정산과 입금 마감</h2>
      <p>총 납부액: ${settlement(event) ? won(settlement(event).total) : '미입력'}</p>
      <p>${deadline(event) ? '입금 마감 ' + escape(deadline(event)) : '입금 마감 미정'}</p>
    </section>
    <section><h2>입금 공지</h2><p>공지 확인과 복사는 별도 화면에서 할 수 있어요.</p>
      <a class="button-link" href="${eventNoticePage(event)}">입금 공지 열기</a></section>`;
  drawSummary(event);
  $('#payment-open').onclick = () => {
    drawPaymentDialog(event);
    paymentDialog.showModal();
  };
}

function renderEventNotice(event) {
  app.innerHTML = `<div class="event-actions"><a href="${eventPage(event)}">‹ 항목 보기</a>
      <a class="button-link" href="${eventEditPage(event)}">이벤트 수정</a></div>
    <h1>${escape(event.name)} 입금 공지</h1>
    ${state.templates.length ? `<section>
      <label>템플릿<select id="template">${state.templates.map((template) =>
        `<option value="${escape(template.id)}">${escape(template.name)}</option>`).join('')}</select></label>
      <label for="notice">공지 미리보기</label><textarea id="notice" readonly rows="12" aria-label="공지 미리보기"></textarea>
      <button id="copy" ${settlement(event) ? '' : 'disabled'}>공지 복사</button>
    </section>` : '<section><p>공지 템플릿이 없어요.</p><a href="#settings">설정에서 템플릿 등록</a></section>'}`;
  if ($('#template')) {
    const preview = () => {
      const template = state.templates.find(({ id }) => id === $('#template').value);
      $('#notice').value = notice(template.body, event, state.profile, participantNames(event));
    };
    $('#template').onchange = preview;
    preview();
    $('#copy').onclick = async () => {
      try {
        await navigator.clipboard.writeText($('#notice').value);
        status('공지를 복사했어요.');
      } catch {
        $('#notice').select();
        status('자동 복사에 실패했어요. 선택된 공지문을 복사해 주세요.');
      }
    };
  }
}

function drawPaymentDialog(event) {
  const attendees = paymentRows(event);
  const paid = paidKeys(event);
  $('#payment-rows').innerHTML = attendees.map((attendee) =>
    `<label class="payment-check-row ${paid.has(attendee.key) ? 'is-paid' : ''}">
      <input type="checkbox" name="paid" value="${escape(attendee.key)}" data-count="${attendee.count}" ${paid.has(attendee.key) ? 'checked' : ''}>
      <span>${escape(attendee.name)}${attendee.count > 1 ? ` · ${attendee.count}명 전원` : ''}</span>
      <strong>${paid.has(attendee.key) ? '입금 완료' : '미입금'}</strong>
    </label>`).join('') || '<p>확인할 참여자가 없어요.</p>';
  updatePaymentDialogSummary();
  $('#payment-rows').onchange = (event) => {
    if (event.target.name !== 'paid') return;
    const row = event.target.closest('.payment-check-row');
    row.classList.toggle('is-paid', event.target.checked);
    row.querySelector('strong').textContent = event.target.checked ? '입금 완료' : '미입금';
    const rows = [...$('#payment-rows').querySelectorAll('.payment-check-row')]
      .sort((a, b) => Number(a.querySelector('[name="paid"]').checked) - Number(b.querySelector('[name="paid"]').checked));
    rows.forEach((item) => $('#payment-rows').append(item));
    updatePaymentDialogSummary();
  };
}

function updatePaymentDialogSummary() {
  const checkedCount = [...$('#payment-rows').querySelectorAll('[name="paid"]:checked')]
    .reduce((total, checkbox) => total + Number(checkbox.dataset.count), 0);
  const totalCount = [...$('#payment-rows').querySelectorAll('[name="paid"]')]
    .reduce((total, checkbox) => total + Number(checkbox.dataset.count), 0);
  $('#payment-total').textContent = `입금 ${checkedCount} / ${totalCount}명 완료`;
}

function renderEventEdit(event) {
  if (!eventDraft || eventDraft.id !== event.id) eventDraft = structuredClone(event);
  const draft = eventDraft;
  if (eventKind(draft) === 'settlement' && draft.amountPerPerson === undefined)
    draft.amountPerPerson = settlement(draft)?.amount ?? '';
  app.innerHTML = `<div class="event-actions"><a href="${eventListPage(event)}">‹ 행사·정산 목록</a></div>
    <h1>${escape(draft.name)} 수정</h1>
    <form id="event-editor">
      <section><h2>항목 정보</h2>
        ${field('이름', 'name', 'required maxlength="100"', draft.name)}
        <p>종류: <strong>${eventKindLabel(draft)}</strong></p>
        ${eventKind(draft) === 'event' ? field('시행일', 'date', 'type="date" required', draft.date || '') : ''}
      </section>
      <section><h2>참여자</h2>
        <button id="choose" type="button">참여자 선택</button>
        <p class="attendee-inline">${participantNames(draft).map(escape).join(', ') || '선택한 참여자가 없어요.'}</p>
        ${draft.extras.map((extra) => `<p class="between"><span>${escape(extra.name)} · ${extra.count}명</span>
          <button class="secondary" type="button" data-remove="${escape(extra.id)}">제외</button></p>`).join('')}
        <details><summary>추가 참여자 등록</summary>
          <label>등록 방식<select id="extra-kind"><option value="person">이름</option><option value="group">단체명과 인원</option></select></label>
          ${field('이름 또는 단체명', 'extra-name', 'maxlength="80"')}
          <div id="group-size" hidden>${field('단체 인원', 'extra-count', 'type="number" min="1" max="100000" step="1"', '1')}</div>
          <button id="extra-add" type="button">참여자 추가</button>
        </details>
      </section>
      <section><h2>정산과 입금 마감</h2>
        <div class="summary" aria-live="polite"><span id="summary-title"></span><strong id="amount"></strong><small id="remainder"></small></div>
        ${eventKind(draft) === 'settlement'
          ? field('인당 납부액 (원)', 'amountPerPerson', 'type="number" inputmode="numeric" min="0" max="999999999999" step="1" required', draft.amountPerPerson)
          : field('총 납부액 (원)', 'expense', 'type="number" inputmode="numeric" min="0" max="999999999999" step="1" required', draft.expense)}
        ${field('입금 마감 날짜', 'deadline', `type="date" ${eventKind(draft) === 'settlement' ? 'required' : ''}`, draft.deadline)}
        ${field('마감 시간 (선택, 한국 시간)', 'time', 'type="time"', draft.time)}
        <p>${deadline(draft) ? '입금 마감 ' + escape(deadline(draft)) : '입금 마감 미정'}</p>
      </section>
      <button class="save-all">전체 내용 저장</button>
    </form>`;
  drawSummary(draft);
  const syncDraftFromForm = () => {
    const data = new FormData($('#event-editor'));
    draft.name = data.get('name') ?? draft.name;
    if (eventKind(draft) === 'event') draft.date = data.get('date') ?? draft.date;
    draft.deadline = data.get('deadline') ?? draft.deadline;
    draft.time = data.get('time') ?? draft.time;
    if (eventKind(draft) === 'settlement') {
      const amount = data.get('amountPerPerson');
      draft.amountPerPerson = amount === '' ? '' : Number(amount);
    } else {
      draft.expense = data.get('expense') ?? draft.expense;
    }
  };
  $('#event-editor').addEventListener('input', () => {
    syncDraftFromForm();
    drawSummary(draft);
  });
  $('#event-editor').addEventListener('change', syncDraftFromForm);
  $('#choose').onclick = () => {
    syncDraftFromForm();
    selection = new Set(draft.selected);
    $('#search').value = '';
    drawMembers();
    dialog.showModal();
  };
  $('#extra-kind').onchange = () => { $('#group-size').hidden = $('#extra-kind').value !== 'group'; };
  app.querySelectorAll('[data-remove]').forEach((button) => {
    button.onclick = () => {
      syncDraftFromForm();
      draft.extras = draft.extras.filter((extra) => extra.id !== button.dataset.remove);
      prunePaid(draft);
      renderEventEdit(event);
    };
  });
  $('#extra-add').onclick = () => {
    syncDraftFromForm();
    const name = $('#event-editor [name="extra-name"]').value.trim();
    const count = $('#extra-kind').value === 'person' ? 1 : Number($('#event-editor [name="extra-count"]').value);
    if (!name || !Number.isInteger(count) || count < 1 || count > 100000) return status('이름과 인원수를 확인해 주세요.');
    draft.extras.push({ id: id(), name, count });
    renderEventEdit(event);
  };
  bind('#event-editor', (data) => {
    const name = data.get('name').trim();
    const date = data.get('date');
    if (!name || (eventKind(draft) === 'event' && !date)) return status('이름과 행사 시행일을 확인해 주세요.');
    const amount = eventKind(draft) === 'settlement' ? data.get('amountPerPerson') : data.get('expense');
    if (amount === '' || !Number.isFinite(Number(amount)) || Number(amount) < 0)
      return status(eventKind(draft) === 'settlement' ? '인당 납부액을 확인해 주세요.' : '총 납부액을 확인해 주세요.');
    if (data.get('time') && !data.get('deadline')) return status('마감 날짜도 입력해 주세요.');
    const updated = structuredClone(draft);
    Object.assign(updated, { name, date: eventKind(draft) === 'event' ? date : '',
      deadline: data.get('deadline'), time: data.get('time') });
    if (eventKind(draft) === 'settlement') {
      updated.amountPerPerson = Number(amount);
      updated.expense = '';
    } else {
      updated.expense = Number(amount);
      delete updated.amountPerPerson;
    }
    prunePaid(updated);
    change((next) => {
      const index = next.events.findIndex(({ id }) => id === event.id);
      next.events[index] = updated;
    }, () => {
      eventDraft = null;
      location.hash = eventPage(event);
    });
  });
}

function drawMembers() {
  const event = currentEvent();
  if (!event) return;
  const query = $('#search').value.trim().toLowerCase();
  updateMemberCount(event);
  $('#member-list').innerHTML = roster(event).filter(({ name }) => name.toLowerCase().includes(query))
    .map((member) => `<label class="member"><input type="checkbox" value="${member.id}"
      ${selection.has(member.id) ? 'checked' : ''}>${escape(member.name)}</label>`).join('')
    || '<p>표시할 사람이 없어요.</p>';
  $('#member-list').onchange = (inputEvent) => {
    const checkbox = inputEvent.target;
    if (checkbox.checked) selection.add(checkbox.value);
    else selection.delete(checkbox.value);
    updateMemberCount(event);
  };
}

function updateMemberCount(event) {
  const source = location.hash.endsWith('/edit') && eventDraft?.id === event.id ? eventDraft : event;
  const total = people({ ...source, selected: [...selection] });
  $('#count').textContent = '총 참여 ' + total + '명';
}

$('#search').oninput = drawMembers;
$('#done').onclick = () => {
  const event = currentEvent();
  const selected = [...selection];
  dialog.close();
  if (location.hash.endsWith('/edit') && eventDraft?.id === event?.id) {
    eventDraft.selected = selected;
    prunePaid(eventDraft);
    renderEventEdit(event);
    return;
  }
  change((next) => {
    const item = next.events.find(({ id }) => id === event.id);
    item.selected = selected;
    prunePaid(item);
  }, () => { location.hash = eventPage(event); });
};

$('#payment-close').onclick = () => paymentDialog.close();
bind('#payment-form', (data) => {
  const event = currentEvent();
  if (!event) return;
  const paid = data.getAll('paid');
  change((next) => {
    const item = next.events.find(({ id }) => id === event.id);
    item.paid = paid;
    prunePaid(item);
  }, () => {
    paymentDialog.close();
    render();
  });
});

function renderSettingsView() {
  const profile = state.profile;
  const savedBackup = backupConfig();
  app.innerHTML = `<div class="event-actions"><h1>설정</h1><a class="button-link" href="#settings/edit">설정 수정</a></div>
    <section><h2>총무 정보</h2>
      <p>이름: ${escape(profile.name || '미설정')}</p><p>은행: ${escape(profile.bank || '미설정')}</p>
      <p>계좌번호: ${escape(profile.account || '미설정')}</p><p>예금주: ${escape(profile.holder || '미설정')}</p></section>
    <section><h2>공지 템플릿</h2>
      ${state.templates.length ? state.templates.map((item) => `<details><summary>${escape(item.name)}</summary><pre class="template-body">${escape(item.body)}</pre></details>`).join('') : '<p>등록한 템플릿이 없어요.</p>'}
      <p><small>자동 입력 항목: {{이벤트명}} {{시행일}} {{인원}} {{참여자명단}} {{인당비용}} {{납부액}} {{마감}} {{총무}} {{은행}} {{계좌}} {{예금주}}</small></p>
    </section>
    <section><h2>데이터 백업</h2>
      <p>정산 정보는 이 기기의 현재 브라우저에 저장됩니다. 백업 파일을 내려받아 안전한 곳에 보관하고, 필요할 때 이 앱에서 복원할 수 있습니다.</p>
      <div class="event-actions"><button id="export-backup">백업 파일 저장</button><button class="secondary" id="choose-backup">백업 복원</button></div>
      <input id="backup-file" type="file" accept="application/json,.json" hidden>
      <p><small>복원하면 현재 브라우저에 저장된 내용을 백업 파일의 내용으로 바꿉니다.</small></p>
    </section>
    <section><h2>Git 자동 백업</h2>
      <p>앱에서 변경할 때마다 정산 데이터를 암호화해 비공개 백업 저장소에 보냅니다. 암호화 키는 웹사이트 코드에 들어가지 않습니다.</p>
      <label>백업 서버 주소<input id="backup-url" type="url" placeholder="https://your-worker.workers.dev" value="${escape(savedBackup.url || '')}"></label>
      <label>접속 키<input id="backup-access-key" type="password" autocomplete="new-password" placeholder="Worker 접속 키" value="${escape(savedBackup.accessKey || '')}"></label>
      <div class="event-actions"><button id="generate-access-key" class="secondary" ${savedBackup.accessKey ? 'disabled' : ''}>접속 키 생성</button><button id="copy-access-key" class="secondary">키 복사</button></div>
      <label>암호화 복구 키<input id="backup-encryption-key" type="password" autocomplete="new-password" placeholder="암호화 키를 만들거나 입력하세요" value="${escape(savedBackup.encryptionKey || '')}"></label>
      <div class="event-actions"><button id="generate-encryption-key" class="secondary" ${savedBackup.encryptionKey ? 'disabled' : ''}>복구 키 생성</button><button id="copy-encryption-key" class="secondary">키 복사</button></div>
      <button id="save-backup-config">연결 저장</button>
      <div class="event-actions"><button id="backup-now" class="secondary" ${savedBackup.url && savedBackup.accessKey && savedBackup.encryptionKey ? '' : 'disabled'}>지금 백업</button><button id="restore-git-backup" class="secondary" ${savedBackup.url && savedBackup.accessKey && savedBackup.encryptionKey ? '' : 'disabled'}>Git 백업 복원</button></div>
      <p><small>접속 키는 Worker의 BACKUP_TOKEN에 등록합니다. 복구 키는 이 브라우저 안에서만 사용되며 Worker에 전송되지 않습니다. 두 키를 모두 안전한 곳에 보관하세요.</small></p>
    </section>
    <section><h2>저장 안내</h2><p>다른 기기나 브라우저와 자동 동기화되지 않습니다. 브라우저 데이터나 사이트 저장 공간을 지우면 백업하지 않은 정보가 삭제될 수 있습니다.</p></section>`;
  const generateKey = (selector, property) => {
    if (savedBackup[property]) return;
    $(selector).value = bytesToBase64(crypto.getRandomValues(new Uint8Array(32)));
    status('새 키를 생성했습니다. 안전한 곳에 보관한 뒤 연결을 저장하세요.');
  };
  const copyKey = async (selector) => {
    const key = $(selector).value.trim();
    if (!key) return status('먼저 키를 생성하거나 입력해 주세요.');
    try {
      await navigator.clipboard.writeText(key);
      status('키를 복사했습니다. 비공개로 안전하게 보관해 주세요.');
    } catch { status('브라우저에서 키 복사를 허용하지 않았어요.'); }
  };
  $('#generate-access-key').onclick = () => generateKey('#backup-access-key', 'accessKey');
  $('#generate-encryption-key').onclick = () => generateKey('#backup-encryption-key', 'encryptionKey');
  $('#copy-access-key').onclick = () => copyKey('#backup-access-key');
  $('#copy-encryption-key').onclick = () => copyKey('#backup-encryption-key');
  $('#save-backup-config').onclick = () => {
    const url = $('#backup-url').value.trim().replace(/\/$/, '');
    const accessKey = $('#backup-access-key').value.trim();
    const encryptionKey = $('#backup-encryption-key').value.trim();
    try {
      if (new URL(url).protocol !== 'https:') throw new Error('백업 서버 주소는 https://로 시작해야 합니다.');
      if (base64ToBytes(accessKey).length !== 32 || base64ToBytes(encryptionKey).length !== 32) throw new Error('두 키는 각각 생성한 32바이트 키를 입력해 주세요.');
      localStorage.setItem(backupConfigKey, JSON.stringify({ url, accessKey, encryptionKey }));
      status('백업 연결 정보를 저장했습니다. 지금 백업을 눌러 첫 암호화 백업을 만들 수 있어요.');
      renderSettingsView();
    } catch (error) { status(error.message || '백업 연결 정보를 확인해 주세요.'); }
  };
  $('#backup-now').onclick = async () => {
    try {
      await remoteBackup('PUT', await encryptBackup(state, savedBackup.encryptionKey));
      status('현재 데이터를 암호화해 Git에 백업했습니다.');
    } catch (error) { status(error.message || '백업에 실패했어요.'); }
  };
  $('#restore-git-backup').onclick = async () => {
    if (!window.confirm('Git에 보관된 백업으로 현재 브라우저의 정산 데이터를 바꿉니다. 계속할까요?')) return;
    try {
      const envelope = await remoteBackup('GET');
      const restored = await decryptBackup(envelope, savedBackup.encryptionKey);
      change((next) => {
        next.semesters = restored.semesters;
        next.events = restored.events;
        next.templates = restored.templates;
        next.profile = restored.profile;
      }, () => { location.hash = '#events'; render(); }, 'Git 백업을 복원했습니다.');
    } catch (error) { status(error.message || 'Git 백업을 복원하지 못했어요.'); }
  };
  $('#export-backup').onclick = () => {
    const backup = { format: 'member-check-backup', version: 1, exportedAt: new Date().toISOString(), state };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `member-check-backup-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    status('백업 파일을 저장했어요.');
  };
  const fileInput = $('#backup-file');
  $('#choose-backup').onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const backup = JSON.parse(await file.text());
      const restored = backup?.state;
      const valid = backup?.format === 'member-check-backup' && backup.version === 1
        && restored && typeof restored === 'object' && !Array.isArray(restored)
        && Array.isArray(restored.semesters) && Array.isArray(restored.events)
        && Array.isArray(restored.templates) && restored.profile && typeof restored.profile === 'object';
      if (!valid) throw new Error('이 앱에서 만든 백업 파일인지 확인해 주세요.');
      if (!window.confirm('현재 브라우저의 정산 정보를 백업 파일의 내용으로 바꿉니다. 계속할까요?')) return;
      change((next) => {
        next.semesters = restored.semesters;
        next.events = restored.events;
        next.templates = restored.templates;
        next.profile = restored.profile;
      }, () => { location.hash = '#events'; render(); }, '백업 데이터를 복원했습니다.');
    } catch (error) {
      status(error instanceof SyntaxError ? '백업 파일을 읽지 못했어요. JSON 파일인지 확인해 주세요.' : error.message || '백업을 복원하지 못했어요.');
    } finally {
      fileInput.value = '';
    }
  };
}

function renderSettingsEdit() {
  const profile = state.profile;
  app.innerHTML = `<div class="event-actions"><a href="#settings">‹ 설정 보기</a></div><h1>설정 수정</h1><form id="profile"><h2>총무 정보</h2>
    ${field('총무 이름', 'name', 'required', profile.name)}
    ${field('은행', 'bank', 'required', profile.bank)}
    ${field('계좌번호', 'account', 'required', profile.account)}
    ${field('예금주', 'holder', 'required', profile.holder)}
    <button>총무 정보 저장</button></form>
    ${state.templates.length ? `<section><h2>등록된 공지 템플릿</h2>
      ${state.templates.map((item) => `<details><summary>${escape(item.name)} 수정</summary>
        <form class="edit-template" data-template-id="${escape(item.id)}">
          ${field('템플릿 이름', 'name', 'required maxlength="100"', item.name)}
          <label>내용<textarea name="body" required>${escape(item.body)}</textarea></label>
          <button>템플릿 수정 저장</button>
        </form>
      </details>`).join('')}
    </section>` : ''}
    <form id="new-template"><h2>공지 템플릿</h2>
      ${state.templates.length ? `<ul>${state.templates.map((item) => '<li>' + escape(item.name) + '</li>').join('')}</ul>` : '<p>등록한 템플릿이 없어요.</p>'}
      <p><small>자동 입력 항목 {{이벤트명}} {{시행일}} {{인원}} {{참여자명단}} {{인당비용}} {{납부액}} {{마감}} {{총무}} {{은행}} {{계좌}} {{예금주}}</small></p>
      ${field('템플릿 이름', 'name', 'required')}
      <label>내용<textarea name="body" required></textarea></label><button>템플릿 저장</button>
    </form>
    `;
  bind('#profile', (data) => {
    const values = Object.fromEntries([...data].map(([key, value]) => [key, value.trim()]));
    if (Object.values(values).some((value) => !value)) return status('총무 정보를 모두 입력해 주세요.');
    change((next) => { next.profile = values; }, () => { location.hash = '#settings'; });
  });
  bind('#new-template', (data) => {
    const [name, body] = ['name', 'body'].map((key) => data.get(key).trim());
    if (!name || !body) return status('템플릿 이름과 내용을 입력해 주세요.');
    change((next) => next.templates.push({ id: id(), name, body }), () => { location.hash = '#settings'; });
  });
  app.querySelectorAll('.edit-template').forEach((form) => {
    form.onsubmit = (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const name = data.get('name').trim();
      const body = data.get('body').trim();
      if (!name || !body) return status('템플릿 이름과 내용을 입력해 주세요.');
      change((next) => {
        const template = next.templates.find(({ id }) => id === form.dataset.templateId);
        if (template) Object.assign(template, { name, body });
      }, () => { location.hash = '#settings'; });
    };
  });
}

function start() {
  $('#mode').textContent = '이 브라우저에만 저장';
  try {
    state = JSON.parse(localStorage.getItem(storageKey) ?? 'null') ?? newState();
  } catch {
    state = newState();
    status('저장된 정보를 읽지 못해 새 화면으로 열었습니다.');
  }
  render();
}

window.addEventListener('hashchange', render);
start();
