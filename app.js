import { adientElapsedMinutes, calculate, defaults, getShift, MIN_SRS_TARGET, settingsError } from './calculator.js?v=custom-srs-v3';

const el = id => document.getElementById(id);
const text = (id, value) => { el(id).textContent = value; };
const show = (id, value) => {
  text(id, value || '');
  el(id).hidden = !value;
};
const form = el('checkpoint');
const settingsForm = el('settings-form');
const dialog = el('settings-dialog');
const key = 'shift-end.settings.v2';
const central = new Intl.DateTimeFormat('en-GB', {timeZone:'America/Chicago', hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
const whole = new Intl.NumberFormat('en-US', {maximumFractionDigits:0});
const fields = [
  'adientBuilt','rivianBuilt','liveSrs','hpcs','breakTaken','breakAhead',
  'adientBreakTaken','adientBreakAhead','expectedPulls','paceOverride',
];
let settings = restore();
let submitted = false;
let toastTimer;

const targetLabel = document.createElement('label');
const targetInput = document.createElement('input');
targetInput.type = 'number'; targetInput.name = 'srsTarget'; targetInput.min = '0'; targetInput.step = '1'; targetInput.inputMode = 'numeric'; targetInput.required = true;
targetLabel.textContent = 'Next-shift SRS target'; targetLabel.className = 'full'; targetLabel.append(targetInput); form.elements.hpcs.closest('.grid').append(targetLabel);
const jphLabel = document.createElement('label');
const jphInput = document.createElement('input');
jphInput.type = 'number'; jphInput.name = 'rivianForecastJph'; jphInput.min = '0'; jphInput.step = 'any'; jphInput.inputMode = 'decimal'; jphInput.required = true;
jphLabel.textContent = 'Forecast Rivian JPH'; jphLabel.className = 'full'; jphLabel.append(jphInput); targetLabel.after(jphLabel);
const crewLabel = document.createElement('label');
const crewInput = document.createElement('input');
crewInput.type = 'number';
crewInput.name = 'shiftCrew';
crewInput.min = '0';
crewInput.step = '1';
crewInput.inputMode = 'numeric';
crewInput.placeholder = 'Enter paid direct crew size';
const crewCaption = document.createTextNode('Paid direct crew size');
crewLabel.className = 'full';
crewLabel.hidden = true;
crewLabel.append(crewCaption, crewInput);
form.elements.hpcs.closest('.grid').append(crewLabel);

function restore() {
  try {
    const current = localStorage.getItem(key);
    const saved = JSON.parse(current ?? localStorage.getItem('shift-end.settings.v1'));
    if (current === null && saved?.srsFloor === 230) saved.srsFloor = defaults.srsFloor;
    const candidate = { ...defaults, ...saved };
    if (!settingsError(candidate)) return candidate;
  } catch { /* Local storage is optional. */ }
  return { ...defaults };
}

function number(field) {
  if (!field) return null;
  if (field.validity.badInput) return NaN;
  return field.value === '' ? null : field.valueAsNumber;
}

function readCheckpoint() {
  const input = {
    checkpointTime: form.elements.checkpointTime.value,
    countTime: form.elements.countTime.value,
    runThrough: form.elements.runThrough.checked,
  };
  for (const field of fields) input[field] = number(form.elements[field]);
  return input;
}

function clock(minutes) {
  const hour = Math.floor(minutes / 60) % 24;
  return (hour % 12 || 12) + ':' + String(minutes % 60).padStart(2,'0') + (hour < 12 ? ' AM' : ' PM');
}

function crossesMidnight(minutes, checkpoint) {
  return minutes >= 1440 && checkpoint < 1440;
}

function withDay(minutes, checkpoint) {
  return clock(minutes) + (crossesMidnight(minutes, checkpoint) ? ' next day' : '');
}

function duration(minutes) {
  return Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm';
}

function renderClock(id, minutes, checkpoint) {
  if (minutes == null) {
    text(id,'—');
    show(id + '-day','');
    return;
  }
  const [time, period] = clock(minutes).split(' ');
  const suffix = document.createElement('span');
  suffix.textContent = ' ' + period;
  el(id).replaceChildren(time, suffix);
  show(id + '-day', crossesMidnight(minutes, checkpoint) ? 'Next day' : '');
}

function toast(message) {
  show('toast', message);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => show('toast',''), 3600);
}

function forecastState(result, settings) {
  const { earliest, status, atScheduledEnd, needed, shift } = result;
  const target = whole.format(settings.srsFloor) + ' SRS';
  const plan = earliest || atScheduledEnd;
  const shortfall = plan?.rivianShort ?? 0;
  const rivianNote = shortfall > 0
    ? ' This plan leaves the Rivian build target ' + whole.format(shortfall) + (shortfall === 1 ? ' carset short.' : ' carsets short.')
    : '';
  switch (status) {
    case 'handoff':
      return ['Handoff exceeds shift','The ' + settings.handoff + '-minute handoff exceeds the time left in the shift. ' + (shift.end - settings.handoff >= shift.start ? 'The scheduled stop time has passed.' : 'Check the 5S & handoff setting.')];
    case 'no-pace':
      return ['No build pace', 'Build ' + whole.format(needed) + ' more to reach ' + target + '. Enter a pace override if production will resume.' + rivianNote];
    case 'short':
      return ['SRS short at shift end', 'Projected to finish ' + whole.format(settings.srsFloor - atScheduledEnd.srs) + ' SRS units below target by ' + withDay(shift.end, shift.checkpoint) + '.' + rivianNote];
    case 'ready':
      return ['Ready to stop','This checkpoint projects at least ' + target + ' at next shift start. Clock-out includes ' + settings.handoff + ' min for 5S.'];
    default: {
      const badge = shortfall > 0 ? 'Rivian short at SRS stop' : 'SRS target on track';
      const message = earliest.more > 0
        ? 'Build ' + whole.format(earliest.more) + ' more to reach the next-shift SRS target, then allow ' + settings.handoff + ' min for 5S and handoff.'
        : 'This checkpoint projects at least ' + target + ' at next shift start.';
      return [badge, message + rivianNote];
    }
  }
}

function laborNote(result, input) {
  const { earliest, atScheduledEnd, onHpcsGoal, shift } = result;
  if (!atScheduledEnd) return 'Projected HPCS is unavailable because the handoff exceeds the time left in the shift.';
  if (input.hpcs === null) return 'Enter current HPCS to see the labor forecast.';
  if (shift.crew === null) return 'Enter the paid direct crew size under your checkpoint to forecast HPCS.';
  if (!input.adientBuilt) return 'The HPCS forecast requires at least one good carset already built.';
  if (earliest && settings.hpcsGoal > 0 && earliest.hpcs > settings.hpcsGoal) {
    if (onHpcsGoal) return 'To meet the HPCS goal, build ' + whole.format(onHpcsGoal.more - earliest.more) + ' more carsets beyond the earliest stop and clock out at ' + withDay(onHpcsGoal.clockOut, shift.checkpoint) + '.';
    return 'Projected HPCS stays above goal through scheduled end at this pace and crew.';
  }
  return 'Projected HPCS includes paid clock time through 5S and handoff.';
}

function render(result, input, showError, settings) {
  const adientTotal = el('adient-total');
  const shift = getShift(input.checkpointTime, settings);
  const paceBasis = shift?.name === 'Night' && input.adientBreakTaken == null ? 'clock' : 'line';
  const elapsed = shift ? adientElapsedMinutes(shift, input) : null;
  show('shift', shift ? shift.name + ' shift' : '');
  show('elapsed', elapsed !== null ? duration(elapsed) + ' of ' + paceBasis + ' time since shift start.' : '');
  el('run-through').hidden = shift?.name === 'Night';
  text('line-label', (shift ? shift.name + ' line' : 'Line') + ' hours to stop');
  text('cutoff-help', shift ? 'Before the ' + clock(shift.cutoff) + ' pull cutoff.' : 'Before the pull cutoff.');
  text('pace-help', 'Carsets per ' + (shift ? paceBasis : 'line (day) or clock (night)') + ' hour. Enter 0 for a production stop.');
  text('floor', Number.isSafeInteger(settings.srsFloor) && settings.srsFloor >= 0 ? 'Target ' + whole.format(settings.srsFloor) : 'Enter a valid target');
  text('goal', settings.hpcsGoal > 0 ? 'Goal ' + settings.hpcsGoal.toFixed(2) : 'Hours per carset');
  text('handoff', settings.handoff + ' min');
  text('rivian-total-label', Number.isFinite(settings.rivianJph) && settings.rivianJph > 0 ? 'Projected Rivian total at ' + settings.rivianJph + ' JPH' : 'Projected Rivian shift total');
  text('pulls-label', shift ? 'Expected pulls through ' + clock(shift.cutoff) : 'Expected SRS pulls');

  if (result.error) {
    text('stop-label','Stop building');
    text('clock-label','Clock out');
    el('forecast').dataset.tone = showError ? 'warn' : '';
    text('status', showError ? 'Check inputs' : 'Awaiting checkpoint');
    text('forecast-message', showError ? result.error.message : 'Enter the checkpoint time and counts to project the earliest shift end.');
    for (const id of ['line-hours','needed','srs','hpcs','adient-pace','rivian-total','rivian-pace','pulls','srs-now']) text(id,'—');
    if (adientTotal) adientTotal.textContent = '—';
    for (const id of ['basis','labor-note','andon','scheduled-note']) show(id,'');
    for (const id of ['stop','clock']) renderClock(id,null);
    el('timeline').hidden = true;
    el('release-note').hidden = true;
    return;
  }

  const { earliest, atScheduledEnd } = result;
  const basis = earliest || atScheduledEnd;
  const [state, message] = forecastState(result, settings);
  el('forecast').dataset.tone = ['covered','ready'].includes(result.status) ? 'good' : 'warn';
  text('status',state);
  const extra = result.afterScheduledEnd;
  text('forecast-message',message + (earliest ? '' : extra ? ' What-if overtime: stop building at ' + withDay(extra.stop,shift.checkpoint) + ', clock out at ' + withDay(extra.clockOut,shift.checkpoint) + ' to reach ' + whole.format(extra.srs) + ' SRS units' + (extra.hpcs == null ? '' : ', projected HPCS ' + extra.hpcs.toFixed(2)) + '. Assumes unchanged pace, pulls and break allowances; not an approved extension.' : ' No target-ready stop and handoff projected before the next Adient shift.'));
  // Show the scheduled plan when the forecast cannot find a coverage-ready stop.
  const plannedStop = shift.end - settings.handoff;
  const displayStop = earliest?.stop ?? (plannedStop >= shift.start ? plannedStop : null);
  const displayClock = earliest?.clockOut ?? shift.end;
  text('stop-label',earliest ? 'Stop building' : 'Scheduled stop building');
  text('clock-label',earliest ? 'Clock out' : 'Scheduled clock out');
  renderClock('stop', displayStop, shift.checkpoint);
  renderClock('clock', displayClock, shift.checkpoint);
  text('line-hours', earliest ? (earliest.lineTime / 60).toFixed(2) + ' hrs (' + duration(earliest.lineTime) + ')' : '—');
  el('timeline').hidden = !earliest;
  if (earliest) {
    const scheduledMinutes = shift.end - shift.start;
    el('build-track').style.width = (earliest.stop - shift.start) * 100 / scheduledMinutes + '%';
    el('handoff-track').style.width = settings.handoff * 100 / scheduledMinutes + '%';
    text('shift-start',clock(shift.start) + ' start');
    text('shift-end',clock(shift.end) + ' scheduled end');
  }
  show('andon',result.andon.join('. '));
  show('basis',basis && (earliest ? 'At projected stop' : 'At scheduled end'));
  text('needed',whole.format(result.needed));
  text('srs',basis ? whole.format(basis.srs) : '—');
  text('hpcs',basis?.hpcs != null ? basis.hpcs.toFixed(2) : '—');
  const current = basis?.hpcs == null && input.hpcs !== null ? 'Current HPCS entered: ' + input.hpcs.toFixed(2) + '. ' : '';
  show('labor-note',current + laborNote(result,input));
  text('adient-pace',result.pace.toFixed(1) + ' / ' + paceBasis + ' hr');
  if (adientTotal) adientTotal.textContent = basis ? whole.format(input.adientBuilt + basis.more) + ' carsets' : '—';
  text('rivian-total',whole.format(result.rivianTotal) + ' carsets');
  text('rivian-pace',result.rivianObserved === null ? '—' : result.rivianObserved.toFixed(1) + ' JPH');
  text('pulls',whole.format(result.pulls) + ' units');
  text('srs-now',whole.format(result.srsIfStoppedNow) + ' units');
  show('scheduled-note',atScheduledEnd && ('At scheduled end, the forecast is ' + whole.format(atScheduledEnd.more) + ' more carsets and ' + whole.format(atScheduledEnd.srs) + ' SRS units' + (atScheduledEnd.hpcs === null ? '' : ', with HPCS of ' + atScheduledEnd.hpcs.toFixed(2)) + '.'));
  el('release-note').hidden = !earliest;
}

function refresh() {
  const input = readCheckpoint();
  const shift = getShift(input.checkpointTime, settings);
  const needsCrew = shift?.crew === null && input.hpcs !== null;
  crewLabel.hidden = !needsCrew;
  const target = number(form.elements.srsTarget);
  const rivianJph = number(form.elements.rivianForecastJph);
  let assumptions = { ...settings, srsFloor: target, rivianJph };
  let invalidCrew = false;
  if (needsCrew) {
    const key = shift.name === 'Night' ? 'nightCrew' : 'dayCrew';
    if (crewInput.dataset.shift !== key) crewInput.value = '';
    crewInput.dataset.shift = key;
    crewCaption.textContent = shift.name + ' shift paid direct crew size';
    const crew = number(crewInput);
    invalidCrew = crew !== null && (!Number.isSafeInteger(crew) || crew < 0);
    if (!invalidCrew) assumptions = { ...assumptions, [key]: crew };
  }
  let result = !Number.isSafeInteger(target) || target < 0 ? {error:{field:'srsTarget',message:'Enter a nonnegative whole number for the SRS target.'}} : !Number.isFinite(rivianJph) || rivianJph <= 0 ? {error:{field:'rivianForecastJph',message:'Enter a positive Rivian forecast JPH.'}} : calculate(input, assumptions);
  if (!result.error && invalidCrew) result = {error:{field:'shiftCrew', message:'Enter a whole number for paid direct crew size.'}};
  if (form.elements.countTime.validity.badInput) result = {error:{field:'countTime', message:'Enter a complete Rivian count time or clear the field.'}};
  for (const element of form.querySelectorAll('[aria-invalid]')) {
    element.removeAttribute('aria-invalid');
    element.removeAttribute('aria-errormessage');
  }
  const filled = ['checkpointTime','adientBuilt','rivianBuilt','liveSrs'].every(field => form.elements[field].value !== '');
  const field = result.error && form.elements[result.error.field];
  const showError = result.error && (filled || submitted || field?.validity.badInput || (result.error.field === 'checkpointTime' && input.checkpointTime));
  if (showError && field) {
    field.setAttribute('aria-invalid','true');
    field.setAttribute('aria-errormessage','input-error');
  }
  show('input-error', showError && result.error.message);
  render(result,input,showError,assumptions);
  return result;
}

function setting(parent, name, caption) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  const time = typeof defaults[name] === 'string';
  input.name = name;
  input.type = time ? 'time' : 'number';
  if (!time) {
    const decimal = ['hpcsGoal','rivianJph'].includes(name);
    input.step = decimal ? 'any' : '1';
    input.inputMode = decimal ? 'decimal' : 'numeric';
    input.min = name === 'srsFloor' ? String(MIN_SRS_TARGET) : name === 'unitsPerCarset' ? '1' : '0';
  }
  input.required = !['dayCrew','nightCrew','hpcsGoal'].includes(name);
  if (!input.required) input.placeholder = 'Optional';
  label.append(caption,input);
  parent.append(label);
}

