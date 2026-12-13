export const MIN_SRS_TARGET = 0;

const DAY = 1440;
const dayBreaks = [[540, 555], [660, 690], [840, 855]];

export const defaults = Object.freeze({
  srsFloor: 235, unitsPerCarset: 1, hpcsGoal: 2.06, handoff: 15,
  margin: 0, dayCrew: 65, nightCrew: null, rivianJph: 19,
  dayStart: '07:00', dayEnd: '15:30', nightStart: '18:30', nightEnd: '03:00',
  rivianDayStart: '06:30', rivianDayEnd: '17:00', rivianDayCutoff: '16:30',
  rivianNightStart: '18:30', rivianNightEnd: '05:00', rivianNightCutoff: '04:00',
});

function clockMinutes(time) {
  if (typeof time !== 'string' || !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)) return null;
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

function onShiftDay(clock, start) {
  return clock < start ? clock + DAY : clock;
}

const nonnegative = value => Number.isFinite(value) && value >= 0;
const count = value => Number.isSafeInteger(value) && value >= 0;

export function settingsError(settings) {
  if (!count(settings.srsFloor) || settings.srsFloor < MIN_SRS_TARGET) return `Set the next-shift SRS target to a whole number of at least ${MIN_SRS_TARGET}.`;
  if (!count(settings.unitsPerCarset) || settings.unitsPerCarset < 1) return 'Enter at least one SRS unit per carset.';
  if (!count(settings.handoff) || settings.handoff > 510 || !count(settings.margin)) return 'Check 5S minutes and the extra carset target.';
  if ((settings.hpcsGoal !== null && !nonnegative(settings.hpcsGoal)) || !nonnegative(settings.rivianJph) || settings.rivianJph === 0) {
    return 'Enter a positive Rivian forecast pace and a valid HPCS goal.';
  }
  if ([settings.dayCrew, settings.nightCrew].some(crew => crew !== null && !count(crew))) return 'Enter whole crew sizes or leave them blank.';
  const [dayStart, dayEnd, nightStart, nightEnd] = ['dayStart','dayEnd','nightStart','nightEnd'].map(key => clockMinutes(settings[key]));
  if ([dayStart, dayEnd, nightStart, nightEnd].includes(null)) return 'Enter the start and end times for both Adient shifts.';
  if (!(nightEnd <= dayStart && dayStart < dayEnd && dayEnd <= nightStart && nightEnd < nightStart)) {
    return 'Check the Adient day and overnight shift schedules for overlap.';
  }
  for (const shift of ['Day', 'Night']) {
    const [start, end, cutoff] = ['Start', 'End', 'Cutoff'].map(key => clockMinutes(settings['rivian' + shift + key]));
    if ([start, end, cutoff].includes(null) || start === end) return 'Check the Rivian shift schedules and pull cutoffs.';
  }
  return null;
}

export function getShift(time, settings) {
  const clock = clockMinutes(time);
  if (clock === null) return null;
  const [dayStart, dayEnd, nightStart, nightEnd] = ['dayStart','dayEnd','nightStart','nightEnd'].map(key => clockMinutes(settings[key]));
  const day = clock >= dayStart && clock <= dayEnd;
  if (!day && clock < nightStart && clock > nightEnd) return null;
  const name = day ? 'Day' : 'Night';
  const rivianStart = clockMinutes(settings['rivian' + name + 'Start']);
  return {
    name,
    start: day ? dayStart : nightStart,
    end: day ? dayEnd : nightEnd + DAY,
    checkpoint: day ? clock : onShiftDay(clock, nightStart),
    rivianStart,
    rivianEnd: onShiftDay(clockMinutes(settings['rivian' + name + 'End']), rivianStart),
    cutoff: onShiftDay(clockMinutes(settings['rivian' + name + 'Cutoff']), rivianStart),
    crew: day ? settings.dayCrew : settings.nightCrew,
  };
}

export function lineMinutes(shift, from, to, runThrough) {
  let minutes = to - from;
  if (shift.name === 'Day') {
    for (const [start, end] of dayBreaks.slice(0, runThrough ? 2 : 3)) {
      minutes -= Math.max(0, Math.min(to, end) - Math.max(from, start));
    }
  }
  return minutes;
}

export function adientElapsedMinutes(shift, input) {
  const taken = input.adientBreakTaken;
  if (taken == null) return lineMinutes(shift, shift.start, shift.checkpoint, input.runThrough);
  const elapsed = shift.checkpoint - shift.start;
  return count(taken) && taken <= elapsed ? elapsed - taken : null;
}

const invalid = (field, message) => ({ error: { field, message } });

