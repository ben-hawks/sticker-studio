// Machine definitions: USB IDs, cut widths, supported mats and accessories.
// family: 'portrait' (single carriage, plain FX/!/FC) or 'dual' (Cameo, tool arg on most commands)

export const VENDOR_GRAPHTEC = 0x0b4d;
export const VENDOR_ALPHA = 0x3844;

export const MATS = {
  none:            { code: 0,  label: 'No mat (ASF / backed media)', w: null, h: null },
  m12x12:          { code: 1,  label: 'Sticky mat 12×12"', w: 304.8, h: 304.8 },
  m8x12:           { code: 3,  label: 'Sticky mat 8×12"', w: 203.2, h: 304.8 },
  m8_5x12:         { code: 11, label: 'Sticky mat 8.5×12"', w: 215.9, h: 304.8 },
  es12x12:         { code: 12, label: 'Electrostatic mat 12×12"', w: 304.8, h: 304.8, es: true },
  es8_5x12:        { code: 13, label: 'Electrostatic mat 8.5×12"', w: 215.9, h: 304.8, es: true },
};

export const MACHINES = [
  { pid: 0x113f, vid: VENDOR_GRAPHTEC, id: 'portrait4', name: 'Portrait 4', family: 'portrait', widthMm: 215.9,
    mats: ['none', 'es8_5x12', 'm8_5x12', 'm8x12'], es: true, asf: 'a4', speedMax: 10, forceMax: 40, aps: true, autoblade: true,
    // Studio sends sensor distance 65; on a real Portrait 4 + feeder the sheet stopped short until 75
    af1Defaults: { sensorDistance: 75 } },
  { pid: 0x113a, vid: VENDOR_GRAPHTEC, id: 'portrait3', name: 'Portrait 3', family: 'portrait', widthMm: 203.2,
    mats: ['none', 'm8x12'], es: false, asf: 'a4', speedMax: 10, forceMax: 33, aps: false, autoblade: true, af1Short: true },
  { pid: 0x1140, vid: VENDOR_GRAPHTEC, id: 'cameo5', name: 'Cameo 5', family: 'dual', widthMm: 304.8,
    mats: ['none', 'es12x12', 'm12x12', 'm8_5x12'], es: true, asf: 'a4', speedMax: 30, forceMax: 40, aps: true, autoblade: true },
  { pid: 0x1141, vid: VENDOR_GRAPHTEC, id: 'cameo5plus', name: 'Cameo 5 Plus', family: 'dual', widthMm: 371,
    mats: ['none', 'es12x12', 'm12x12', 'm8_5x12'], es: true, asf: 'a3', speedMax: 30, forceMax: 40, aps: true, autoblade: true },
  { pid: 0x1146, vid: VENDOR_GRAPHTEC, id: 'cameopromk2', name: 'Cameo Pro Mk II', family: 'dual', widthMm: 609.6,
    mats: ['none', 'm12x12'], es: false, asf: 'a3', speedMax: 30, forceMax: 40, aps: true, autoblade: true },
  { pid: 0x1137, vid: VENDOR_GRAPHTEC, id: 'cameo4', name: 'Cameo 4', family: 'dual', widthMm: 304.8,
    mats: ['none', 'm12x12', 'm8x12'], es: false, asf: 'a4', speedMax: 30, forceMax: 33, aps: false, autoblade: true, af1Short: true },
  { pid: 0x0001, vid: VENDOR_ALPHA, id: 'cameo5a', name: 'Cameo 5 Alpha', family: 'dual', widthMm: 304.8,
    mats: ['none', 'es12x12', 'm12x12'], es: true, asf: 'a4', speedMax: 30, forceMax: 40, aps: true, autoblade: true },
];

export const USB_FILTERS = [{ vendorId: VENDOR_GRAPHTEC }, { vendorId: VENDOR_ALPHA }];

// The Auto Sheet Feeder is its own USB device (see its firmware's device descriptor) that sits between the
// computer and the cutter and passes commands through. It has no Bluetooth, so feeder jobs need this USB path.
export const ASF_DEVICES = [
  { vid: VENDOR_GRAPHTEC, pid: 0x113b, name: 'Auto Sheet Feeder (Letter/A4)' },
  { vid: VENDOR_GRAPHTEC, pid: 0x113c, name: 'Auto Sheet Feeder (A3 Plus)' },
];
export const isAsfDevice = (vid, pid) => ASF_DEVICES.some(d => d.vid === vid && d.pid === pid);

export function machineByPid(vid, pid) {
  return MACHINES.find(m => m.pid === pid && m.vid === vid) || null;
}
export function machineById(id) {
  return MACHINES.find(m => m.id === id) || MACHINES[0];
}