for (const [name, caption] of [
  ['srsFloor','Next-shift SRS target'],['unitsPerCarset','SRS units per good carset'],
  ['rivianJph','Forecast Rivian JPH'],['margin','Carsets above Rivian'],
  ['hpcsGoal','Paid direct HPCS goal'],['handoff','Paid 5S & handoff minutes'],
]) setting(el('targets'), name, caption);
setting(el('crew'),'dayCrew','Day crew size');
setting(el('crew'),'nightCrew','Night crew size');
for (const shift of ['Day','Night']) {
  const title = document.createElement('h3');
  title.textContent = shift + ' shift';
  const grid = document.createElement('div');
  grid.className = 'grid';
  setting(grid,shift.toLowerCase() + 'Start','Adient start');
  setting(grid,shift.toLowerCase() + 'End','Adient end');
  setting(grid,'rivian' + shift + 'Start','Rivian start');
  setting(grid,'rivian' + shift + 'End','Rivian end');
  setting(grid,'rivian' + shift + 'Cutoff','Rivian pull cutoff');
  el('schedules').append(title,grid);
}

function fillSettings(values) {
  for (const name of Object.keys(defaults)) settingsForm.elements[name].value = values[name] ?? '';
  show('settings-error','');
}

function openSettings() {
  const target = number(form.elements.srsTarget);
  const rivianJph = number(form.elements.rivianForecastJph);
  fillSettings({...settings, srsFloor: Number.isSafeInteger(target) && target >= 0 ? target : settings.srsFloor, rivianJph: Number.isFinite(rivianJph) && rivianJph > 0 ? rivianJph : settings.rivianJph});
  dialog.showModal();
}