export function calculate(input, settings) {
  const shift = getShift(input.checkpointTime, settings);
  if (!shift) return invalid('checkpointTime', 'Choose a checkpoint time within an Adient shift.');
  for (const [key, label] of [['adientBuilt','Adient good carsets'],['rivianBuilt','Rivian carsets built'],['liveSrs','live SRS units']]) {
    if (!count(input[key])) return invalid(key, 'Enter a whole number for ' + label + '.');
  }
  const error = settingsError(settings);
  if (error) return invalid('settings', error);
  for (const [key, label] of [['hpcs','paid direct HPCS'],['paceOverride','Adient pace'],['breakTaken','break minutes taken'],['breakAhead','break minutes ahead']]) {
    if (input[key] !== null && !nonnegative(input[key])) return invalid(key, 'Enter a valid number for ' + label + ' or leave it blank.');
  }
  if (input.expectedPulls !== null && !count(input.expectedPulls)) return invalid('expectedPulls', 'Enter a whole number for expected pulls or leave it blank.');

  const { checkpoint, rivianStart, rivianEnd, cutoff, crew } = shift;
  const elapsed = adientElapsedMinutes(shift, input);
  if (elapsed === null) {
    return invalid('adientBreakTaken', 'Enter 0 to ' + (checkpoint - shift.start) + ' whole Adient break minutes taken or leave it blank.');
  }
  const adientBreakAhead = input.adientBreakAhead;
  const remaining = shift.end - checkpoint;
  if (adientBreakAhead != null && (!count(adientBreakAhead) || adientBreakAhead > remaining)) {
    return invalid('adientBreakAhead', 'Enter 0 to ' + remaining + ' whole Adient break minutes ahead or leave it blank.');
  }
  const reading = clockMinutes(input.countTime);
  const countAt = reading === null ? checkpoint : shift.name === 'Night' ? onShiftDay(reading, rivianStart) : reading;
  const countElapsed = countAt - rivianStart;
  if (countAt > checkpoint || countElapsed < 0) return invalid('countTime', 'Use a Rivian count time from this shift at or before the checkpoint.');
  if (countElapsed === 0 && input.rivianBuilt !== 0) return invalid('rivianBuilt', 'At Rivian shift start, enter zero carsets or a later count time.');

  const pace = input.paceOverride ?? (elapsed ? input.adientBuilt * 60 / elapsed : 0);
  const breakAhead = input.breakAhead ?? 0;
  const rivianTotal = Math.ceil(input.rivianBuilt + settings.rivianJph * Math.max(0, rivianEnd - countAt - breakAhead) / 60);
  const pulls = input.expectedPulls ?? Math.ceil(settings.rivianJph * Math.max(0, cutoff - checkpoint - breakAhead) * settings.unitsPerCarset / 60);
  const needed = Math.max(0, Math.ceil((settings.srsFloor + pulls - input.liveSrs) / settings.unitsPerCarset));
  const rivianNeeded = Math.max(0, rivianTotal + settings.margin - input.adientBuilt);
  const netRivianElapsed = countElapsed - (input.breakTaken ?? 0);
  const rivianObserved = netRivianElapsed > 0 ? input.rivianBuilt * 60 / netRivianElapsed : null;
  const srsIfStoppedNow = input.liveSrs - pulls;
  const paidHours = input.hpcs !== null && crew !== null && input.adientBuilt > 0 ? input.hpcs * input.adientBuilt : null;
  if (![pace, rivianTotal, pulls, needed, rivianNeeded, paidHours ?? 0].every(Number.isFinite)) return invalid('settings', 'Check the entered counts and rates.');

  const latest = remaining - settings.handoff;
  let earliest = null;
  let atScheduledEnd = null;
  let onHpcsGoal = null;
  let afterScheduledEnd = null;
  const nextStart = shift.name === 'Day' ? clockMinutes(settings.nightStart) : DAY + clockMinutes(settings.dayStart);
  const whatIfLatest = nextStart - checkpoint - settings.handoff;
  for (let minutes = 0; minutes <= Math.max(latest, whatIfLatest); minutes += 1) {
    const stop = checkpoint + minutes;
    // An entered allowance reserves all those minutes before the projected stop.
    const buildMinutes = adientBreakAhead == null
      ? lineMinutes(shift, checkpoint, stop, input.runThrough)
      : Math.max(0, minutes - adientBreakAhead);
    const more = Math.floor(buildMinutes * pace / 60 + 1e-9);
    const hpcs = paidHours === null ? null : (paidHours + crew * (minutes + settings.handoff) / 60) / (input.adientBuilt + more);
    const option = {
      stop, clockOut: stop + settings.handoff, more, hpcs, rivianShort: Math.max(0, rivianNeeded - more),
      srs: srsIfStoppedNow + more * settings.unitsPerCarset, lineTime: elapsed + buildMinutes,
    };
    if (minutes > latest) {
      if (!earliest && more >= needed) afterScheduledEnd = option;
      if (earliest || afterScheduledEnd) break;
      continue;
    }
    if (minutes === latest) atScheduledEnd = option;
    if (more < needed) continue;
    if (earliest === null) earliest = option;
    if (onHpcsGoal === null && hpcs !== null && settings.hpcsGoal > 0 && hpcs <= settings.hpcsGoal) onHpcsGoal = option;
  }

  const andon = [];
  if (shift.name === 'Day' && earliest && adientBreakAhead == null) {
    if (earliest.stop >= 830 && earliest.stop <= 840) andon.push('5S through break and go home');
    if (earliest.stop > 840 && earliest.stop <= 855) {
      andon.push(input.runThrough ? '2:00 PM break marked as run-through' : 'Planned stop falls in the 2:00–2:15 PM break');
    }
  }
  let status = 'covered';
  if (latest < 0) status = 'handoff';
  else if (!earliest) status = pace === 0 ? 'no-pace' : 'short';
  else if (earliest.rivianShort > 0) status = 'rivian-short';
  else if (input.liveSrs < settings.srsFloor) status = 'low-srs';
  else if (needed === 0) status = 'ready';
  return { shift, status, pace, needed, rivianTotal, rivianObserved, pulls, srsIfStoppedNow, earliest, atScheduledEnd, onHpcsGoal, afterScheduledEnd, andon };
}