// Auto Sheet Feeder defaults (feed distances per paper size, speeds, sensor timing).
export const ASF_FEED = {
  letter: { feedIn: 249, feedOut: 224 },
  a4:     { feedIn: 267, feedOut: 240 },
  a3:     { feedIn: 390, feedOut: 364 },
  a3plus: { feedIn: 453, feedOut: 427 },
  other:  { feedIn: 325, feedOut: 255 },
};
// Feeder capacity: 20 sheets (Studio's ASF checklist: "20 sheets maximum"), stack ≤ 4.4 mm.
export const ASF_MAX_SHEETS = 20;
export const ASF_MAX_STACK_MM = 4.4;
export const ASF_DEFAULTS = { cutterSpeed: 75, distance: 80, asfSpeed: 70, sensorTime: 15 };
export const ASF_AF1 = { plotterSpeed: 75, sensorDistance: 65, asfSpeed: 75, sensorTime: 10, moveAmount: 30, feedSpeed: 40,
                         sensorDistanceLegacy: 99, sensorTimeLegacy: 23 };
export function asfUnload(machine) {
  if (machine.family === 'portrait') return { length: 500, speed: 200 };
  if (machine.id.startsWith('cameo4') || machine.id.startsWith('cameo5')) return { length: 500, speed: 500 };
  return { length: 500, speed: 250 };
}

// Cut presets for desktop cutters (Portrait / Cameo) on common sticker media.
// depth = AutoBlade setting (Studio stores mm/10; TF takes 1..10).
export const MATERIALS = [
  { id: 'sticker_white',  name: 'Sticker Paper, White',            force: 14, speed: 8,  depth: 2, passes: 1, accel: 3 },
  { id: 'sticker_clear',  name: 'Sticker Paper, Clear',            force: 25, speed: 4,  depth: 2, passes: 2, accel: 3 },
  { id: 'sticker_glitter',name: 'Sticker Paper, Glitter',          force: 25, speed: 2,  depth: 2, passes: 1, accel: 3 },
  { id: 'sticker_glow',   name: 'Sticker Paper, Glow-in-the-Dark', force: 33, speed: 4,  depth: 3, passes: 2, accel: 3 },
  { id: 'sticker_irid',   name: 'Sticker Paper, Iridescent',       force: 29, speed: 4,  depth: 4, passes: 2, accel: 1 },
  { id: 'holo',           name: 'Holographic Sticker Sheet',       force: 27, speed: 4,  depth: 4, passes: 1, accel: 1 },
  { id: 'metallic',       name: 'Brushed Metallic Sticker Sheet',  force: 15, speed: 3,  depth: 1, passes: 1, accel: 1 },
  { id: 'scratch',        name: 'Scratch-off Sticker Sheet',       force: 14, speed: 7,  depth: 2, passes: 1, accel: 3 },
  { id: 'vinyl_print',    name: 'Vinyl, Printable',                force: 20, speed: 5,  depth: 1, passes: 1, accel: 3 },
  { id: 'cling',          name: 'Window Cling, Printable',         force: 14, speed: 8,  depth: 2, passes: 1, accel: 3 },
  { id: 'magnet',         name: 'Magnet Paper, Printable',         force: 30, speed: 1,  depth: 4, passes: 1, accel: 3 },
  { id: 'tattoo',         name: 'Temporary Tattoo Paper',          force: 25, speed: 3,  depth: 4, passes: 1, accel: 3 },
  { id: 'cardstock_adh',  name: 'Cardstock, Printable Adhesive',   force: 29, speed: 3,  depth: 4, passes: 1, accel: 3 },
  { id: 'photo',          name: 'Photo Paper',                     force: 15, speed: 10, depth: 3, passes: 1, accel: 3 },
  { id: 'copy',           name: 'Copy Paper (20 lb)',              force: 15, speed: 10, depth: 3, passes: 1, accel: 3 },
];

export const PLOTTER_STATUS = {
  0: 'ready', 1: 'busy', 2: 'load media', 3: 'paused', 4: 'cancelling', 6: 'heating', 7: 'tool change',
  10: 'not connected', 11: 'media not loaded', 12: 'media jammed',
};

export const TOOLS = { 0: 'none', 1: 'Ratchet blade', 2: 'AutoBlade', 3: 'Deep-cut blade', 4: 'Kraft blade', 5: 'Rotary',
  6: 'Punch', 7: 'Pen', 8: 'Foil tool', 11: 'Emboss tool', 15: 'Fine-cut blade' };