form.addEventListener('input',refresh);
form.addEventListener('change',refresh);
form.addEventListener('submit',event => {
  event.preventDefault();
  submitted = true;
  const result = refresh();
  if (result.error) {
    const field = form.elements[result.error.field];
    if (!field) return openSettings();
    const detail = field.closest('details');
    if (detail) detail.open = true;
    field.focus();
    return;
  }
  const { earliest, shift } = result;
  text('announcement', earliest ? 'Stop building at ' + withDay(earliest.stop,shift.checkpoint) + '. Clock out at ' + withDay(earliest.clockOut,shift.checkpoint) + '.' : el('forecast-message').textContent);
  el('forecast').focus({preventScroll:true});
  el('forecast').scrollIntoView({block:'nearest'});
});
el('now-button').onclick = () => {
  form.elements.checkpointTime.value = central.format(new Date());
  refresh();
};
el('clear-button').onclick = () => {
  form.reset();
  form.elements.srsTarget.value = settings.srsFloor;
  form.elements.rivianForecastJph.value = settings.rivianJph;
  submitted = false;
  el('adjustments').open = false;
  text('announcement','Checkpoint cleared.');
  refresh();
};
el('settings-button').onclick = openSettings;
el('close-settings').onclick = () => dialog.close();
el('defaults-button').onclick = () => fillSettings(defaults);
settingsForm.addEventListener('submit', event => {
  event.preventDefault();
  const next = {};
  for (const name of Object.keys(defaults)) {
    const field = settingsForm.elements[name];
    next[name] = field.type === 'time' ? field.value : number(field);
  }
  const error = settingsError(next);
  if (error) {
    show('settings-error',error);
    el('settings-error').scrollIntoView({block:'nearest'});
    return;
  }
  settings = next;
  form.elements.srsTarget.value = settings.srsFloor;
  form.elements.rivianForecastJph.value = settings.rivianJph;
  dialog.close();
  try {
    localStorage.setItem(key,JSON.stringify(settings));
    toast('Settings saved in this browser.');
  } catch { toast('Settings applied for this visit.'); }
  refresh();
});
el('share-button').onclick = async () => {
  const url = new URL('./',location.href).href;
  if (navigator.share) {
    try {
      await navigator.share({title:'Shift-End Calculator',url});
      return;
    } catch (error) { if (error.name === 'AbortError') return; }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('App link copied.');
  } catch {
    el('share-url').value = url;
    el('share-dialog').showModal();
    el('share-url').select();
  }
};

form.reset();
form.elements.srsTarget.value = settings.srsFloor;
form.elements.rivianForecastJph.value = settings.rivianJph;
const now = central.format(new Date());
if (getShift(now,settings)) form.elements.checkpointTime.value = now;
refresh();
