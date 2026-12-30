/**
 * variables.js -- numbers with a name, and what is linked to them (CLAUDE.md decision 66).
 *
 * A LINK HOLDS ONLY WHILE THE NUMBERS AGREE. An outline remembers which variable each of its
 * settings came from, and that counts for as long as the setting still has the variable's
 * value. So everything that changes an outline (a slider, a drag, an arrow) unlinks it by
 * just changing it, and none of them has to know that variables exist.
 *
 * A link can be a little over or under its variable, like "Castle tower +0.3".
 *
 * A variable is a plain number, or a little over or under another one: `from` says which, the
 * same way a link does. `value` is what it comes to either way, so whoever only reads it need
 * not know. Where a value does not fit, the nearest that does is used.
 */

import { newId } from '../model/ids.js';
import { MAX_HEIGHT } from './field.js';
import { CROWN, RISE, TREAD } from './shapes.js';

export const SIZE = Object.freeze({ min: 10, max: 2000 });
export const INSET_MAX = 600;
export const INWARD = Object.freeze({ min: 0, max: 5 });
export const VALUE = Object.freeze({ min: 0, max: 2000 });
const NAME_MAX = 40;

const crown = (key) => ({ ...CROWN[key], read: (from) => from.crown?.[key], write: (value, from) => ({ crown: { ...from.crown, [key]: value } }) });
const plain = (key, limits) => ({ ...limits, read: (from) => from[key], write: (value) => ({ [key]: value }) });
/** Every setting a variable can stand for, by the name it has in a link. */
const SETTINGS = {
  height: plain('height', { min: 0, max: MAX_HEIGHT }),
  size: plain('size', SIZE),
  radius: plain('radius', SIZE),
  inset: plain('inset', { min: 0, max: INSET_MAX }),
  // It is kept in pixels and shown in units, so it can be a little off.
  inward: { ...plain('inward', INWARD), slack: 0.051 },
  rise: plain('rise', RISE),
  tread: plain('tread', TREAD),
  crownHeight: crown('height'),
  crownThick: crown('thick'),
  crownGap: crown('gap'),
};
/** Settings of a tool, which an outline does not keep. */
export const TOOL_SETTINGS = Object.freeze(['size', 'radius']);
export const isSetting = (key) => Object.hasOwn(SETTINGS, key);
export const fits = (key, value) => value >= SETTINGS[key].min && value <= SETTINGS[key].max;
const fitted = (key, value) => Math.min(SETTINGS[key].max, Math.max(SETTINGS[key].min, value));
export const readSetting = (key, from) => SETTINGS[key].read(from);

/** What to change so that a setting gets a variable's value. */
export const settingTo = (key, value, from) => SETTINGS[key].write(fitted(key, value), from);

/** What a link makes of its variable: "Castle tower +0.3" is 0.3 over it. */
export const valueOf = (link, variable) => Number((variable.value + link.offset).toFixed(2));
export const signed = (offset) => (offset ? ` ${offset > 0 ? '+' : '-'}${Math.abs(offset)}` : '');

/** The links that still hold for these settings. */
export function holding(links, from, variables) {
  return Object.fromEntries(
    Object.entries(links ?? {}).filter(([key, link]) => {
      const variable = link && isSetting(key) && variables.find((one) => one.id === link.id);
      return variable && Math.abs(readSetting(key, from) - fitted(key, valueOf(link, variable))) <= (SETTINGS[key].slack ?? 0.006);
    }),
  );
}

/** A name nothing else has. */
export function freeName(wanted, variables, self = null) {
  const name = String(wanted).trim().slice(0, NAME_MAX) || 'Variable';
  const taken = new Set(variables.filter((one) => one.id !== self).map((one) => one.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  let n = 2;
  while (taken.has(`${name} ${n}`.toLowerCase())) n += 1;
  return `${name} ${n}`;
}

export const newVariable = (name, value, variables) => ({ id: newId('var'), name: freeName(name, variables), value: tidy(value) });
export const tidy = (value) => Number(Math.min(VALUE.max, Math.max(VALUE.min, value)).toFixed(2));

/** Whether one gets its value from another, straight or by way of others. */
export function follows(variables, id, other) {
  const seen = new Set();
  for (let one = variables.find((each) => each.id === id); one?.from && !seen.has(one.id); one = variables.find((each) => each.id === one.from.id)) {
    if (one.from.id === other) return true;
    seen.add(one.id);
  }
  return false;
}

/** All of them with the values they come to. Those that stay the same stay the same object. */
export function settled(variables) {
  const done = new Map();
  const settle = (one) => {
    if (done.has(one.id)) return done.get(one.id);
    const base = one.from && variables.find((each) => each.id === one.from.id);
    const value = base ? tidy(valueOf(one.from, settle(base))) : one.value;
    const out = value === one.value ? one : { ...one, value };
    done.set(one.id, out);
    return out;
  };
  return variables.map(settle);
}

/**
 * One of them changed, and all that follow it too.
 * @param {{name?: string, value?: number, offset?: number, from?: ?string}} patch A `value`
 *   makes it a number of its own. `from` puts it on another one without changing its value.
 */
export function changed(variables, id, { name, value, offset, from }) {
  const next = variables.map((one) => {
    if (one.id !== id) return one;
    const { from: old = null, ...rest } = one;
    const base = from && !(from === id || follows(variables, from, id)) && variables.find((each) => each.id === from);
    const link = base ? { id: base.id, offset: Number((one.value - base.value).toFixed(2)) } : from === null || value !== undefined ? null : old && offset !== undefined ? { ...old, offset: Number(offset.toFixed(2)) } : old;
    return { ...rest, ...(name !== undefined && { name: freeName(name, variables, id) }), ...(value !== undefined && { value: tidy(value) }), ...(link && { from: link }) };
  });
  return settled(next);
}

/** Without one of them. What followed it keeps its number. */
export const without = (variables, id) => variables.filter((one) => one.id !== id).map((one) => {
  if (one.from?.id !== id) return one;
  const { from, ...rest } = one;
  return rest;
});

/** From a file, which can hold anything. */
export function readVariables(raw) {
  const out = [];
  for (const one of Array.isArray(raw) ? raw : []) {
    if (typeof one?.id !== 'string' || typeof one.name !== 'string' || !Number.isFinite(one.value) || out.some(({ id }) => id === one.id)) continue;
    const from = typeof one.from?.id === 'string' && Number.isFinite(one.from.offset) ? { id: one.from.id, offset: one.from.offset } : null;
    out.push({ id: one.id, name: freeName(one.name, out), value: tidy(one.value), ...(from && { from }) });
  }
  // One that follows nothing, or itself in the end, is a plain number.
  for (const one of out) if (!out.some(({ id }) => id === one.from?.id) || follows(out, one.id, one.id)) delete one.from;
  return settled(out);
}

/** Links from a file. At first a link was only the variable's id. */
export const readLinks = (raw) =>
  Object.fromEntries(
    Object.entries(raw && typeof raw === 'object' ? raw : {})
      .map(([key, link]) => [key, typeof link === 'string' ? { id: link, offset: 0 } : { id: link?.id, offset: Number.isFinite(link?.offset) ? link.offset : 0 }])
      .filter(([key, link]) => isSetting(key) && typeof link.id === 'string'),
  );
